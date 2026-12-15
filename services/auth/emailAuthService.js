"use strict";

const crypto = require("node:crypto");
const { getPool, withTransaction } = require("../db");
const { hashPassword, verifyPassword } = require("./passwordHash");
const emailService = require("./emailService");

const SESSION_COOKIE = "jarvis_local_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RATE_WINDOW_SECONDS = 15 * 60;
const RATE_LIMIT = 10;

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}
function makeToken() { return crypto.randomBytes(32).toString("base64url"); }
function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function hashRateKey(value) {
  const secret = process.env.AUTH_RATE_LIMIT_SECRET || process.env.DATABASE_URL || "jarvis-email-auth-rate-limit";
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}
function ownerEmails() { return new Set(String(process.env.JARVIS_OWNER_EMAILS || "rneal024@gmail.com,stkryanyt@gmail.com").split(",").map(normalizeEmail).filter(Boolean)); }
function isOwnerEmail(email) { return ownerEmails().has(normalizeEmail(email)); }
function validEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function enforceRateLimit({ ip, email, action, pool = getPool() }) {
  const keys = [`ip:${action}:${ip || "unknown"}`];
  if (email) keys.push(`email:${action}:${normalizeEmail(email)}`);
  for (const key of keys) {
    const digest = hashRateKey(key);
    const result = await pool.query(`
      INSERT INTO local_auth_rate_limits (key_hash, window_started_at, attempts, updated_at)
      VALUES ($1, NOW(), 1, NOW())
      ON CONFLICT (key_hash) DO UPDATE SET
        attempts = CASE
          WHEN local_auth_rate_limits.window_started_at < NOW() - make_interval(secs => $2)
            THEN 1 ELSE local_auth_rate_limits.attempts + 1 END,
        window_started_at = CASE
          WHEN local_auth_rate_limits.window_started_at < NOW() - make_interval(secs => $2)
            THEN NOW() ELSE local_auth_rate_limits.window_started_at END,
        updated_at = NOW()
      RETURNING attempts
    `, [digest, RATE_WINDOW_SECONDS]);
    if (Number(result.rows[0].attempts) > RATE_LIMIT) {
      const error = new Error("Too many requests. Please try again later.");
      error.code = "RATE_LIMITED";
      throw error;
    }
  }
}

async function issueVerification(userId, email, mailer, pool) {
  const token = makeToken();
  await withTransaction(async client => {
    await client.query(
      "UPDATE local_auth_email_verification_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
      [userId]
    );
    await client.query(
      "INSERT INTO local_auth_email_verification_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '24 hours')",
      [crypto.randomUUID(), userId, hashToken(token)]
    );
  }, pool);
  try {
    await mailer.sendVerificationEmail(email, token);
  } catch (error) {
    await pool.query(
      "UPDATE local_auth_email_verification_tokens SET consumed_at = NOW() WHERE token_hash = $1 AND consumed_at IS NULL",
      [hashToken(token)]
    );
    throw error;
  }
}

async function register({ email, password, ip, pool = getPool(), mailer = emailService }) {
  const normalized = normalizeEmail(email);
  if (!validEmail(normalized)) {
    const error = new Error("Enter a valid email address.");
    error.code = "INVALID_EMAIL";
    throw error;
  }
  const passwordHash = await hashPassword(password);
  await enforceRateLimit({ ip, email: normalized, action: "register", pool });
  const result = await pool.query(`
    INSERT INTO local_auth_users
      (id, email, email_normalized, password_hash, email_verified, account_status)
    VALUES ($1, $2, $3, $4, FALSE, 'pending_verification')
    ON CONFLICT (email_normalized) DO NOTHING
    RETURNING id, email
  `, [crypto.randomUUID(), normalized, normalized, passwordHash]);

  let pendingUser = result.rows[0];
  if (!pendingUser) {
    // Permit a same-password retry for an unverified pending account without revealing
    // whether an address is registered. This also recovers from a temporary SMTP outage.
    const existing = await pool.query(
      "SELECT id, email, password_hash FROM local_auth_users WHERE email_normalized = $1 AND account_status = 'pending_verification' AND email_verified = FALSE",
      [normalized]
    );
    if (existing.rowCount && await verifyPassword(password, existing.rows[0].password_hash)) {
      pendingUser = existing.rows[0];
    }
  }
  if (pendingUser) {
    try { await issueVerification(pendingUser.id, pendingUser.email, mailer, pool); }
    catch (_) {
      // Identical response on SMTP failure; no live verification token remains.
    }
  }
  return { accepted: true, message: "If registration can proceed, a verification email will be sent." };
}

