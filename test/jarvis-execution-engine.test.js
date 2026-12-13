'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JarvisExecutionEngine } = require('../src/execution/jarvis-execution-engine');

function setup(overrides = {}) {
  const saved = [];
  const outcomes = [];
  const outcomeStore = {
    async recordVerifiedOutcome(input) {
      if (outcomes.some(x => x.tradeId === input.tradeId)) return { inserted: false, outcome: input };
      outcomes.push(input); return { inserted: true, outcome: input };
    },
    async getPerformance() { return []; }
  };
  const engine = new JarvisExecutionEngine({
    outcomeStore,
    submitPaperOrder: async ({signal}) => ({tradeId: 'trade-' + signal.id, orderId: 'order-' + signal.id, status:'accepted'}),
    persistExecution: async record => saved.push(record),
    verifySettlement: async () => ({verified:false}),
    getRiskProfile: async ({userId,accountId}) => ({userId,accountId,level:'moderate',maxRiskPercent:0.5,maxDailyDrawdownPercent:5,maxOpenPositions:2,mode:'paper'}),
    ...overrides
  });
  return { engine, saved, outcomes, outcomeStore };
}
const signal = (overrides = {}) => ({id:'s-1',type:'scalp',direction:'long',entry:100,atr:2,stop:98,target:103.5,...overrides});

test('isolates four strategy queues and validates both stop and target', () => {
  const {engine} = setup();
  assert.equal(engine.enqueueSignal(signal()), true);
  assert.equal(engine.queues.scalp.length, 1);
  assert.equal(engine.queues.snipe.length, 0);
  assert.equal(engine.enqueueSignal(signal({id:'bad-stop',stop:97})), false);
  assert.equal(engine.enqueueSignal(signal({id:'bad-target',target:104})), false);
  assert.equal(engine.enqueueSignal(signal({id:'s-1'})), false);
});

test('successful order submission is not counted as a win', async () => {
  const {engine, saved, outcomes} = setup();
  assert.equal(engine.enqueueSignal(signal()), true);
  const result = await engine.executeNext('scalp', {userId:'u-1',accountId:'a-1'});
  assert.equal(result.status, 'submitted');
  assert.equal(saved.length, 1);
  assert.equal(outcomes.length, 0);
});

test('unverified settlement cannot change persistent performance', async () => {
  const {engine, outcomes} = setup();
  const result = await engine.settleTrade({userId:'u-1',tradeId:'t-1',strategy:'scalp',settlementReference:'ref'});
  assert.equal(result.status, 'unverified');
  assert.equal(outcomes.length, 0);
});

test('verified settlement is persisted through the idempotent outcome store', async () => {
  const outcomes = [];
  const outcomeStore = {
    async recordVerifiedOutcome(input) { outcomes.push(input); return {inserted:true,outcome:input}; },
    async getPerformance() { return []; }
  };
  const engine = new JarvisExecutionEngine({
    outcomeStore,
    submitPaperOrder: async () => ({}),
    persistExecution: async () => {},
    verifySettlement: async () => ({
      verified:true,outcome:'win',settlementId:'settle-1',settlementSource:'exchange',
      verifiedAt:'2026-12-13T00:00:00.000Z',settledAt:'2026-12-13T00:00:00.000Z',realizedPnl:1.2
    })
  });
  const result = await engine.settleTrade({userId:'u-1',tradeId:'t-1',strategy:'scalp',settlementReference:'ref'});
  assert.equal(result.status, 'recorded');
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].outcome, 'win');
});
