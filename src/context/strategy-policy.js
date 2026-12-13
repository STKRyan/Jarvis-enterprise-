'use strict';

// Policy evaluation is advisory. It never submits or modifies an order.
function evaluateStrategyPolicy({ requestedAction, position, strategy, engine }) {
  const reasons = [];
  if (!position) reasons.push('position_not_verified');
  if (!strategy) reasons.push('active_strategy_not_available');
  if (engine && (engine.safety_mode !== 'normal' || engine.autonomous_execution === false)) {
    reasons.push('execution_restricted_or_manual');
  }
  const rules = strategy && strategy.rules || {};
  const risk = strategy && strategy.risk_limits || {};
  if (requestedAction === 'increase' && rules.allowAddingToPosition === false) reasons.push('strategy_disallows_adding');
  if (requestedAction === 'reduce' && rules.allowPartialExit === false) reasons.push('strategy_disallows_partial_exit');
  if (position && position.stop_loss != null && risk.maxStopDistanceBps != null) {
    const entry = Number(position.averageEntryPrice);
    const stop = Number(position.stop_loss);
    const distance = entry > 0 ? Math.abs(entry - stop) / entry * 10000 : Infinity;
    if (!Number.isFinite(distance) || distance > Number(risk.maxStopDistanceBps)) reasons.push('stop_distance_exceeds_configured_limit');
  }
  return { allowedForAdvisory: reasons.length === 0, reasons, executionStatus: 'analysis_only' };
}

module.exports = { evaluateStrategyPolicy };
