'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRiskProfile } = require('../src/risk/risk-profile');

const settings = {
  userId:'user-1', accountId:'account-1', level:'moderate',
  maxRiskPercent:1, maxDailyDrawdownPercent:5, maxOpenPositions:4
};

test('resolves a bounded profile for the authenticated account', () => {
  const profile = resolveRiskProfile({authenticatedUserId:'user-1',accountId:'account-1',accountSettings:settings});
  assert.equal(profile.level,'moderate');
  assert.equal(profile.maxRiskPercent,0.5);
  assert.equal(profile.maxDailyDrawdownPercent,5);
  assert.equal(profile.maxOpenPositions,2);
  assert.equal(profile.mode,'paper');
});

test('rejects settings belonging to another user or account', () => {
  assert.throws(() => resolveRiskProfile({authenticatedUserId:'user-2',accountId:'account-1',accountSettings:settings}), /do not belong/);
});

test('fails closed when drawdown or risk limits are missing or excessive', () => {
  assert.throws(() => resolveRiskProfile({authenticatedUserId:'user-1',accountId:'account-1',accountSettings:{...settings,maxDailyDrawdownPercent:null}}));
  assert.throws(() => resolveRiskProfile({authenticatedUserId:'user-1',accountId:'account-1',accountSettings:{...settings,maxRiskPercent:3}}));
});
