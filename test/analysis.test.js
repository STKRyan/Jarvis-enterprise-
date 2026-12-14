"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifySession, analyzeMarket } = require("../services/analysis");

test("classifies broad UTC trading sessions", () => {
  assert.equal(classifySession("2026-12-14T02:00:00Z"), "asia");
  assert.equal(classifySession("2026-12-14T09:00:00Z"), "london");
  assert.equal(classifySession("2026-12-14T15:00:00Z"), "new-york");
});

test("returns aligned indicator arrays and explicit feed availability", () => {
  const candles = Array.from({ length: 140 }, (_, i) => {
    const close = 100 + i * 0.15 + Math.sin(i / 4);
    return {
      time: new Date(Date.UTC(2026, 11, 1, 0, i * 5)).toISOString(),
      open: close - 0.1,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 100 + (i % 7) * 10
    };
  });
  const result = analyzeMarket(candles, { symbol: "BTC", timeframe: "5m" });
  assert.equal(result.indicators.rsi.length, candles.length);
  assert.equal(result.indicators.connorsRsi.length, candles.length);
  assert.equal(result.indicators.sma.length, candles.length);
  assert.equal(result.dataQuality.liquidationFeedProvided, false);
  assert.equal(result.symbol, "BTC");
});
