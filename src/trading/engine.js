const TIMEFRAMES = Object.freeze({ "5m": 5 * 60_000, "15m": 15 * 60_000 });
const BRAIN_NAMES = [
  "marketStructure", "orderBook", "momentum", "whaleActivity",
  "candlePattern", "liquidity", "marketIntelligence", "riskManagement"
];
const clamp = (n, min = 0, max = 1) => Math.max(min, Math.min(max, Number.isFinite(n) ? n : min));
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

function validateCandles(input) {
  if (!Array.isArray(input) || input.length < 5) throw new Error("At least five validated candles are required.");
  const candles = input.slice(-5).map((c, i) => {
    const values = ["open", "high", "low", "close", "volume"].map(k => Number(c[k]));
    if (values.some(v => !Number.isFinite(v)) || values[1] < Math.max(values[0], values[3]) ||
        values[2] > Math.min(values[0], values[3]) || values[1] < values[2] || values[4] < 0) {
      throw new Error("Invalid OHLCV candle at index " + i);
    }
    return { timestamp: Number(c.timestamp), open: values[0], high: values[1], low: values[2], close: values[3], volume: values[4] };
  });
  if (candles.some((c, i) => !Number.isFinite(c.timestamp) || (i > 0 && c.timestamp <= candles[i - 1].timestamp))) {
    throw new Error("Candle timestamps must be finite and strictly increasing.");
  }
  return candles;
}

function candleDirection(c) { return c.close > c.open ? 1 : c.close < c.open ? -1 : 0; }
function evaluateBrains(candles, context = {}) {
  const [a, b, c, d, e] = candles;
  const dirs = candles.map(candleDirection);
  const net = (e.close - a.open) / Math.max(a.open, 1e-12);
  const ranges = candles.map(x => Math.max(x.high - x.low, 1e-12));
  const bodyRatios = candles.map((x, i) => Math.abs(x.close - x.open) / ranges[i]);
  const volumeAvg = mean(candles.slice(0, 4).map(x => x.volume));
  const volumeRatio = volumeAvg > 0 ? e.volume / volumeAvg : 1;
  const trendUp = e.close > d.close && d.close > c.close;
  const trendDown = e.close < d.close && d.close < c.close;
  const volatility = mean(ranges) / Math.max(e.close, 1e-12);
  const spread = Number(context.spread);
  const dataAgeMs = Number(context.dataAgeMs);
  const bookImbalance = Number(context.bookImbalance);
  const whaleImbalance = Number(context.whaleImbalance);
  const hasBook = Number.isFinite(bookImbalance);
  const hasWhales = Number.isFinite(whaleImbalance);
  const make = (direction, confidence, evidence, risk = volatility) => ({
    direction: direction > 0 ? "UP" : direction < 0 ? "DOWN" : "NEUTRAL",
    confidence: clamp(confidence), evidence, strength: clamp(confidence * Math.min(1, Math.abs(net) / Math.max(volatility, 1e-6))),
    risk: clamp(risk * 100, 0, 100), valid: direction !== 0
  });
  const structDir = trendUp ? 1 : trendDown ? -1 : 0;
  const mom = mean(dirs);
  const candleDir = dirs.filter(x => x !== 0).reduce((s, x) => s + x, 0);
  const brains = {
    marketStructure: make(structDir, structDir ? 0.58 + Math.min(0.35, Math.abs(net) * 12) : 0.25, { higherHighs: e.high > c.high && d.high > b.high, lowerLows: e.low < c.low && d.low < b.low, trendUp, trendDown }),
    orderBook: make(hasBook ? Math.sign(bookImbalance) : 0, hasBook ? 0.5 + Math.min(0.35, Math.abs(bookImbalance) * 0.35) : 0, { available: hasBook, imbalance: hasBook ? bookImbalance : null, spread: Number.isFinite(spread) ? spread : null }, hasBook ? volatility : 1),
    momentum: make(Math.sign(mom), 0.35 + Math.min(0.5, Math.abs(mom) * 0.5), { fiveCandleDirection: dirs, netReturn: net, volumeRatio }),
    whaleActivity: make(hasWhales ? Math.sign(whaleImbalance) : 0, hasWhales ? 0.45 + Math.min(0.4, Math.abs(whaleImbalance) * 0.3) : 0, { available: hasWhales, imbalance: hasWhales ? whaleImbalance : null }),
    candlePattern: make(Math.sign(candleDir), 0.35 + mean(bodyRatios) * 0.45, { fiveCandleDirection: dirs, bodyRatios, finalCandleDirection: dirs[4] }),
    liquidity: make((e.high > d.high && e.close < d.high) ? -1 : (e.low < d.low && e.close > d.low) ? 1 : structDir, 0.4 + (e.close > d.high || e.close < d.low ? 0.25 : 0.1), { sweptHigh: e.high > d.high && e.close < d.high, sweptLow: e.low < d.low && e.close > d.low, rangeBreak: e.close > d.high || e.close < d.low }),
    marketIntelligence: make(Number.isFinite(Number(context.referenceReturn)) ? Math.sign(Number(context.referenceReturn)) : 0, Number.isFinite(Number(context.referenceReturn)) ? 0.55 : 0, { referenceAvailable: Number.isFinite(Number(context.referenceReturn)), referenceReturn: Number.isFinite(Number(context.referenceReturn)) ? Number(context.referenceReturn) : null }),
    riskManagement: make(structDir, volatility < 0.004 ? 0.65 : volatility < 0.012 ? 0.45 : 0.2, { volatility, spread: Number.isFinite(spread) ? spread : null, volatilityAcceptable: volatility < 0.02 })
  };
  return brains;
}

