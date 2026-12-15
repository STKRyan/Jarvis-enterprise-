"use strict";

const express = require("express");
const { getPool } = require("../services/db");

const router = express.Router();
const ASSETS = new Set(["BTC", "ETH", "SOL", "XRP", "ZEC", "HYPE", "DOGE", "BNB", "GOLD", "SILVER", "OIL"]);
const PROVIDERS = new Set(["kalshi", "polymarket"]);

function noStore(res) {
  res.set("Cache-Control", "no-store");
}

function safePool(res) {
  try { return getPool(); }
  catch (_) {
    res.status(503).json({ error: "Historical database is not configured." });
    return null;
  }
}

router.get("/api/market-history/summary", async (_req, res) => {
  noStore(res);
  const pool = safePool(res);
  if (!pool) return;
  try {
    const result = await pool.query(`
      SELECT provider, asset, COUNT(*)::bigint AS rows,
             to_char(MIN(observed_at), 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS first_observation,
             to_char(MAX(observed_at), 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS latest_observation
      FROM market_probability_history
      GROUP BY provider, asset
      ORDER BY asset, provider
    `);
    return res.json({ available: true, summary: result.rows.map(row => ({
      provider: row.provider,
      asset: row.asset,
      rows: Number(row.rows),
      firstObservation: row.first_observation,
      latestObservation: row.latest_observation
    })) });
  } catch (error) {
    if (error.code === "42P01") return res.json({ available: false, summary: [], message: "Historical tables have not been created or imported yet." });
    console.error("[market-history] summary failed:", String(error.message || error).slice(0, 250));
    return res.status(503).json({ error: "Historical data is temporarily unavailable." });
  }
});

router.get("/api/market-history/series", async (req, res) => {
  noStore(res);
  const asset = String(req.query.asset || "BTC").toUpperCase();
  const provider = String(req.query.provider || "polymarket").toLowerCase();
  const limit = Math.max(10, Math.min(1000, Number.parseInt(req.query.limit || "500", 10) || 500));
  if (!ASSETS.has(asset) || !PROVIDERS.has(provider)) {
    return res.status(400).json({ error: "Choose a supported asset and provider." });
  }
  const pool = safePool(res);
  if (!pool) return;
  try {
    const result = await pool.query(`
      SELECT market_id, token_id, market_title,
             to_char(observed_at, 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS observed_at,
             interval_minutes, implied_probability, raw_price
      FROM market_probability_history
      WHERE asset = $1 AND provider = $2
      ORDER BY observed_at DESC
      LIMIT $3
    `, [asset, provider, limit]);
    const points = result.rows.reverse().map(row => ({
      marketId: row.market_id,
      tokenId: row.token_id,
      title: row.market_title,
      observedAt: row.observed_at,
      intervalMinutes: row.interval_minutes,
      probability: Number(row.implied_probability),
      rawPrice: row.raw_price === null ? null : Number(row.raw_price)
    }));
    return res.json({ asset, provider, count: points.length, points });
  } catch (error) {
    if (error.code === "42P01") return res.json({ asset, provider, count: 0, points: [], message: "Historical tables have not been created or imported yet." });
    console.error("[market-history] series failed:", String(error.message || error).slice(0, 250));
    return res.status(503).json({ error: "Historical series is temporarily unavailable." });
  }
});

module.exports = router;
