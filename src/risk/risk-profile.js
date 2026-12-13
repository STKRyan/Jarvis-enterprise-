'use strict';

const PROFILES = Object.freeze({
  low: Object.freeze({ maxRiskPercent: 0.25, maxOpenPositions: 1 }),
  moderate: Object.freeze({ maxRiskPercent: 0.5, maxOpenPositions: 2 }),
  high: Object.freeze({ maxRiskPercent: 0.75, maxOpenPositions: 3 })
});
const HARD_MAX_RISK_PERCENT = 2;
const HARD_MAX_DRAWDOWN_PERCENT = 20;

function resolveRiskProfile({ authenticatedUserId, accountId, accountSettings } = {}) {
  if (!authenticatedUserId || !accountId) throw new TypeError('authenticated user and account are required');
  if (!accountSettings || accountSettings.userId !== authenticatedUserId || accountSettings.accountId !== accountId) {
    throw new Error('account risk settings do not belong to the authenticated principal');
  }
  const level = String(accountSettings.level || '').toLowerCase();
  const defaults = PROFILES[level];
  if (!defaults) throw new TypeError('risk level must be low, moderate, or high');
  const accountRiskCap = Number(accountSettings.maxRiskPercent);
  const maxDailyDrawdownPercent = Number(accountSettings.maxDailyDrawdownPercent);
  const configuredPositions = Number(accountSettings.maxOpenPositions);
  if (!Number.isFinite(accountRiskCap) || accountRiskCap <= 0 || accountRiskCap > HARD_MAX_RISK_PERCENT) {
    throw new TypeError('account maxRiskPercent must be positive and no greater than 2%');
  }
  if (!Number.isFinite(maxDailyDrawdownPercent) || maxDailyDrawdownPercent <= 0 ||
      maxDailyDrawdownPercent > HARD_MAX_DRAWDOWN_PERCENT) {
    throw new TypeError('maxDailyDrawdownPercent must be configured between 0 and 20%');
  }
  if (!Number.isInteger(configuredPositions) || configuredPositions < 1 || configuredPositions > 10) {
    throw new TypeError('maxOpenPositions must be an integer from 1 to 10');
  }
  return Object.freeze({
    userId: authenticatedUserId,
    accountId,
    level,
    maxRiskPercent: Math.min(defaults.maxRiskPercent, accountRiskCap),
    maxDailyDrawdownPercent,
    maxOpenPositions: Math.min(defaults.maxOpenPositions, configuredPositions),
    mode: 'paper'
  });
}

module.exports = { PROFILES, resolveRiskProfile };
