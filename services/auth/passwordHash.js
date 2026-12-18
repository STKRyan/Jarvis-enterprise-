"use strict";

const bcrypt = require("bcryptjs");
const configuredRounds = Number.parseInt(process.env.BCRYPT_ROUNDS || "12", 10);
const BCRYPT_ROUNDS = Number.isFinite(configuredRounds)
  ? Math.min(14, Math.max(12, configuredRounds))
  : 12;

function validatePassword(password) {
  if (typeof password !== "string") return "Password is required.";
  if (password.length < 12) return "Password must be at least 12 characters.";
  if (Buffer.byteLength(password, "utf8") > 72) return "Password must be no more than 72 UTF-8 bytes for bcrypt.";
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) ||
      !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    return "Password must include uppercase, lowercase, a number, and a symbol.";
  }
  return null;
}

async function hashPassword(password) {
  const problem = validatePassword(password);
  if (problem) {
    const error = new Error(problem);
    error.code = "INVALID_PASSWORD";
    throw error;
  }
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

async function verifyPassword(password, hash) {
  if (typeof password !== "string" || typeof hash !== "string" || !hash) return false;
  return bcrypt.compare(password, hash);
}

module.exports = { hashPassword, verifyPassword, validatePassword };
