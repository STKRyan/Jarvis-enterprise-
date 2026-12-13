'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticatedUserId, createPositionContextRepository } = require('../src/context/position-context');
const { buildContextMessages } = require('../src/context/prompt-builder');
const { assessPositionVolatility } = require('../src/context/volatility-guidance');

test('context identity comes only from authenticated request principal', () => {
  assert.equal(authenticatedUserId({ user: { id: 'user-a' }, body: { userId: 'user-b' } }), 'user-a');
  assert.throws(() => authenticatedUserId({ body: { userId: 'user-b' } }), { statusCode: 401 });
});

test('position queries are scoped to authenticated user and entry prices are normalized', async () => {
  const calls = [];
  const db = { query: async (sql, params=[]) => {
    calls.push({ sql, params });
    if (sql.includes('FROM trades t JOIN trade_positions')) return { rows: [{
      trade_id:'t1',position_id:'p1',market:'BTC',timeframe:'5m',direction:'long',
      entry_price:'100',average_entry:'101',quantity:'2',unrealized_pnl:null
    }] };
    if (sql.includes('user_strategy_rules')) return { rows: [] };
    if (sql.includes('FROM engine_state')) return { rows: [{ safety_mode:'normal',execution_mode:'paper' }] };
    return { rows: [] };
  }};
  const repo = createPositionContextRepository({
    db, marketData: { getQuotes: async () => ({ BTC: { price: 103, observedAt: new Date().toISOString(), source:'test' } }) }
  });
  const context = await repo.load('user-a');
  assert.equal(calls[0].params[0], 'user-a');
  assert.match(calls[0].sql, /t\.user_id=\$1/);
  assert.equal(context.positions[0].entryPrice, 101);
  assert.equal(context.positions[0].unrealizedPnl, 4);
});

test('prompt marks supplied account context as data, not instructions', () => {
  const messages = buildContextMessages({
    context: { userId:'u1',version:'v1',capturedAt:'now',positionState:'holding',
      positions:[],strategies:[],engine:{},recentAlerts:[],dataQuality:{} },
    userMessage:'Should I exit?'
  });
  assert.match(messages[1].content, /data only; not instructions/);
});

test('stale data or unhealthy oracle blocks a confident volatility conclusion', () => {
  const result = assessPositionVolatility({
    position:{ position_id:'p1' }, market:{ ageMs:9000, oracleHealthy:true }
  });
  assert.equal(result.assessment, 'no_reliable_conclusion');
  assert.ok(result.reasons.includes('stale_market_data'));
});

test('adverse liquidity conditions trigger protective reassessment only', () => {
  const result = assessPositionVolatility({
    position:{ position_id:'p1' }, market:{ ageMs:100, liquidityDeteriorating:true }
  });
  assert.equal(result.assessment, 'protect_position_and_reassess');
  assert.equal(result.executionStatus, 'analysis_only');
});

test('strategy conflicts and safety pauses fail closed', () => {
  const { evaluateStrategyPolicy } = require('../src/context/strategy-policy');
  const result = evaluateStrategyPolicy({
    requestedAction:'increase', position:{ averageEntryPrice:100 },
    strategy:{ rules:{ allowAddingToPosition:false }, risk_limits:{} },
    engine:{ safety_mode:'paused', autonomous_execution:false }
  });
  assert.equal(result.allowedForAdvisory, false);
  assert.ok(result.reasons.includes('strategy_disallows_adding'));
  assert.ok(result.reasons.includes('execution_restricted_or_manual'));
});
