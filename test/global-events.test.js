'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGlobalEventStore } = require('../src/notifications/global-event-store');

test('global event persistence has no dependency on conversational LLM latency', async () => {
  const calls = [];
  const db = { query: async (sql, params) => {
    calls.push({ sql, params });
    return { rows:[{ id:7,event_key:params[0],event_type:params[1],payload:JSON.parse(params[3]) }], rowCount:1 };
  }};
  const store = createGlobalEventStore({ db });
  const event = await store.persistGlobalEvent({
    eventKey:'btc-breakout-001',eventType:'GLOBAL_TRADE_ALERT',market:'BTC',payload:{ direction:'up' }
  });
  assert.equal(event.id,7);
  assert.match(calls[0].sql,/INSERT INTO jarvis_global_events/);
  assert.equal(calls[0].sql.includes('LLM'),false);
});

test('per-user event enqueue is idempotent', async () => {
  let sqlSeen = '';
  const store = createGlobalEventStore({ db:{ query:async sql => { sqlSeen=sql; return { rows:[],rowCount:0 }; } } });
  await store.enqueueForUsers(1,['00000000-0000-4000-8000-000000000001']);
  assert.match(sqlSeen,/ON CONFLICT\(event_id,user_id\) DO NOTHING/);
});
