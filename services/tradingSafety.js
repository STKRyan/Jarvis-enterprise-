"use strict";

const MINIMUM_SETTLED_BALANCE = Object.freeze({ standard: 1500, premium: 6000 });
const PAPER_CALLS_REQUIRED = 100;

/**
 * Fail-closed eligibility check. This module does not place orders or move money.
 * Callers must supply facts read from authoritative persistent records.
 */
function evaluateLiveEligibility(account = {}) {
  const reasons = [];
  const tier = account.fundingTier;
  const minimum = MINIMUM_SETTLED_BALANCE[tier];
  if (!minimum) reasons.push("A valid funding tier is required.");
  if (!Number.isFinite(account.settledBalance) || account.settledBalance < (minimum || Infinity)) {
    reasons.push("The required settled balance has not cleared.");
  }
  const paperThresholdBypassed = account.paperThresholdBypassed === true;
  if (!paperThresholdBypassed &&
      (!Number.isInteger(account.completedPaperCalls) || account.completedPaperCalls < PAPER_CALLS_REQUIRED)) {
    reasons.push("At least 100 completed paper calls are required.");
  }
  if (account.globalLiveTradingAvailable === false) {
    reasons.push("Global live-trading availability is disabled by the owner.");
  }
  if (account.ownerAuthorized !== true) reasons.push("Explicit owner authorization is required.");
  if (account.liveModeEnabled !== true) reasons.push("Live mode has not been explicitly enabled.");
  if (account.killSwitchActive === true) reasons.push("The emergency trading kill switch is active.");
  if (account.identityVerified !== true) reasons.push("Account identity verification is incomplete.");
  if (account.pinVerified !== true) reasons.push("The account PIN has not been verified.");
  if (account.depositProviderVerified !== true) reasons.push("Funding has not been verified by the payment provider.");
  return Object.freeze({
    eligible: reasons.length === 0,
    mode: reasons.length === 0 ? "live-eligible-awaiting-separate-execution-approval" : "paper",
    minimumSettledBalance: minimum || null,
    paperCallsRequired: PAPER_CALLS_REQUIRED,
    reasons: Object.freeze(reasons)
  });
}

/**
 * Estimate a paper fill from a contemporaneous quote. This is a model only:
 * it never submits an order and must not be represented as an exchange fill.
 */
function modelPaperFill({ side, quantity, bid, ask, feeRate = 0, slippageBps = 0 }) {
  if (!["buy", "sell"].includes(side)) throw new TypeError("side must be buy or sell");
  for (const [key, value] of Object.entries({ quantity, bid, ask, feeRate, slippageBps })) {
    if (!Number.isFinite(value) || value < 0) throw new TypeError(key + " must be a non-negative finite number");
  }
  if (quantity <= 0 || bid <= 0 || ask <= 0 || ask < bid) throw new RangeError("A positive, non-crossed quote and quantity are required");
  const mid = (bid + ask) / 2;
  const slip = slippageBps / 10_000;
  const referencePrice = side === "buy" ? ask : bid;
  const fillPrice = side === "buy" ? referencePrice * (1 + slip) : referencePrice * (1 - slip);
  const notional = fillPrice * quantity;
  return Object.freeze({
    modelOnly: true,
    side,
    quantity,
    bid,
    ask,
    referencePrice,
    fillPrice,
    estimatedFee: notional * feeRate,
    estimatedNotional: notional
  });
}

module.exports = { MINIMUM_SETTLED_BALANCE, PAPER_CALLS_REQUIRED, evaluateLiveEligibility, modelPaperFill };
