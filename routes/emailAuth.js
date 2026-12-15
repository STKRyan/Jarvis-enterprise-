"use strict";

const express = require("express");
const auth = require("../services/auth/emailAuthService");
const reset = require("../services/auth/passwordResetService");

const router = express.Router();
const COOKIE = auth.SESSION_COOKIE;
const isProduction = process.env.NODE_ENV === "production";
const cookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: "lax",
  path: "/",
  maxAge: auth.SESSION_TTL_MS
};

function tokenFrom(req) {
  const header = String(req.headers.cookie || "");
  const item = header.split(";").map(v => v.trim()).find(v => v.startsWith(COOKIE + "="));
  return item ? decodeURIComponent(item.slice(COOKIE.length + 1)) : null;
}
function setSession(res, token) { res.cookie(COOKIE, token, cookieOptions); }
function clearSession(res) {
  res.clearCookie(COOKIE, { httpOnly: true, secure: isProduction, sameSite: "lax", path: "/" });
}
function noStore(res) {
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
}
function publicError(res, error) {
  if (error.code === "RATE_LIMITED") return res.status(429).json({ error: error.message });
  if (["INVALID_EMAIL", "INVALID_PASSWORD", "INVALID_CURRENT_PASSWORD", "INVALID_RESET_TOKEN", "INVALID_CREDENTIALS"].includes(error.code)) {
    return res.status(400).json({ error: error.message });
  }
  if (error.code === "EMAIL_DELIVERY_FAILED") return res.status(503).json({ error: "Email delivery is temporarily unavailable. Please try again later." });
  console.error("[email-auth] Request failed:", String(error?.code || "ERROR"), String(error?.message || "unknown").slice(0, 200));
  return res.status(500).json({ error: "Authentication service is temporarily unavailable." });
}
async function requireLocalSession(req, res, next) {
  try {
    const token = tokenFrom(req);
    const user = await auth.authenticateSession(token);
    if (!user) {
      clearSession(res);
      return res.status(401).json({ error: "Local email sign-in required." });
    }
    req.localEmailUser = user;
    req.localEmailSessionToken = token;
    return next();
  } catch (error) { return publicError(res, error); }
}

// These routes use only local_auth_* tables and the jarvis_local_session cookie.
// They do not inspect or modify any external Discord OAuth identity or session.
router.post("/api/auth/register", async (req, res) => {
  noStore(res);
  try {
    const result = await auth.register({ email: req.body?.email, password: req.body?.password, ip: req.ip });
    return res.status(202).json(result);
  } catch (error) { return publicError(res, error); }
});

router.post("/api/auth/verify-email", async (req, res) => {
  noStore(res);
  try {
    const verified = await auth.verifyEmail({ token: req.body?.token });
    return verified ? res.json({ verified: true }) : res.status(400).json({ verified: false, error: "Verification link is invalid or expired." });
  } catch (error) { return publicError(res, error); }
});

router.post("/api/auth/login", async (req, res) => {
  noStore(res);
  try {
    const result = await auth.login({ email: req.body?.email, password: req.body?.password, ip: req.ip });
    setSession(res, result.token);
    return res.json({ authenticated: true, user: result.user });
  } catch (error) { return publicError(res, error); }
});

router.post("/api/auth/logout", async (req, res) => {
  noStore(res);
  try {
    await auth.logout(tokenFrom(req));
    clearSession(res);
    return res.json({ loggedOut: true });
  } catch (error) { return publicError(res, error); }
});

router.post("/api/auth/forgot-password", async (req, res) => {
  noStore(res);
  try {
    await reset.requestPasswordReset({ email: req.body?.email, ip: req.ip });
    return res.status(202).json({ accepted: true, message: "If an eligible account exists, a recovery email will be sent." });
  } catch (error) { return publicError(res, error); }
});

router.get("/api/auth/reset-password/validate", async (req, res) => {
  noStore(res);
  try {
    const valid = await reset.validateResetToken({ token: req.query?.token });
    return res.json({ valid });
  } catch (error) { return publicError(res, error); }
});

router.post("/api/auth/reset-password", async (req, res) => {
  noStore(res);
  try {
    await reset.resetPassword({ token: req.body?.token, newPassword: req.body?.newPassword });
    clearSession(res);
    return res.json({ reset: true, message: "Password updated. Sign in with your new password." });
  } catch (error) { return publicError(res, error); }
});

router.post("/api/auth/change-password", requireLocalSession, async (req, res) => {
  noStore(res);
  try {
    await auth.changePassword({
      userId: req.localEmailUser.id,
      currentPassword: req.body?.currentPassword,
      newPassword: req.body?.newPassword
    });
    clearSession(res);
    return res.json({ changed: true, message: "Password changed. Please sign in again." });
  } catch (error) { return publicError(res, error); }
});

module.exports = router;
