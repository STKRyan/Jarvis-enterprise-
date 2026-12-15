"use strict";
const nodemailer = require("nodemailer");
let transporter;
function getTransporter() {
  if (transporter) return transporter;
  const keys=["SMTP_HOST","SMTP_PORT","SMTP_USER","SMTP_PASSWORD","SMTP_FROM"];
  const missing=keys.filter(k=>!process.env[k]);
  if (!missing.length) {
    transporter=nodemailer.createTransport({
      host:process.env.SMTP_HOST, port:Number(process.env.SMTP_PORT),
      secure:Number(process.env.SMTP_PORT)===465,
      auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},
      connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000
    });
    return transporter;
  }
  if (process.env.SMTP_URL) {
    transporter=nodemailer.createTransport(process.env.SMTP_URL,{
      connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000
    });
    return transporter;
  }
  const e=new Error("Email delivery is not configured. Set SMTP_HOST settings or SMTP_URL.");
  e.code="EMAIL_AUTH_SMTP_NOT_CONFIGURED"; throw e;
}
function appUrl(path,token) {
  if(!process.env.APP_BASE_URL) throw new Error("APP_BASE_URL is required for email links.");
  const parsed=new URL(process.env.APP_BASE_URL);
  if(process.env.NODE_ENV==="production" && parsed.protocol!=="https:") throw new Error("APP_BASE_URL must use HTTPS in production.");
  parsed.pathname=path; parsed.search=new URLSearchParams({token}).toString(); parsed.hash="";
  return parsed.toString();
}
async function sendVerificationEmail(email,token) {
  const link=appUrl("/verify-email",token);
  return getTransporter().sendMail({from:process.env.SMTP_FROM||process.env.SMTP_FROM_FALLBACK,to:email,
    subject:"Verify your Jarvis Enterprises email",
    text:"Welcome to Jarvis Enterprises. Verify your email: "+link+"\nThis link expires in 24 hours.",
    html:'<p>Welcome to <strong>Jarvis Enterprises</strong>.</p><p><a href="'+link+'">Verify your email address</a></p><p>This link expires in 24 hours.</p>'});
}
async function sendPasswordResetEmail(email,token) {
  const link=appUrl("/reset-password",token);
  return getTransporter().sendMail({from:process.env.SMTP_FROM||process.env.SMTP_FROM_FALLBACK,to:email,
    subject:"Jarvis Enterprises password reset",
    text:"A password reset was requested. Reset using: "+link+"\nThis link expires in 30 minutes.",
    html:'<p>A password reset was requested for <strong>Jarvis Enterprises</strong>.</p><p><a href="'+link+'">Reset your password</a></p><p>This link expires in 30 minutes.</p>'});
}
function setTransporterForTests(value){transporter=value;}
module.exports={sendVerificationEmail,sendPasswordResetEmail,setTransporterForTests,getTransporter};
