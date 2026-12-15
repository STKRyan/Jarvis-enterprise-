"use strict";

const crypto = require("node:crypto");
const { getPool, withTransaction } = require("../db");
const { hashPassword } = require("./passwordHash");
const { normalizeEmail, hashToken, enforceRateLimit } = require("./emailAuthService");
const emailService = require("./emailService");

function makeToken() { return crypto.randomBytes(32).toString("base64url"); }

async function requestPasswordReset({ email, ip, pool = getPool(), mailer = emailService }) {
  const normalized = normalizeEmail(email);
  await enforceRateLimit({ ip, email: normalized, action: "forgot-password", pool });
  const result = await pool.query(
    "SELECT id, email FROM local_auth_users WHERE email_normalized = $1 AND email_verified = TRUE AND account_status = 'active'",
    [normalized]
  );
  if (!result.rowCount) return { accepted: true };
  const user = result.rows[0];
  const token = makeToken();
  await withTransaction(async client => {
    await client.query(
      "UPDATE local_auth_password_reset_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
      [user.id]
    );
    await client.query(
      "INSERT INTO local_auth_password_reset_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '30 minutes')",
      [crypto.randomUUID(), user.id, hashToken(token)]
    );
  }, pool);
  try {
    await mailer.sendPasswordResetEmail(user.email, token);
  } catch (_) {
    await pool.query(
      "UPDATE local_auth_password_reset_tokens SET consumed_at = NOW() WHERE token_hash = $1 AND consumed_at IS NULL",
      [hashToken(token)]
    );
    // Do not disclose whether an account exists through a different HTTP response.
  }
  return { accepted: true };
}

async function validateResetToken({ token, pool = getPool() }) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) return false;
  const result = await pool.query(
    "SELECT 1 FROM local_auth_password_reset_tokens WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()",
    [hashToken(token)]
  );
  return Boolean(result.rowCount);
}

async function resetPassword({ token, newPassword, pool = getPool() }) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) {
    const error = new Error("This reset link is invalid or expired.");
    error.code = "INVALID_RESET_TOKEN";
    throw error;
  }
  const nextHash = await hashPassword(newPassword);
  return withTransaction(async client => {
    const found = await client.query(`
      SELECT t.id AS token_id, t.user_id
      FROM local_auth_password_reset_tokens t
      WHERE t.token_hash = $1 AND t.consumed_at IS NULL AND t.expires_at > NOW()
      FOR UPDATE
    `, [hashToken(token)]);
    if (!found.rowCount) {
      const error = new Error("This reset link is invalid or expired.");
      error.code = "INVALID_RESET_TOKEN";
      throw error;
    }
    const { token_id: tokenId, user_id: userId } = found.rows[0];
    const updated = await client.query(
      "UPDATE local_auth_users SET password_hash = $2, credential_version = credential_version + 1, updated_at = NOW() WHERE id = $1 AND account_status = 'active' RETURNING id",
      [userId, nextHash]
    );
    if (!updated.rowCount) {
      const error = new Error("This reset link is invalid or expired.");
      error.code = "INVALID_RESET_TOKEN";
      throw error;
    }
    await client.query(
      "UPDATE local_auth_password_reset_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
      [userId]
    );
    await client.query(
      "UPDATE local_auth_email_verification_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
      [userId]
    );
    await client.query("DELETE FROM local_auth_sessions WHERE user_id = $1", [userId]);
    return { reset: true, tokenId };
  }, pool);
}

module.exports = { requestPasswordReset, validateResetToken, resetPassword };
