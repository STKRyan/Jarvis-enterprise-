"use strict";

// Trading mode policy only. This module never submits orders or moves funds.
// Persist the returned state in the authenticated owner's settings store.
const MODES = Object.freeze(["paper", "shadow", "live"]);

function normalizeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  if (!MODES.includes(mode)) {
    const error = new TypeError("mode must be paper, shadow, or live");
    error.code = "INVALID_TRADING_MODE";
    throw error;
  }
  return mode;
}

/**
 * Resolve the mode an owner requested against independently verified facts.
 * Shadow mode is always non-executing. Live mode is fail-closed and requires
 * explicit owner approval, verified account authorization, a healthy exchange
 * connection, configured limits, and an inactive kill switch.
 */
function resolveTradingMode(requestedMode, facts = {}) {
  const requested = normalizeMode(requestedMode);
  if (requested === "paper") {
    return Object.freeze({ requestedMode: requested, effectiveMode: "paper", canSubmitOrders: false, blockedReasons: [] });
  }
  if (requested === "shadow") {
    return Object.freeze({ requestedMode: requested, effectiveMode: "shadow", canSubmitOrders: false, blockedReasons: [] });
  }

  const blockedReasons = [];
  if (facts.ownerAuthenticated !== true) blockedReasons.push("Owner authentication is required.");
  if (facts.ownerApprovedLive !== true) blockedReasons.push("Explicit owner live-trading approval is required.");
  if (facts.exchangeAccountVerified !== true) blockedReasons.push("The exchange account connection is not verified.");
  if (facts.tradingPermissionVerified !== true) blockedReasons.push("Trading permission has not been verified.");
  if (facts.riskLimitsConfigured !== true) blockedReasons.push("Live order and loss limits must be configured.");
  if (facts.killSwitchActive !== false) blockedReasons.push("The emergency stop must be confirmed inactive.");
  if (facts.exchangeHealthy !== true) blockedReasons.push("The exchange connection is not healthy.");

  return Object.freeze({
    requestedMode: requested,
    effectiveMode: blockedReasons.length ? "shadow" : "live",
    canSubmitOrders: blockedReasons.length === 0,
    blockedReasons: Object.freeze(blockedReasons)
  });
}

function assertLiveOrderAllowed(modeDecision, order = {}) {
  if (!modeDecision || modeDecision.effectiveMode !== "live" || modeDecision.canSubmitOrders !== true) {
    const error = new Error("Live order blocked: live mode is not eligible.");
    error.code = "LIVE_MODE_BLOCKED";
    throw error;
  }
  if (!Number.isFinite(order.notionalUsd) || order.notionalUsd <= 0 ||
      !Number.isFinite(order.maxOrderUsd) || order.maxOrderUsd <= 0 ||
      order.notionalUsd > order.maxOrderUsd) {
    const error = new Error("Live order blocked: order notional is invalid or exceeds the configured limit.");
    error.code = "ORDER_LIMIT_EXCEEDED";
    throw error;
  }
  return true;
}

module.exports = { MODES, normalizeMode, resolveTradingMode, assertLiveOrderAllowed };
