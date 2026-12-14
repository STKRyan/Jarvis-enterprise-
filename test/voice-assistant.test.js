"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { toAnnouncement } = require("../services/discordVoiceService");

function signal(overrides = {}) {
  return {
    id: "btc-test-5m-up",
    asset: "BTC",
    timeframe: 5,
    direction: "UP",
    status: "confirmed",
    confirmed: true,
    confidence: 60,
    entry: 0.52,
    paper_only: true,
    timestamp: new Date().toISOString(),
    ...overrides
  };
}

test("accepts a fresh paper-only signal at the inclusive 60 percent gate", () => {
  const result = toAnnouncement(signal());
  assert.ok(result);
  assert.match(result.message, /60 out of 100/);
  assert.match(result.message, /Paper only/);
});

test("rejects non-paper signals and signals below 60 percent", () => {
  assert.equal(toAnnouncement(signal({ paper_only: false })), null);
  assert.equal(toAnnouncement(signal({ confidence: 59.99 })), null);
});

test("rejects stale, missing-timestamp, and unsupported-timeframe signals", () => {
  assert.equal(toAnnouncement(signal({ timestamp: "2000-01-01T00:00:00Z" })), null);
  assert.equal(toAnnouncement(signal({ timestamp: undefined })), null);
  assert.equal(toAnnouncement(signal({ timeframe: 10 })), null);
});
