'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOutcomeStore } = require('../src/performance/outcome-store');

function fakeDb() {
  const rows = [];
  const client = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO jarvis_trade_outcomes')) {
        if (rows.some(x => x.trade_id === params[1])) return { rows:[] };
        const row = { id: rows.length+1, trade_id:params[1], strategy_key:params[2], outcome:params[3], settled_at:params[7] };
        rows.push(row); return { rows:[row] };
      }
      if (sql.includes('SELECT id,trade_id')) return { rows: rows.filter(x => x.trade_id===params[1]) };
      return { rows:[] };
    }, release() {}
  };
  return { rows, connect:async()=>client, query:async()=>({rows:[]}) };
}

test('only verified settlements persist and duplicate outcomes do not increment twice', async () => {
  const db=fakeDb(), store=createOutcomeStore({db});
  const record={userId:'user-1',tradeId:'trade-1',strategy:'snipe',outcome:'win',
    settlementId:'settlement-1',settlementSource:'exchange',verifiedAt:'2026-12-13T00:00:00Z',
    settledAt:'2026-12-13T00:00:00Z',verified:true,realizedPnl:1.25};
  await assert.rejects(store.recordVerifiedOutcome({...record,verified:false}),/unverified/);
  assert.equal((await store.recordVerifiedOutcome(record)).inserted,true);
  assert.equal((await store.recordVerifiedOutcome(record)).inserted,false);
  assert.equal(db.rows.length,1);
});
