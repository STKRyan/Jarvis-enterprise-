'use strict';

const DEFAULT_PARTIAL_TAKE_FRACTION = 0.5;

function evaluateDrawdown({ equity, peakEquity, maxDrawdownPercent }) {
  const current = Number(equity), peak = Number(peakEquity), limit = Number(maxDrawdownPercent);
  if (![current, peak, limit].every(Number.isFinite) || peak <= 0 || limit <= 0) {
    return { state: 'CONFIGURATION_REQUIRED', haltNewTrading: true, drawdownPercent: null, reason: 'valid_equity_peak_and_positive_drawdown_limit_required' };
  }
  const drawdownPercent = Math.max(0, (peak - current) / peak * 100);
  const breached = drawdownPercent >= limit;
  return {
    state: breached ? 'DRAWDOWN_LIMIT_BREACHED' : 'NORMAL',
    haltNewTrading: breached,
    drawdownPercent,
    limitPercent: limit,
    reason: breached ? 'configured_drawdown_limit_reached' : null
  };
}

function evaluateOneRProfitTake({ positionId, entryPrice, stopLoss, currentPrice, direction, remainingQuantity, alreadyTaken = false, fraction = DEFAULT_PARTIAL_TAKE_FRACTION }) {
  const entry = Number(entryPrice), stop = Number(stopLoss), current = Number(currentPrice);
  const qty = Number(remainingQuantity), f = Number(fraction);
  if (typeof positionId !== 'string' || !positionId || ![entry,stop,current,qty,f].every(Number.isFinite) || qty <= 0 || f <= 0 || f > 1 || entry === stop) {
    return { action: 'NO_ACTION', reason: 'invalid_or_missing_position_risk_inputs' };
  }
  if (alreadyTaken) return { action: 'NO_ACTION', reason: 'one_r_partial_profit_already_recorded' };
  const short = direction === 'short' || direction === 'down';
  const oneRTarget = short ? entry - (stop - entry) : entry + (entry - stop);
  const reached = short ? current <= oneRTarget : current >= oneRTarget;
  if (!reached) return { action: 'WAIT', oneRTarget, reason: 'one_r_target_not_reached' };
  return {
    action: 'PARTIAL_PROFIT_TAKE_SIGNAL',
    oneRTarget,
    quantityToReduce: qty * f,
    fraction: f,
    idempotencyKey: positionId ? String(positionId) + ':take-profit:1R:half' : null,
    requiresExecutionValidation: true,
    reason: 'one_r_target_reached_reduce_half_remaining_position'
  };
}

module.exports = { evaluateDrawdown, evaluateOneRProfitTake, DEFAULT_PARTIAL_TAKE_FRACTION };
