'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapExecutionTier } = require('../src/risk/execution-tiers');

test('each tier receives an isolated stop and target profile', () => {
  const tiers = ['snipe','scalp','flip','hold'].map(strategy =>
    mapExecutionTier({ strategy, side:'long', entryPrice:100, atr:2 }));
  assert.ok(tiers[0].riskDistance < tiers[1].riskDistance);
  assert.ok(tiers[1].riskDistance < tiers[2].riskDistance);
  assert.ok(tiers[2].riskDistance < tiers[3].riskDistance);
  assert.equal(tiers[0].stopLoss, 98.4);
  assert.equal(tiers[3].stopLoss, 97);
  assert.equal(tiers[3].takeProfit, 107.5);
});

test('short-side levels mirror long-side levels', () => {
  const result = mapExecutionTier({ strategy:'scalp', side:'short', entryPrice:100, atr:2 });
  assert.equal(result.stopLoss, 102);
  assert.equal(result.takeProfit, 96.5);
});

test('rejects missing or invalid market inputs and unknown strategies', () => {
  assert.throws(() => mapExecutionTier({strategy:'unknown',side:'long',entryPrice:100,atr:2}));
  assert.throws(() => mapExecutionTier({strategy:'snipe',side:'long',entryPrice:100,atr:0}));
});
