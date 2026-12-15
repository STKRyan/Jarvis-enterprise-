"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { marketScanToSignal, pcmToWav, toAnnouncement } = require("../services/discordVoiceService");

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

test("builds valid WAV headers for Discord input and Gemini output PCM", () => {
  const mono24k = Buffer.alloc(480);
  const wav = pcmToWav(mono24k, 24_000, 1);
  assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(wav.subarray(8, 12).toString(), "WAVE");
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 24_000);
  assert.equal(wav.readUInt32LE(40), mono24k.length);
});

test("prioritizes BTC announcements while allowing other assets on 5m and 15m", () => {
  const btc = toAnnouncement(signal({ asset: "BTC", timeframe: 5 }));
  const gold = toAnnouncement(signal({ asset: "GOLD", timeframe: 15 }));
  assert.equal(btc.priority, 10);
  assert.equal(gold.priority, 0);
  assert.match(gold.message, /GOLD 15-minute market scan: UP/);
});

test("converts only strong 5m and 15m scan results into paper-only alerts", () => {
  const now = Date.now();
  const btc = marketScanToSignal({
    symbol: "BTC", call: "BUY", score: 75, price: 90000,
    netReturnPct: 0.4, volumeExpansion: 1.3, reason: "4/5 directional candles."
  }, "5m", now);
  assert.ok(btc);
  assert.equal(btc.paper_only, true);
  assert.equal(btc.timeframe, 5);
  assert.equal(btc.direction, "UP");
  assert.equal(marketScanToSignal({
    symbol: "ETH", call: "SELL", score: 75, price: 3000
  }, "15m", now), null);
  assert.equal(marketScanToSignal({
    symbol: "GOLD", call: "BUY", score: 90, price: 2000
  }, "1m", now), null);
});
