"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { hashPassword, verifyPassword, validatePassword } = require("../services/auth/passwordHash");
const { hashToken, normalizeEmail } = require("../services/auth/emailAuthService");

test("normalizes email addresses consistently", () => {
  assert.equal(normalizeEmail("  Jarvis.User@Example.COM "), "jarvis.user@example.com");
});

test("recovery tokens are stored as one-way SHA-256 hashes", () => {
  const token = crypto.randomBytes(32).toString("base64url");
  const digest = hashToken(token);
  assert.equal(digest.length, 64);
  assert.notEqual(digest, token);
  assert.equal(hashToken(token), digest);
});

test("password policy rejects weak passwords", () => {
  assert.ok(validatePassword("short"));
  assert.ok(validatePassword("alllowercase123!"));
  assert.equal(validatePassword("Strong-Password-2026!"), null);
});

test("bcrypt password hashes verify without storing plaintext", async () => {
  const password = "Strong-Password-2026!";
  const digest = await hashPassword(password);
  assert.notEqual(digest, password);
  assert.match(digest, /^\$2[aby]\$/);
  assert.equal(await verifyPassword(password, digest), true);
  assert.equal(await verifyPassword("Wrong-Password-2026!", digest), false);
});

const databaseUrl = process.env.TEST_DATABASE_URL;
test("PostgreSQL integration suite (set TEST_DATABASE_URL to an isolated test database)", {
  skip: !databaseUrl
}, async t => {
  // Explicit opt-in only: this suite applies migration 005 to the supplied TEST_DATABASE_URL.
  // Never point TEST_DATABASE_URL at production.
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const mail = {
    verification: [],
    recovery: [],
    async sendVerificationEmail(email, token) { this.verification.push({ email, token }); },
    async sendPasswordResetEmail(email, token) { this.recovery.push({ email, token }); }
  };
  const auth = require("../services/auth/emailAuthService");
  const reset = require("../services/auth/passwordResetService");
  const fs = require("node:fs");
  const path = require("node:path");
  try {
    const migration = fs.readFileSync(path.join(__dirname, "../database/migrations/005_email_authentication.sql"), "utf8");
    await pool.query(migration);
    await t.test("registration, verification, login, logout, recovery, and session invalidation", async () => {
      const email = `test-${crypto.randomUUID()}@example.test`;
      const password = "Initial-Password-2026!";
      await auth.register({ email, password, ip: "test-ip", pool, mailer: {
        sendVerificationEmail: mail.sendVerificationEmail.bind(mail)
      }});
      assert.equal(mail.verification.length, 1);
      const verified = await auth.verifyEmail({ token: mail.verification[0].token, pool });
      assert.equal(verified, true);
      const login = await auth.login({ email, password, ip: "test-ip", pool });
      assert.ok(await auth.authenticateSession(login.token, pool));
      await auth.logout(login.token, pool);
      assert.equal(await auth.authenticateSession(login.token, pool), null);

      const secondLogin = await auth.login({ email, password, ip: "test-ip-2", pool });
      await reset.requestPasswordReset({ email, ip: "reset-ip", pool, mailer: {
        sendPasswordResetEmail: mail.sendPasswordResetEmail.bind(mail)
      }});
      const resetToken = mail.recovery.at(-1).token;
      assert.equal(await reset.validateResetToken({ token: resetToken, pool }), true);
      await reset.resetPassword({ token: resetToken, newPassword: "Replacement-Password-2026!", pool });
      assert.equal(await auth.authenticateSession(secondLogin.token, pool), null);
      assert.equal(await reset.validateResetToken({ token: resetToken, pool }), false);
      await assert.rejects(
        reset.resetPassword({ token: resetToken, newPassword: "Another-Password-2026!", pool }),
        { code: "INVALID_RESET_TOKEN" }
      );
      const finalLogin = await auth.login({ email, password: "Replacement-Password-2026!", ip: "final-login-ip", pool });
      assert.ok(finalLogin.token);
    });

    await t.test("recovery tokens expire and cannot be consumed concurrently twice", async () => {
      const email = `race-${crypto.randomUUID()}@example.test`;
      await auth.register({ email, password: "Initial-Password-2026!", ip: "race-reg", pool, mailer: {
        sendVerificationEmail: mail.sendVerificationEmail.bind(mail)
      }});
      const verification = mail.verification.at(-1).token;
      await auth.verifyEmail({ token: verification, pool });
      await reset.requestPasswordReset({ email, ip: "race-reset", pool, mailer: {
        sendPasswordResetEmail: mail.sendPasswordResetEmail.bind(mail)
      }});
      const token = mail.recovery.at(-1).token;
      const outcomes = await Promise.allSettled([
        reset.resetPassword({ token, newPassword: "Concurrent-Password-2026!", pool }),
        reset.resetPassword({ token, newPassword: "Concurrent-Password-2026!", pool })
      ]);
      assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
      const expired = crypto.randomBytes(32).toString("base64url");
      await pool.query(
        "INSERT INTO local_auth_password_reset_tokens (id,user_id,token_hash,expires_at) SELECT $1,id,$2,NOW()-INTERVAL '1 second' FROM local_auth_users WHERE email_normalized=$3",
        [crypto.randomUUID(), hashToken(expired), email]
      );
      assert.equal(await reset.validateResetToken({ token: expired, pool }), false);
    });

    await t.test("duplicate registration does not disclose account existence", async () => {
      const email = `duplicate-${crypto.randomUUID()}@example.test`;
      const args = { email, password: "Duplicate-Password-2026!", ip: "dup", pool, mailer: {
        sendVerificationEmail: mail.sendVerificationEmail.bind(mail)
      }};
      const first = await auth.register(args);
      const second = await auth.register(args);
      assert.deepEqual(first, second);
    });

    await t.test("email delivery failures invalidate issued reset tokens", async () => {
      const email = `delivery-${crypto.randomUUID()}@example.test`;
      await auth.register({ email, password: "Delivery-Password-2026!", ip: "delivery-reg", pool, mailer: {
        sendVerificationEmail: mail.sendVerificationEmail.bind(mail)
      }});
      await auth.verifyEmail({ token: mail.verification.at(-1).token, pool });
      await assert.rejects(
        reset.requestPasswordReset({ email, ip: "delivery-reset", pool, mailer: {
          async sendPasswordResetEmail() { throw new Error("mock SMTP failure"); }
        }}),
        { code: "EMAIL_DELIVERY_FAILED" }
      );
      const pending = await pool.query(
        "SELECT COUNT(*)::int AS count FROM local_auth_password_reset_tokens t JOIN local_auth_users u ON u.id=t.user_id WHERE u.email_normalized=$1 AND t.consumed_at IS NULL",
        [email]
      );
      assert.equal(pending.rows[0].count, 0);
    });

    await t.test("rate limiting is shared through PostgreSQL", async () => {
      for (let i = 0; i < 10; i++) {
        const rateIp = `rate-test-${crypto.randomUUID()}`;
      for (let i = 0; i < 10; i++) {
        await auth.enforceRateLimit({ ip: rateIp, email: `rate-${i}@example.test`, action: "test", pool });
      }
      await assert.rejects(
        auth.enforceRateLimit({ ip: rateIp, email: "rate-final@example.test", action: "test", pool }),
        { code: "RATE_LIMITED" }
      );
    });
  } finally {
    // Only test-prefixed local_auth rows are cleaned. Never use this test DB against production.
    await pool.query("DELETE FROM local_auth_users WHERE email_normalized LIKE 'test-%@example.test' OR email_normalized LIKE 'race-%@example.test' OR email_normalized LIKE 'duplicate-%@example.test' OR email_normalized LIKE 'delivery-%@example.test'");
    await pool.end();
  }
});
