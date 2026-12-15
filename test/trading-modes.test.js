"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveTradingMode, assertLiveOrderAllowed } = require("../services/tradingModes");

test("paper and shadow modes never submit exchange orders", () => {
  for (const mode of ["paper", "shadow"]) {
    const result = resolveTradingMode(mode, {});
    assert.equal(result.effectiveMode, mode);
    assert.equal(result.canSubmitOrders, false);
  }
});

test("owner may request live mode without an arbitrary paper-call-count gate, but safety checks remain mandatory", () => {
  const blocked = resolveTradingMode("live", { ownerAuthenticated: true, ownerApprovedLive: true });
  assert.equal(blocked.effectiveMode, "shadow");
  assert.equal(blocked.canSubmitOrders, false);
  assert.ok(blocked.blockedReasons.length > 0);

  const eligible = resolveTradingMode("live", {
    ownerAuthenticated: true,
    ownerApprovedLive: true,
    exchangeAccountVerified: true,
    tradingPermissionVerified: true,
    riskLimitsConfigured: true,
    killSwitchActive: false,
    exchangeHealthy: true
  });
  assert.equal(eligible.effectiveMode, "live");
  assert.equal(eligible.canSubmitOrders, true);
});

test("live order guard rejects shadow mode and orders over the configured cap", () => {
  assert.throws(() => assertLiveOrderAllowed(resolveTradingMode("shadow"), { notionalUsd: 5, maxOrderUsd: 10 }), { code: "LIVE_MODE_BLOCKED" });
  const live = resolveTradingMode("live", {
    ownerAuthenticated: true, ownerApprovedLive: true, exchangeAccountVerified: true,
    tradingPermissionVerified: true, riskLimitsConfigured: true, killSwitchActive: false, exchangeHealthy: true
  });
  assert.throws(() => assertLiveOrderAllowed(live, { notionalUsd: 11, maxOrderUsd: 10 }), { code: "ORDER_LIMIT_EXCEEDED" });
  assert.equal(assertLiveOrderAllowed(live, { notionalUsd: 5, maxOrderUsd: 10 }), true);
});
