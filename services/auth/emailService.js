"use strict";

const nodemailer = require("nodemailer");

let transporter;

function getTransporter() {
  if (transporter) return transporter;
  const required = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) {
    const error = new Error("Email delivery is not configured.");
    error.code = "EMAIL_AUTH_SMTP_NOT_CONFIGURED";
    throw error;
  }
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000
  });
  return transporter;
}

function appUrl(path, token) {
  const base = process.env.APP_BASE_URL;
  if (!base) throw new Error("APP_BASE_URL is required for email links.");
  const parsed = new URL(base);
  if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") {
    throw new Error("APP_BASE_URL must use HTTPS in production.");
  }
  parsed.pathname = path;
  parsed.search = new URLSearchParams({ token }).toString();
  parsed.hash = "";
  return parsed.toString();
}

async function sendVerificationEmail(email, token) {
  const link = appUrl("/verify-email", token);
  return getTransporter().sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "Verify your Jarvis Enterprises email",
    text: `Welcome to Jarvis Enterprises. Verify your email using this link: ${link}\nThis link expires in 24 hours. If you did not request this, you can ignore this message.`,
    html: `<p>Welcome to <strong>Jarvis Enterprises</strong>.</p><p><a href="${link}">Verify your email address</a></p><p>This link expires in 24 hours. If you did not request this, you can ignore this message.</p>`
  });
}

async function sendPasswordResetEmail(email, token) {
  const link = appUrl("/reset-password", token);
  return getTransporter().sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "Jarvis Enterprises password reset",
    text: `A password reset was requested for your Jarvis Enterprises account. Reset your password using this link: ${link}\nThis link expires in exactly 30 minutes. If you did not request this, ignore this email.`,
    html: `<p>A password reset was requested for your <strong>Jarvis Enterprises</strong> account.</p><p><a href="${link}">Reset your password</a></p><p>This link expires in exactly 30 minutes. If you did not request this, ignore this email.</p>`
  });
}

function setTransporterForTests(value) { transporter = value; }

module.exports = { sendVerificationEmail, sendPasswordResetEmail, setTransporterForTests };