async function verifyEmail({ token, pool = getPool() }) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) return false;
  return withTransaction(async client => {
    const found = await client.query(`
      SELECT t.id AS token_id, t.user_id
      FROM local_auth_email_verification_tokens t
      WHERE t.token_hash = $1 AND t.consumed_at IS NULL AND t.expires_at > NOW()
      FOR UPDATE
    `, [hashToken(token)]);
    if (!found.rowCount) return false;
    await client.query("UPDATE local_auth_email_verification_tokens SET consumed_at = NOW() WHERE id = $1", [found.rows[0].token_id]);
    await client.query(
      "UPDATE local_auth_users SET email_verified = TRUE, account_status = 'active', role = CASE WHEN email_normalized = ANY($2::text[]) THEN 'owner' ELSE role END, updated_at = NOW() WHERE id = $1 AND account_status = 'pending_verification'",
      [found.rows[0].user_id, Array.from(ownerEmails())]
    );
    await client.query(
      "UPDATE local_auth_email_verification_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
      [found.rows[0].user_id]
    );
    return true;
  }, pool);
}

async function login({ email, password, ip, pool = getPool() }) {
  const normalized = normalizeEmail(email);
  await enforceRateLimit({ ip, email: normalized, action: "login", pool });
  const result = await pool.query(
    "SELECT id, email, password_hash, account_status, email_verified, credential_version, role FROM local_auth_users WHERE email_normalized = $1",
    [normalized]
  );
  const user = result.rows[0];
  const ok = user && user.password_hash && await verifyPassword(password, user.password_hash);
  if (!ok || user.account_status !== "active" || !user.email_verified) {
    const error = new Error("Invalid email or password.");
    error.code = "INVALID_CREDENTIALS";
    throw error;
  }
  if (isOwnerEmail(normalized) && user.role !== "owner") {
    await pool.query("UPDATE local_auth_users SET role = 'owner', updated_at = NOW() WHERE id = $1", [user.id]);
    user.role = "owner";
  }
  const token = makeToken();
  await pool.query(
    "INSERT INTO local_auth_sessions (id, user_id, token_hash, credential_version, expires_at) VALUES ($1, $2, $3, $4, NOW() + INTERVAL '7 days')",
    [crypto.randomUUID(), user.id, hashToken(token), user.credential_version]
  );
  return { token, user: { id: user.id, email: normalized, role: user.role || "user" } };
}

async function authenticateSession(token, pool = getPool()) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) return null;
  const result = await pool.query(`
    SELECT u.id, u.email, u.role, u.credential_version, s.id AS session_id
    FROM local_auth_sessions s
    JOIN local_auth_users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > NOW()
      AND s.credential_version = u.credential_version
      AND u.account_status = 'active' AND u.email_verified = TRUE
  `, [hashToken(token)]);
  if (!result.rowCount) return null;
  await pool.query("UPDATE local_auth_sessions SET last_seen_at = NOW() WHERE id = $1", [result.rows[0].session_id]);
  return { id: result.rows[0].id, email: result.rows[0].email, role: result.rows[0].role || "user", sessionId: result.rows[0].session_id };
}

async function logout(token, pool = getPool()) {
  if (typeof token === "string") {
    await pool.query("DELETE FROM local_auth_sessions WHERE token_hash = $1", [hashToken(token)]);
  }
}

async function changePassword({ userId, currentPassword, newPassword, pool = getPool() }) {
  const nextHash = await hashPassword(newPassword);
  return withTransaction(async client => {
    const result = await client.query(
      "SELECT password_hash FROM local_auth_users WHERE id = $1 AND account_status = 'active' FOR UPDATE",
      [userId]
    );
    if (!result.rowCount || !await verifyPassword(currentPassword, result.rows[0].password_hash)) {
      const error = new Error("Current password is incorrect.");
      error.code = "INVALID_CURRENT_PASSWORD";
      throw error;
    }
    await client.query(
      "UPDATE local_auth_users SET password_hash = $2, credential_version = credential_version + 1, updated_at = NOW() WHERE id = $1",
      [userId, nextHash]
    );
    await client.query("DELETE FROM local_auth_sessions WHERE user_id = $1", [userId]);
    await client.query("UPDATE local_auth_password_reset_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL", [userId]);
    await client.query("UPDATE local_auth_email_verification_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL", [userId]);
    return true;
  }, pool);
}

module.exports = {
  SESSION_COOKIE, SESSION_TTL_MS, normalizeEmail, hashToken, enforceRateLimit,
  register, verifyEmail, login, authenticateSession, logout, changePassword
};
