"use strict";

function findPivots(candles, left = 3, right = 3) {
  const highs = [];
  const lows = [];
  for (let i = left; i < candles.length - right; i += 1) {
    const high = Number(candles[i].high);
    const low = Number(candles[i].low);
    const highIsPivot = candles.slice(i - left, i + right + 1)
      .every((candle, offset) => offset === left || Number(candle.high) <= high);
    const lowIsPivot = candles.slice(i - left, i + right + 1)
      .every((candle, offset) => offset === left || Number(candle.low) >= low);
    if (highIsPivot) highs.push({ index: i, price: high, time: candles[i].time ?? candles[i].timestamp ?? null });
    if (lowIsPivot) lows.push({ index: i, price: low, time: candles[i].time ?? candles[i].timestamp ?? null });
  }
  return { highs, lows };
}

function clusterLevels(points, tolerancePct = 0.0025) {
  const clusters = [];
  for (const point of points) {
    let cluster = clusters.find(item => Math.abs(item.price - point.price) / Math.max(Math.abs(item.price), 1e-12) <= tolerancePct);
    if (!cluster) {
      cluster = { price: point.price, touches: 0, points: [] };
      clusters.push(cluster);
    }
    cluster.points.push(point);
    cluster.touches += 1;
    cluster.price = cluster.points.reduce((sum, item) => sum + item.price, 0) / cluster.touches;
  }
  return clusters.sort((a, b) => b.touches - a.touches);
}

function supportResistance(candles, options = {}) {
  const pivots = findPivots(candles, options.leftBars || 3, options.rightBars || 3);
  const lastClose = Number(candles.at(-1)?.close);
  const tolerancePct = options.tolerancePct ?? 0.0025;
  const supports = clusterLevels(pivots.lows, tolerancePct)
    .filter(level => level.price <= lastClose).slice(0, options.maxLevels || 5);
  const resistances = clusterLevels(pivots.highs, tolerancePct)
    .filter(level => level.price >= lastClose).slice(0, options.maxLevels || 5);
  return { supports, resistances, pivots };
}

function detectDoublePatterns(candles, options = {}) {
  const pivots = findPivots(candles, options.leftBars || 3, options.rightBars || 3);
  const tolerancePct = options.tolerancePct ?? 0.006;
  const minSeparation = options.minSeparation || 5;
  const patterns = [];
  const inspect = (points, type) => {
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const first = points[i];
        const second = points[j];
        if (second.index - first.index < minSeparation) continue;
        const difference = Math.abs(first.price - second.price) / Math.max(Math.abs(first.price), 1e-12);
        if (difference > tolerancePct) continue;
        const between = candles.slice(first.index + 1, second.index);
        if (!between.length) continue;
        const neckline = type === "double-top"
          ? Math.min(...between.map(candle => Number(candle.low)))
          : Math.max(...between.map(candle => Number(candle.high)));
        const latestClose = Number(candles.at(-1).close);
        patterns.push({
          type,
          status: type === "double-top"
            ? (latestClose < neckline ? "confirmed" : "forming")
            : (latestClose > neckline ? "confirmed" : "forming"),
          firstIndex: first.index,
          secondIndex: second.index,
          level: (first.price + second.price) / 2,
          neckline
        });
        break;
      }
    }
  };
  inspect(pivots.highs, "double-top");
  inspect(pivots.lows, "double-bottom");
  return patterns;
}

module.exports = { findPivots, clusterLevels, supportResistance, detectDoublePatterns };