'use strict';

const PULLBACK_SCRIPTS = {
  sharpPullback: {
    opening: 'I see the pullback. Let’s slow down and separate price movement from a change in the trade thesis.',
    evidence: 'I am checking the verified entry, current quote timestamp, stop level, liquidity, and the conditions that would invalidate this setup.',
    uncertainty: 'The market data is stale or incomplete, so I cannot responsibly tell you to hold or exit based on an unverified price.',
    protection: 'Your predefined risk limits come first. I will identify whether a stop or strategy invalidation condition has actually triggered; I will not claim an order was placed unless execution confirms it.',
    close: 'We do not need to react to every candle. We need to respond to verified evidence and follow the plan you set.'
  },
  drawdownBreach: {
    opening: 'The configured drawdown limit has been reached. New trading is paused while we protect the account.',
    action: 'I will keep monitoring existing exposure and report verified risk changes. I will not automatically resume trading.',
    recovery: 'Trading can resume only after the required recovery checks and an explicit authorized review.'
  }
};

function selectPullbackScript({ dataFresh = false, drawdownBreached = false } = {}) {
  if (drawdownBreached) return { ...PULLBACK_SCRIPTS.drawdownBreach };
  const script = PULLBACK_SCRIPTS.sharpPullback;
  return dataFresh ? { opening:script.opening, evidence:script.evidence, protection:script.protection, close:script.close }
    : { opening:script.opening, uncertainty:script.uncertainty, protection:script.protection, close:script.close };
}

module.exports = { PULLBACK_SCRIPTS, selectPullbackScript };
