"use strict";

// This adapter deliberately has no Chart.js dependency. The caller owns the
// Chart instance and can update datasets with chart.data.datasets = ...; chart.update("none").
function toChartDatasets(candles, analysis, options = {}) {
  const indicators = analysis?.indicators || {};
  const mapSeries = (label, values, color, extra = {}) => ({
    label,
    data: candles.map((candle, index) => ({
      x: candle.time ?? candle.timestamp ?? candle.date,
      y: values?.[index] ?? null
    })),
    borderColor: color,
    borderWidth: 2,
    pointRadius: 0,
    spanGaps: false,
    ...extra
  });

  const candleSeries = candles.map(candle => ({
    x: candle.time ?? candle.timestamp ?? candle.date,
    o: Number(candle.open),
    h: Number(candle.high),
    l: Number(candle.low),
    c: Number(candle.close)
  }));

  return [
    {
      label: "OHLC",
      type: "candlestick",
      data: candleSeries,
      color: { up: "#22c55e", down: "#ef4444", unchanged: "#94a3b8" }
    },
    mapSeries("SMA", indicators.sma, options.smaColor || "#f59e0b"),
    mapSeries("EMA", indicators.ema, options.emaColor || "#38bdf8"),
    mapSeries("RSI", indicators.rsi, options.rsiColor || "#a78bfa", { yAxisID: "rsi" }),
    mapSeries("Connors RSI", indicators.connorsRsi, options.connorsColor || "#f472b6", { yAxisID: "rsi" })
  ];
}

function applyAnalysisToChart(chart, candles, analysis, options) {
  if (!chart || !chart.data) throw new TypeError("A valid Chart.js chart instance is required");
  chart.data.datasets = toChartDatasets(candles, analysis, options);
  chart.update("none");
  return chart;
}

module.exports = { toChartDatasets, applyAnalysisToChart };