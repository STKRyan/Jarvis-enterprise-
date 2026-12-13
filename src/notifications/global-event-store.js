'use strict';

// Durable global event creation and per-user fan-out. Delivery transport is injected.
function createGlobalEventStore({ db }) {
  if (!db || typeof db.query !== 'function') throw new TypeError('db.query required');

  async function persistGlobalEvent({ eventKey, eventType, market, payload }) {
    const result = await db.query(`
      INSERT INTO jarvis_global_events(event_key,event_type,market,payload)
      VALUES($1,$2,$3,$4::jsonb)
      ON CONFLICT(event_key) DO UPDATE SET event_key=EXCLUDED.event_key
      RETURNING id,event_key,event_type,market,payload,created_at
    `, [eventKey, eventType, market || null, JSON.stringify(payload || {})]);
    return result.rows[0];
  }

  async function enqueueForUsers(eventId, userIds) {
    if (!Array.isArray(userIds) || userIds.length === 0) return 0;
    const result = await db.query(`
      INSERT INTO jarvis_user_event_delivery(event_id,user_id)
      SELECT $1, user_id FROM unnest($2::uuid[]) AS user_id
      ON CONFLICT(event_id,user_id) DO NOTHING
    `, [eventId, userIds]);
    return result.rowCount || 0;
  }

  async function acknowledge({ eventId, userId }) {
    await db.query(`UPDATE jarvis_user_event_delivery SET status='acknowledged',acknowledged_at=NOW()
      WHERE event_id=$1 AND user_id=$2 AND status IN ('pending','delivered')`, [eventId, userId]);
  }

  async function replayForUser({ userId, afterSequence = 0, limit = 100 }) {
    const result = await db.query(`
      SELECT e.id AS sequence, e.id AS eventId, e.event_type AS type, e.market,
        e.payload AS data, e.created_at AS observedAt, d.status
      FROM jarvis_user_event_delivery d
      JOIN jarvis_global_events e ON e.id=d.event_id
      WHERE d.user_id=$1 AND e.id>$2
      ORDER BY e.id ASC LIMIT $3
    `, [userId, afterSequence, Math.min(100, Math.max(1, limit))]);
    return (result.rows || []).map(row => ({
      sequence: Number(row.sequence), eventId: String(row.eventId),
      type: row.type, market: row.market, data: row.data, observedAt: row.observedAt
    }));
  }

  return { persistGlobalEvent, enqueueForUsers, acknowledge, replayForUser };
}

module.exports = { createGlobalEventStore };