function vetoDecision(brains, candles, context = {}) {
  const results = Object.values(brains);
  const directional = results.filter(x => x.valid);
  const ups = directional.filter(x => x.direction === "UP").length;
  const downs = directional.filter(x => x.direction === "DOWN").length;
  const age = Number(context.dataAgeMs);
  const spread = Number(context.spread);
  const volatility = mean(candles.map(x => (x.high - x.low) / Math.max(x.close, 1e-12)));
  const reasons = [];
  if (!Number.isFinite(age) || age > 30_000) reasons.push("Missing or stale market data (over 30 seconds).");
  if (Number.isFinite(spread) && spread > 0.02) reasons.push("Spread exceeds the 2% safety limit.");
  if (volatility > 0.025) reasons.push("Five-candle volatility exceeds the safety limit.");
  if (Math.max(ups, downs) < 5) reasons.push("Fewer than five analytical brains support one direction.");
  if (ups && downs && Math.abs(ups - downs) < 3) reasons.push("Directional disagreement is too high.");
  const risk = brains.riskManagement;
  if (!risk || !risk.evidence.volatilityAcceptable) reasons.push("Risk-management brain rejects current volatility.");
  return { approved: reasons.length === 0, reasons, upVotes: ups, downVotes: downs };
}

function evaluateSignal({ timeframe, candles: rawCandles, context = {}, weights = {} }) {
  if (!TIMEFRAMES[timeframe]) throw new Error("timeframe must be 5m or 15m.");
  const candles = validateCandles(rawCandles);
  const brains = evaluateBrains(candles, context);
  const veto = vetoDecision(brains, candles, context);
  const entries = BRAIN_NAMES.map(name => ({ name, ...brains[name], weight: clamp(Number(weights[name] ?? 1), 0.1, 2) }));
  const score = entries.reduce((s, b) => s + (b.direction === "UP" ? 1 : b.direction === "DOWN" ? -1 : 0) * b.confidence * b.weight, 0);
  const totalWeight = entries.reduce((s, b) => s + b.weight, 0);
  const confidence = clamp(Math.abs(score) / Math.max(totalWeight, 1e-9));
  const direction = score > 0 ? "UP" : score < 0 ? "DOWN" : "NO_TRADE";
  const agreement = Math.max(veto.upVotes, veto.downVotes) / BRAIN_NAMES.length;
  const approved = veto.approved && direction !== "NO_TRADE" && agreement >= 0.625 && confidence >= 0.45;
  const entry = candles[4].close;
  const range = mean(candles.map(c => c.high - c.low));
  const stopDistance = Math.max(range * 1.5, entry * 0.001);
  const stop = direction === "UP" ? entry - stopDistance : entry + stopDistance;
  const target = direction === "UP" ? entry + stopDistance * 1.5 : entry - stopDistance * 1.5;
  const brainScores = entries.map(({ name, confidence: brainConfidence, direction: brainDirection, weight }) => ({
    name, confidence: brainConfidence, direction: brainDirection, weight
  }));
  const events = [];
  const whaleImbalance = Number(brains.whaleActivity.evidence.imbalance);
  if (brains.whaleActivity.evidence.available && Number.isFinite(whaleImbalance)) events.push({
    type: "WHALE_FLOW_UPDATE", priority: "HIGH", title: "Verified upstream whale-flow update",
    message: `Upstream whale-flow imbalance: ${whaleImbalance.toFixed(4)}.`,
    confidence: brains.whaleActivity.confidence,
    whaleActivity: { imbalance: whaleImbalance, direction: whaleImbalance > 0 ? "BULLISH" : whaleImbalance < 0 ? "BEARISH" : "NEUTRAL", intensity: brains.whaleActivity.confidence, source: "upstream-context", observedAt: new Date().toISOString() }
  });
  const volumeRatio = Number(brains.momentum.evidence.volumeRatio);
  if (Number.isFinite(volumeRatio) && volumeRatio >= 3) events.push({
    type: "WHALE_VOLUME_SPIKE", priority: "HIGH", title: "Unusual volume spike",
    message: `Observed volume is ${volumeRatio.toFixed(1)}× the recent four-candle average. Whale attribution is unconfirmed.`,
    confidence: Math.min(0.99, 0.5 + volumeRatio / 20)
  });
  if (brains.liquidity.evidence.sweptHigh || brains.liquidity.evidence.sweptLow) events.push({
    type: "LIQUIDITY_SWEEP", priority: "NORMAL", title: "Liquidity sweep detected",
    message: brains.liquidity.evidence.sweptHigh ? "Price wicked above the prior candle high and closed back below it." : "Price wicked below the prior candle low and closed back above it.",
    confidence: brains.liquidity.confidence
  });
  if (context.whaleCascadeDetected === true) events.push({
    type: "WHALE_CASCADE", priority: "CRITICAL", title: "Whale cascade alert",
    message: "A trusted upstream data adapter flagged a whale cascade. Verify source and liquidity before acting.",
    confidence: Number(context.whaleCascadeConfidence) || null
  });
  if (context.rugPullDetected === true || (Array.isArray(context.riskFlags) && context.riskFlags.includes("RUG_PULL"))) events.push({
    type: "RUG_PULL_WARNING", priority: "CRITICAL", title: "Critical rug-pull risk warning",
    message: "An upstream risk detector flagged a possible rug-pull condition. Trading is vetoed pending verification.",
    confidence: Number(context.rugPullConfidence) || null
  });
  if (approved) events.push({
    type: "PAPER_SIGNAL", priority: "LOW", title: `${timeframe} paper signal: ${direction}`,
    message: `Consensus approved a paper-only ${direction} setup at ${entry}.`, confidence
  });
  return {
    timeframe, status: approved ? "PAPER_SIGNAL" : "NO_TRADE",
    direction: approved ? direction : "NO_TRADE", confidence, agreement,
    entryPrice: approved ? entry : null, initialStop: approved ? stop : null,
    takeProfit: approved ? target : null, trailingStop: approved ? stop : null,
    flipRisk: clamp(1 - agreement + (1 - confidence) * 0.5),
    brains: entries, brainScores, events, veto, candles, createdAt: new Date().toISOString(),
    mode: "PAPER_ONLY", modelVersion: "jarvis-brains-v1"
  };
}

module.exports = { TIMEFRAMES, BRAIN_NAMES, validateCandles, evaluateBrains, vetoDecision, evaluateSignal };
