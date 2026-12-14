"use strict";

const { RSI, SMA, EMA } = require("technicalindicators");

function align(output, length, offset) {
  const result = Array(length).fill(null);
  output.forEach((value, index) => {
    const target = index + offset;
    if (target < result.length) result[target] = Number.isFinite(value) ? value : null;
  });
  return result;
}

function rsi(values, period = 14) {
  const clean = values.map(Number);
  if (clean.length <= period || clean.some(value => !Number.isFinite(value))) {
    return Array(clean.length).fill(null);
  }
  return align(RSI.calculate({ period, values: clean }), clean.length, period);
}

function movingAverage(values, period, calculator) {
  const clean = values.map(Number);
  if (clean.length < period || clean.some(value => !Number.isFinite(value))) {
    return Array(clean.length).fill(null);
  }
  return align(calculator.calculate({ period, values: clean }), clean.length, period - 1);
}

function sma(values, period = 20) {
  return movingAverage(values, period, SMA);
}

function ema(values, period = 20) {
  return movingAverage(values, period, EMA);
}

function percentRank(values, period = 100) {
  return values.map((value, index) => {
    if (value === null || value === undefined || !Number.isFinite(value) || index < period) return null;
    const window = values.slice(index - period, index);
    if (window.some(item => item === null || item === undefined || !Number.isFinite(item))) return null;
    const below = window.filter(item => item < value).length;
    const equal = window.filter(item => item === value).length;
    return ((below + equal * 0.5) / period) * 100;
  });
}

function streaks(closes) {
  const result = Array(closes.length).fill(0);
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i] > closes[i - 1]) result[i] = result[i - 1] > 0 ? result[i - 1] + 1 : 1;
    else if (closes[i] < closes[i - 1]) result[i] = result[i - 1] < 0 ? result[i - 1] - 1 : -1;
  }
  return result;
}

function connorsRsi(closes, options = {}) {
  const rsiPeriod = options.rsiPeriod || 3;
  const streakPeriod = options.streakPeriod || 2;
  const rankPeriod = options.rankPeriod || 100;
  const priceRsi = rsi(closes, rsiPeriod);
  const streakRsi = rsi(streaks(closes), streakPeriod);
  const oneDayReturns = closes.map((close, index) =>
    index === 0 || !Number.isFinite(close) || !Number.isFinite(closes[index - 1]) || closes[index - 1] === 0
      ? null
      : ((close - closes[index - 1]) / closes[index - 1]) * 100
  );
  const ranks = percentRank(oneDayReturns, rankPeriod);
  return closes.map((_, index) => {
    const parts = [priceRsi[index], streakRsi[index], ranks[index]];
    return parts.every(value => typeof value === "number" && Number.isFinite(value))
      ? parts.reduce((sum, item) => sum + item, 0) / 3
      : null;
  });
}

function calculateIndicators(candles, options = {}) {
  const closes = candles.map(candle => Number(candle.close));
  const volume = candles.map(candle => Number(candle.volume ?? 0));
  const rsiPeriod = options.rsiPeriod || 14;
  const smaPeriod = options.smaPeriod || 20;
  const emaPeriod = options.emaPeriod || 20;
  return {
    rsi: rsi(closes, rsiPeriod),
    connorsRsi: connorsRsi(closes, options.connorsRsi),
    sma: sma(closes, smaPeriod),
    ema: ema(closes, emaPeriod),
    volumeSma: sma(volume, options.volumePeriod || 20)
  };
}

module.exports = { rsi, sma, ema, connorsRsi, calculateIndicators, percentRank, streaks };
