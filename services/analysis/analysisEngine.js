"use strict";

const { calculateIndicators } = require("./indicators");
const { supportResistance, detectDoublePatterns } = require("./marketStructure");

function classifySession(timestamp) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "unknown";
  const hour = date.getUTCHours();
  if (hour >= 0 && hour < 7) return "asia";
  if (hour >= 7 && hour < 13) return "london";
  if (hour >= 13 && hour < 21) return "new-york";
  return "late-new-york";
}

function analyzeVolume(candles, volumeSma) {
  const latest = candles.at(-1);
  const index = candles.length - 1;
  const current = Number(latest?.volume ?? 0);
  const average = Number(volumeSma[index]);
  return {
    current,
    average: Number.isFinite(average) ? average : null,
    relativeVolume: Number.isFinite(average) && average > 0 ? current / average : null,
    spike: Number.isFinite(average) && average > 0 ? current >= average * 2 : false
  };
}

function normalizeLiquidations(events = []) {
  return events
    .filter(event => event && Number.isFinite(Number(event.price)) && Number.isFinite(Number(event.amount)))
    .map(event => ({
      timestamp: event.timestamp ?? event.time ?? null,
      price: Number(event.price),
      amount: Number(event.amount),
      side: ["long", "short"].includes(String(event.side).toLowerCase()) ? String(event.side).toLowerCase() : "unknown",
      source: event.source || "external-feed"
    }));
}

function analyzeMarket(candles, options = {}) {
  if (!Array.isArray(candles) || candles.length < 2) {
    throw new TypeError("analyzeMarket requires at least two OHLCV candles");
  }
  for (const [index, candle] of candles.entries()) {
    for (const field of ["open", "high", "low", "close"]) {
      if (!Number.isFinite(Number(candle[field]))) {
        throw new TypeError("Invalid " + field + " in candle at index " + index);
      }
    }
  }

  const indicators = calculateIndicators(candles, options.indicators);
  const latest = candles.at(-1);
  const timestamp = latest.time ?? latest.timestamp ?? Date.now();
  const volume = analyzeVolume(candles, indicators.volumeSma);
  const liquidations = normalizeLiquidations(options.liquidations);
  const structure = supportResistance(candles, options.structure);
  const patterns = detectDoublePatterns(candles, options.patterns);

  return {
    symbol: options.symbol || "UNKNOWN",
    timeframe: options.timeframe || "unknown",
    timestamp,
    session: classifySession(timestamp),
    price: Number(latest.close),
    indicators,
    volume,
    structure,
    patterns,
    liquidations,
    dataQuality: {
      candleCount: candles.length,
      hasVolume: candles.some(candle => Number(candle.volume) > 0),
      liquidationFeedProvided: Array.isArray(options.liquidations) && options.liquidations.length > 0
    }
  };
}

module.exports = { analyzeMarket, classifySession, analyzeVolume, normalizeLiquidations };