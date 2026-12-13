'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { selectPullbackScript } = require('../src/context/pullback-scripts');

test('pullback language emphasizes evidence and avoids false execution claims', () => {
  const script = selectPullbackScript({ dataFresh:true });
  assert.match(script.opening,/separate price movement from a change in the trade thesis/);
  assert.match(script.protection,/execution confirms it/);
});

test('stale data script explicitly communicates uncertainty', () => {
  const script = selectPullbackScript({ dataFresh:false });
  assert.ok(script.uncertainty);
});

test('drawdown breach script explains pause and manual recovery', () => {
  const script = selectPullbackScript({ drawdownBreached:true });
  assert.match(script.opening,/New trading is paused/);
  assert.match(script.recovery,/explicit authorized review/);
});
