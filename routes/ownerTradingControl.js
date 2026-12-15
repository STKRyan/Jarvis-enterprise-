"use strict";

const express = require("express");
const auth = require("../services/auth/emailAuthService");
const { getPool, withTransaction } = require("../services/db");

const router = express.Router();
const COOKIE = auth.SESSION_COOKIE;

function tokenFrom(req) {
  const header = String(req.headers.cookie || "");
  const item = header.split(";").map(v => v.trim()).find(v => v.startsWith(COOKIE + "="));
  if (!item) return null;
  try { return decodeURIComponent(item.slice(COOKIE.length + 1)); } catch (_) { return null; }
}
async function requireOwner(req, res, next) {
  try {
    const user = await auth.authenticateSession(tokenFrom(req));
    if (!user) return res.status(401).json({ error: "Local email sign-in required." });
    if (user.role !== "owner") return res.status(403).json({ error: "Owner access required." });
    req.ownerUser = user;
    return next();
  } catch (error) {
    console.error("[owner-controls] Authentication failed:", String(error?.message || error).slice(0, 200));
    return res.status(503).json({ error: "Owner controls are temporarily unavailable." });
  }
}
async function currentState(pool = getPool()) {
  const result = await pool.query(`
    SELECT singleton_id, master_enabled, paper_threshold_bypass, updated_by, reason, updated_at
    FROM jarvis_global_trading_control WHERE singleton_id = 1
  `);
  if (!result.rowCount) throw new Error("Owner trading-control migration 007 has not been applied.");
  const ledger = await pool.query("SELECT to_regclass('public.jarvis_paper_call_ledger') AS table_name");
  let completedPaperCalls = 0;
  if (ledger.rows[0]?.table_name) {
    const calls = await pool.query(`
      SELECT COUNT(*)::int AS completed
      FROM jarvis_paper_call_ledger
      WHERE call_type = 'initial' AND outcome IN ('win', 'loss')
        AND COALESCE(evidence->>'source', '') <> 'historical_replay'
    `);
    completedPaperCalls = Number(calls.rows[0]?.completed || 0);
  }
  const row = result.rows[0];
  const thresholdMet = completedPaperCalls >= 100;
  const available = Boolean(row.master_enabled) && (Boolean(row.paper_threshold_bypass) || thresholdMet);
  return {
    masterEnabled: Boolean(row.master_enabled),
    paperThresholdBypass: Boolean(row.paper_threshold_bypass),
    completedPaperCalls,
    requiredPaperCalls: 100,
    thresholdMet,
    liveTradingAvailable: available,
    executionEnabled: false,
    separateExecutionApprovalRequired: true,
    updatedBy: row.updated_by,
    reason: row.reason,
    updatedAt: row.updated_at
  };
}

router.get("/api/owner/trading-control", requireOwner, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try { return res.json(await currentState()); }
  catch (error) {
    console.error("[owner-controls] Read failed:", String(error?.message || error).slice(0, 300));
    return res.status(503).json({ error: "Trading controls are not initialized. Apply database migration 007 first." });
  }
});

router.put("/api/owner/trading-control", requireOwner, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const masterEnabled = req.body?.masterEnabled;
  const bypass = req.body?.paperThresholdBypass;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  if (typeof masterEnabled !== "boolean" || typeof bypass !== "boolean" || !reason) {
    return res.status(400).json({ error: "masterEnabled, paperThresholdBypass, and a short reason are required." });
  }
  try {
    await withTransaction(async client => {
      const prior = await client.query("SELECT master_enabled, paper_threshold_bypass, updated_by, reason FROM jarvis_global_trading_control WHERE singleton_id = 1 FOR UPDATE");
      if (!prior.rowCount) throw new Error("Owner trading-control migration 007 has not been applied.");
      const previous = prior.rows[0];
      const updated = await client.query(`
        UPDATE jarvis_global_trading_control
        SET master_enabled = $1, paper_threshold_bypass = $2, updated_by = $3, reason = $4, updated_at = NOW()
        WHERE singleton_id = 1
        RETURNING master_enabled, paper_threshold_bypass, updated_by, reason, updated_at
      `, [masterEnabled, bypass, req.ownerUser.id, reason]);
      await client.query(`
        INSERT INTO jarvis_global_trading_control_audit
          (singleton_id, changed_by, previous_state, new_state)
        VALUES (1, $1, $2::jsonb, $3::jsonb)
      `, [req.ownerUser.id, JSON.stringify(previous), JSON.stringify(updated.rows[0])]);
    });
    return res.json(await currentState());
  } catch (error) {
    console.error("[owner-controls] Update failed:", String(error?.message || error).slice(0, 300));
    return res.status(503).json({ error: "Trading controls could not be saved. Confirm migration 007 is applied." });
  }
});

module.exports = router;
