"use strict";

const { Pool } = require("pg");
let pool;

function getPool() {
  if (pool) return pool;
  if (!process.env.DATABASE_URL) {
    const error = new Error("DATABASE_URL is required for standalone email authentication.");
    error.code = "EMAIL_AUTH_DATABASE_NOT_CONFIGURED";
    throw error;
  }
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSLMODE === "disable" ? false :
      (process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined),
    max: Number(process.env.EMAIL_AUTH_DB_POOL_MAX || 5),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000
  });
  pool.on("error", error => console.error(
    "[email-auth] PostgreSQL pool error:", String(error?.message || "unknown").slice(0, 300)
  ));
  return pool;
}

async function query(text, values) {
  return getPool().query(text, values);
}

async function withTransaction(work, poolOverride) {
  const client = await (poolOverride || getPool()).connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    throw error;
  } finally {
    client.release();
  }
}

async function closePool() {
  if (!pool) return;
  const current = pool;
  pool = undefined;
  await current.end();
}

module.exports = { getPool, query, withTransaction, closePool };
