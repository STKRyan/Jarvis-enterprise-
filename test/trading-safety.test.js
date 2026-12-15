"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateLiveEligibility, modelPaperFill } = require("../services/tradingSafety");

const eligible = {
  fundingTier: "standard",
  settledBalance: 1500,
  completedPaperCalls: 100,
  ownerAuthorized: true,
  liveModeEnabled: true,
  killSwitchActive: false,
  identityVerified: true,
  pinVerified: true,
  depositProviderVerified: true
};

test("live eligibility is fail-closed when any prerequisite is missing", () => {
  assert.equal(evaluateLiveEligibility({ ...eligible, pinVerified: false }).eligible, false);
  assert.equal(evaluateLiveEligibility({ ...eligible, completedPaperCalls: 99 }).eligible, false);
  assert.equal(evaluateLiveEligibility({ ...eligible, settledBalance: 1499.99 }).eligible, false);
  assert.equal(evaluateLiveEligibility({ ...eligible, killSwitchActive: true }).eligible, false);
});

test("standard and premium funding thresholds are independently enforced", () => {
  assert.equal(evaluateLiveEligibility(eligible).eligible, true);
  assert.equal(evaluateLiveEligibility({ ...eligible, fundingTier: "premium", settledBalance: 5999 }).eligible, false);
  assert.equal(evaluateLiveEligibility({ ...eligible, fundingTier: "premium", settledBalance: 6000 }).eligible, true);
});

test("paper fill model accounts for spread, slippage, and fees without routing orders", () => {
  const fill = modelPaperFill({ side: "buy", quantity: 2, bid: 99, ask: 101, feeRate: 0.001, slippageBps: 10 });
  assert.equal(fill.modelOnly, true);
  assert.ok(fill.fillPrice > 101);
  assert.ok(fill.estimatedFee > 0);
  assert.throws(() => modelPaperFill({ side: "buy", quantity: 0, bid: 99, ask: 101 }), /positive/);
});

test("owner paper-call bypass skips only the call-count threshold", () => {
  const bypassed = evaluateLiveEligibility({ ...eligible, completedPaperCalls: 0, paperThresholdBypassed: true });
  assert.equal(bypassed.eligible, true);
  assert.equal(evaluateLiveEligibility({ ...eligible, completedPaperCalls: 0, paperThresholdBypassed: true, pinVerified: false }).eligible, false);
  assert.equal(evaluateLiveEligibility({ ...eligible, globalLiveTradingAvailable: false }).eligible, false);
});
