const memory = { signals: [], trades: [], audit: [] };
let pool = null;
let ready = false;
let initError = null;

async function initialize() {
  if (!process.env.DATABASE_URL) { initError = "DATABASE_URL is not configured; persistence is memory-only."; return false; }
  try {
    const { Pool } = require("pg");
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
      max: 3, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS jarvis_engine_signals (
        id BIGSERIAL PRIMARY KEY, timeframe TEXT NOT NULL, market TEXT NOT NULL,
        status TEXT NOT NULL, direction TEXT NOT NULL, confidence DOUBLE PRECISION NOT NULL,
        payload JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS jarvis_engine_signals_time_idx ON jarvis_engine_signals(timeframe, market, created_at DESC);
      CREATE TABLE IF NOT EXISTS jarvis_engine_trades (
        id BIGSERIAL PRIMARY KEY, signal_id BIGINT, timeframe TEXT NOT NULL, market TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('WIN','LOSS','BREAKEVEN','OPEN')),
        entry_price DOUBLE PRECISION NOT NULL, exit_price DOUBLE PRECISION,
        pnl DOUBLE PRECISION, fees DOUBLE PRECISION NOT NULL DEFAULT 0,
        payload JSONB NOT NULL, closed_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS jarvis_engine_trades_stats_idx ON jarvis_engine_trades(timeframe, market, outcome);
      CREATE TABLE IF NOT EXISTS jarvis_engine_audit (
        id BIGSERIAL PRIMARY KEY, event TEXT NOT NULL, payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    ready = true;
    return true;
  } catch (error) { initError = error.message; if (pool) await pool.end().catch(() => {}); pool = null; return false; }
}

async function recordSignal(signal, market) {
  const item = { ...signal, market, storedAt: new Date().toISOString() };
  if (pool) {
    const q = await pool.query("INSERT INTO jarvis_engine_signals(timeframe,market,status,direction,confidence,payload) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [signal.timeframe, market, signal.status, signal.direction, signal.confidence, item]);
    return { id: q.rows[0].id, persisted: true };
  }
  memory.signals.push(item); if (memory.signals.length > 500) memory.signals.shift();
  return { id: null, persisted: false };
}
async function recordTrade(trade) {
  if (!["WIN","LOSS","BREAKEVEN","OPEN"].includes(trade.outcome)) throw new Error("Invalid trade outcome.");
  if (!["5m","15m"].includes(trade.timeframe) || !Number.isFinite(Number(trade.entryPrice))) throw new Error("Invalid trade record.");
  const payload = { ...trade, recordedAt: new Date().toISOString() };
  if (pool) {
    const q = await pool.query("INSERT INTO jarvis_engine_trades(signal_id,timeframe,market,outcome,entry_price,exit_price,pnl,fees,payload,closed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
      [trade.signalId || null, trade.timeframe, trade.market, trade.outcome, trade.entryPrice, trade.exitPrice ?? null, trade.pnl ?? null, trade.fees || 0, payload, trade.outcome === "OPEN" ? null : new Date()]);
    return { id: q.rows[0].id, persisted: true };
  }
  payload.id = `paper_${Date.now()}_${memory.trades.length+1}`;
  memory.trades.push(payload); return { id: payload.id, persisted: false };
}
async function listTrades({ outcome = null, limit = 100 } = {}) {
  const safeLimit = Math.max(1, Math.min(250, Number(limit) || 100));
  if (pool) {
    const q = await pool.query(
      "SELECT id, timeframe, market, outcome, entry_price, exit_price, pnl, payload, closed_at FROM jarvis_engine_trades WHERE ($1::text IS NULL OR outcome=$1) ORDER BY id DESC LIMIT $2",
      [outcome, safeLimit]
    );
    return q.rows.map(row => ({
      id: row.id, ...row.payload, outcome: row.outcome,
      entryPrice: row.entry_price, exitPrice: row.exit_price, pnl: row.pnl, closedAt: row.closed_at
    }));
  }
  return memory.trades.filter(t => !outcome || t.outcome === outcome).slice(-safeLimit).reverse();
}
async function audit(event, payload = {}) {
  if (pool) await pool.query("INSERT INTO jarvis_engine_audit(event,payload) VALUES($1,$2)", [event, payload]);
  else memory.audit.push({ event, payload, at: new Date().toISOString() });
}
async function stats(timeframe, market) {
  if (pool) {
    const q = await pool.query(`SELECT COUNT(*) FILTER (WHERE outcome IN ('WIN','LOSS'))::int AS sample,
      COUNT(*) FILTER (WHERE outcome='WIN')::int AS wins,
      COUNT(*) FILTER (WHERE outcome='LOSS')::int AS losses,
      COUNT(*) FILTER (WHERE outcome='OPEN')::int AS open
      FROM jarvis_engine_trades WHERE timeframe=$1 AND market=$2`, [timeframe, market]);
    const row = q.rows[0], sample = row.sample || 0;
    return { timeframe, market, sample, wins: row.wins, losses: row.losses, open: row.open, winRate: sample ? row.wins / sample : null, statisticallyUsable: sample >= 30, persistence: "postgres" };
  }
  const trades = memory.trades.filter(t => t.timeframe === timeframe && t.market === market);
  const wins = trades.filter(t => t.outcome === "WIN").length, losses = trades.filter(t => t.outcome === "LOSS").length;
  const sample = wins + losses;
  return { timeframe, market, sample, wins, losses, open: trades.filter(t => t.outcome === "OPEN").length, winRate: sample ? wins / sample : null, statisticallyUsable: sample >= 30, persistence: "memory-only" };
}
function health() { return { connected: ready, persistence: ready ? "postgres" : "memory-only", warning: initError }; }
module.exports = { initialize, recordSignal, recordTrade, listTrades, audit, stats, health };
