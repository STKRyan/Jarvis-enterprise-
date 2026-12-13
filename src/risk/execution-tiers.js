'use strict';

// ATR-based risk tiers for PAPER execution. These are configurable defaults,
// not a promise of safety or profitability. A live order adapter must enforce
// its own account-level risk gate before submitting anything.
const STRATEGY_RISK = Object.freeze({
  snipe: Object.freeze({ stopAtr: 0.8, targetR: 1.5, label: 'HIGH' }),
  scalp: Object.freeze({ stopAtr: 1.0, targetR: 1.75, label: 'MODERATE' }),
  flip: Object.freeze({ stopAtr: 1.25, targetR: 2.0, label: 'MODERATE' }),
  hold: Object.freeze({ stopAtr: 1.5, targetR: 2.5, label: 'LOWER' })
});

function mapExecutionTier({ strategy, side, entryPrice, atr, overrides = {} }) {
  const key = String(strategy || '').toLowerCase();
  const base = STRATEGY_RISK[key];
  if (!base) throw new TypeError('Unsupported strategy tier');
  const direction = String(side || '').toLowerCase();
  if (!['long', 'short'].includes(direction)) throw new TypeError('side must be long or short');
  const entry = Number(entryPrice), volatility = Number(atr);
  if (!Number.isFinite(entry) || entry <= 0) throw new TypeError('entryPrice must be positive');
  if (!Number.isFinite(volatility) || volatility <= 0) throw new TypeError('atr must be positive');
  const stopAtr = overrides.stopAtr == null ? base.stopAtr : Number(overrides.stopAtr);
  const targetR = overrides.targetR == null ? base.targetR : Number(overrides.targetR);
  if (!Number.isFinite(stopAtr) || stopAtr <= 0 || !Number.isFinite(targetR) || targetR <= 0) {
    throw new TypeError('risk overrides must be positive finite numbers');
  }
  const riskDistance = volatility * stopAtr;
  const sign = direction === 'long' ? 1 : -1;
  return Object.freeze({
    strategy: key, riskTier: base.label, side: direction,
    entryPrice: entry,
    stopLoss: entry - sign * riskDistance,
    takeProfit: entry + sign * riskDistance * targetR,
    stopAtr, targetR, riskDistance,
    mode: 'paper'
  });
}

module.exports = { STRATEGY_RISK, mapExecutionTier };
