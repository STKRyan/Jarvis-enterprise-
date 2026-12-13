'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateDrawdown, evaluateOneRProfitTake } = require('../src/risk/drawdown-protocol');

test('drawdown breach halts new trading', () => {
  const result = evaluateDrawdown({ equity: 940, peakEquity: 1000, maxDrawdownPercent: 5 });
  assert.equal(result.state, 'DRAWDOWN_LIMIT_BREACHED');
  assert.equal(result.haltNewTrading, true);
});

test('missing drawdown configuration fails closed', () => {
  const result = evaluateDrawdown({ equity: 1000, peakEquity: 1000 });
  assert.equal(result.state, 'CONFIGURATION_REQUIRED');
  assert.equal(result.haltNewTrading, true);
});

test('one R target signals a 50 percent partial profit take for a long', () => {
  const result = evaluateOneRProfitTake({
    positionId:'position-long-1',entryPrice:100,stopLoss:95,currentPrice:105,direction:'long',remainingQuantity:10
  });
  assert.equal(result.action, 'PARTIAL_PROFIT_TAKE_SIGNAL');
  assert.equal(result.quantityToReduce, 5);
  assert.equal(result.requiresExecutionValidation, true);
});

test('one R target is direction-aware for short positions', () => {
  const result = evaluateOneRProfitTake({
    positionId:'position-short-1',entryPrice:100,stopLoss:105,currentPrice:95,direction:'short',remainingQuantity:4
  });
  assert.equal(result.action, 'PARTIAL_PROFIT_TAKE_SIGNAL');
  assert.equal(result.quantityToReduce, 2);
});

test('one R partial profit signal is not repeated after recorded take', () => {
  const result = evaluateOneRProfitTake({
    positionId:'position-long-1',entryPrice:100,stopLoss:95,currentPrice:106,direction:'long',remainingQuantity:5,alreadyTaken:true
  });
  assert.equal(result.action, 'NO_ACTION');
});

test('one R signal requires a stable position ID for idempotency', () => {
  const result = evaluateOneRProfitTake({
    entryPrice:100,stopLoss:95,currentPrice:105,direction:'long',remainingQuantity:10
  });
  assert.equal(result.action, 'NO_ACTION');
});
