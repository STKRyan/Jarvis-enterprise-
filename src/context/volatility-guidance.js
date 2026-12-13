'use strict';

// Deterministic advisory flags only. This module never sends or modifies orders.
function assessPositionVolatility({ position, market, limits = {} }) {
  const reasons = [];
  if (!position || !market) return { assessment: 'no_reliable_conclusion', reasons: ['missing_position_or_market_data'] };
  const age = Number(market.ageMs);
  if (!Number.isFinite(age) || age > (limits.maxMarketDataAgeMs ?? 3000)) reasons.push('stale_market_data');
  if (market.liquidityDeteriorating === true) reasons.push('liquidity_deterioration');
  if (market.supportResistanceBreak === true) reasons.push('support_resistance_break');
  if (market.volumeSpikeAgainstPosition === true) reasons.push('adverse_volume_spike');
  if (market.oracleHealthy === false) reasons.push('oracle_unhealthy');
  if (market.executionHealthy === false) reasons.push('execution_unhealthy');
  if (market.volatilityRegime === 'extreme') reasons.push('extreme_volatility');
  if (reasons.includes('stale_market_data') || reasons.includes('oracle_unhealthy') || reasons.includes('execution_unhealthy')) {
    return { assessment: 'no_reliable_conclusion', reasons, executionStatus: 'restricted_or_unavailable' };
  }
  if (reasons.length) return { assessment: 'protect_position_and_reassess', reasons, executionStatus: 'analysis_only' };
  return { assessment: 'monitor', reasons: [], executionStatus: 'analysis_only' };
}

module.exports = { assessPositionVolatility };
