'use strict';

const STRATEGIES = new Set(['snipe','scalp','flip','hold']);

function createOutcomeStore({ db }) {
  if (!db || typeof db.connect !== 'function') throw new TypeError('db.connect required');

  async function recordVerifiedOutcome(input) {
    const userId = input && input.userId;
    const tradeId = input && input.tradeId;
    const strategy = String(input && input.strategy || '').toLowerCase();
    const outcome = String(input && input.outcome || '').toLowerCase();
    const settlementId = input && input.settlementId;
    const settlementSource = input && input.settlementSource;
    const verifiedAt = input && input.verifiedAt;
    const settledAt = input && input.settledAt;
    if (!userId || !tradeId || !STRATEGIES.has(strategy)) throw new TypeError('authenticated user, trade, and valid strategy required');
    if (!['win','loss','void'].includes(outcome)) throw new TypeError('outcome must be win, loss, or void');
    if (!settlementId || !settlementSource || !verifiedAt || !settledAt) {
      throw new TypeError('verified settlement evidence is required');
    }
    if (input.verified !== true) throw new TypeError('unverified outcomes cannot update performance');

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(`
        INSERT INTO jarvis_trade_outcomes
          (user_id,trade_id,strategy_key,outcome,settlement_id,settlement_source,
           verified_at,settled_at,realized_pnl,metadata)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
        ON CONFLICT (user_id,trade_id) DO NOTHING
        RETURNING id, trade_id, strategy_key, outcome, settled_at
      `, [userId, tradeId, strategy, outcome, settlementId, settlementSource,
        verifiedAt, settledAt, input.realizedPnl == null ? null : input.realizedPnl,
        JSON.stringify(input.metadata || {})]);
      const row = inserted.rows && inserted.rows[0];
      if (!row) {
        const existing = await client.query(`
          SELECT id,trade_id,strategy_key,outcome,settled_at
          FROM jarvis_trade_outcomes WHERE user_id=$1 AND trade_id=$2
        `, [userId, tradeId]);
        await client.query('COMMIT');
        return { inserted: false, outcome: existing.rows[0] || null };
      }
      await client.query('COMMIT');
      return { inserted: true, outcome: row };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function getPerformance({ userId }) {
    if (!userId) throw new TypeError('authenticated user required');
    const result = await db.query(`
      SELECT strategy_key, closed_trades, wins, losses, voids,
             win_rate_percent, realized_pnl, last_settled_at
      FROM jarvis_strategy_performance WHERE user_id=$1
      ORDER BY CASE strategy_key WHEN 'snipe' THEN 1 WHEN 'scalp' THEN 2
        WHEN 'flip' THEN 3 WHEN 'hold' THEN 4 ELSE 5 END
    `, [userId]);
    return result.rows || [];
  }

  return { recordVerifiedOutcome, getPerformance };
}

module.exports = { createOutcomeStore };
