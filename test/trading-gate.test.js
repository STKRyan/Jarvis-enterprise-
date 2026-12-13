'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertNewTradeAllowed, TradingHaltedError } = require('../src/risk/trading-gate');

test('drawdown gate persists halt and rejects new trades', async () => {
  let persisted;
  await assert.rejects(() => assertNewTradeAllowed({
    equity:900,peakEquity:1000,maxDrawdownPercent:5,safetyState:{mode:'normal'},
    persistHalt:async state => { persisted=state; }
  }), error => error instanceof TradingHaltedError && error.code === 'JARVIS_TRADING_HALTED');
  assert.equal(persisted.safetyMode,'drawdown_halt');
  assert.equal(persisted.autonomousExecution,false);
});

test('risk configuration missing fails closed', async () => {
  await assert.rejects(() => assertNewTradeAllowed({
    equity:1000,peakEquity:1000,safetyState:{mode:'normal'}
  }), TradingHaltedError);
});

test('existing safety pause blocks new trades without auto-resume', async () => {
  await assert.rejects(() => assertNewTradeAllowed({
    equity:1000,peakEquity:1000,maxDrawdownPercent:10,
    safetyState:{mode:'paused',manualTradingAllowed:false}
  }), TradingHaltedError);
});
