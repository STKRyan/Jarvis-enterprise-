'use strict';

const { evaluateDrawdown } = require('./drawdown-protocol');

class TradingHaltedError extends Error {
  constructor(reason, state) {
    super('New trading halted: ' + reason);
    this.name = 'TradingHaltedError';
    this.code = 'JARVIS_TRADING_HALTED';
    this.riskState = state;
  }
}

async function assertNewTradeAllowed({ equity, peakEquity, maxDrawdownPercent, safetyState, persistHalt }) {
  const drawdown = evaluateDrawdown({ equity, peakEquity, maxDrawdownPercent });
  if (drawdown.haltNewTrading) {
    if (typeof persistHalt === 'function') {
      await persistHalt({
        safetyMode: drawdown.state === 'CONFIGURATION_REQUIRED' ? 'risk_config_missing' : 'drawdown_halt',
        autonomousExecution: false,
        drawdownPercent: drawdown.drawdownPercent,
        limitPercent: drawdown.limitPercent,
        reason: drawdown.reason
      });
    }
    throw new TradingHaltedError(drawdown.reason || 'drawdown_configuration_required', drawdown);
  }
  if (!safetyState || safetyState.mode !== 'normal' || safetyState.manualTradingAllowed === false) {
    throw new TradingHaltedError('safety_state_restricts_new_trades', safetyState || null);
  }
  return { allowed: true, drawdown };
}

module.exports = { assertNewTradeAllowed, TradingHaltedError };
