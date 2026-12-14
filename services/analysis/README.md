# Jarvis market analysis engine

This module is intentionally independent from Discord voice, Express, and Chart.js.
It computes indicators and market structure from caller-supplied OHLCV candles.
It does not fetch market data, infer whale activity, or execute trades.

## Install

\`npm install\`

## Example

\`\`\`js
const { analyzeMarket, applyAnalysisToChart } = require("./services/analysis");

const analysis = analyzeMarket(candles, {
  symbol: "BTC",
  timeframe: "5m",
  liquidations: liquidationEvents // supplied by a trusted upstream feed
});

// Optional browser/worker renderer integration:
applyAnalysisToChart(chart, candles, analysis);
\`\`\`

For 5m and 15m, call \`analyzeMarket\` separately with each timeframe's own candle
series. Do not combine candle intervals or reuse one timeframe's indicator state.

## Output and limitations

- RSI, Connors RSI, SMA, EMA and volume SMA are calculated with technicalindicators.
- Connors RSI is the mean of 3-period price RSI, 2-period streak RSI, and a 100-period
  percent rank of one-period returns. Early values are null until all inputs exist.
- Support/resistance uses confirmed local pivots and nearby-price clustering.
- Double tops/bottoms are marked forming or confirmed based on neckline close.
- Session labels use UTC hour buckets (Asia, London, New York, late New York); these
  are broad labels, not exchange-specific session calendars.
- Liquidation events are only normalized from supplied upstream events. No liquidation
  feed is fabricated or inferred from candles.
- Missing indicator history remains null. Treat these values as evidence inputs, not
  standalone trading instructions or guaranteed predictions.

For a Chart.js candlestick chart, install and register a compatible financial chart
controller and a time scale adapter in the application that owns the canvas. This
package only returns datasets; it does not alter the existing dashboard renderer.
