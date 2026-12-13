const marketStream = require("./stream");

const COINS = {
  "BTC/USDT": "bitcoin",
  "ETH/USDT": "ethereum",
  "SOL/USDT": "solana",
  "BNB/USDT": "binancecoin",
  "XRP/USDT": "ripple",
  "AVAX/USDT": "avalanche-2",
  "DOGE/USDT": "dogecoin"
};
const TIMEFRAMES = { "5m": 300, "15m": 900 };
const DEFAULT_INTERVAL_MS = 15000;
const MAX_BACKOFF_MS = 120000;

let timer = null;
let stopped = true;
let inFlight = false;
let lastSuccessAt = null;
let lastError = null;
let lastPrices = {};
let consecutiveFailures = 0;
const candles = new Map();

function bucketStart(timestampSeconds, seconds) {
  return Math.floor(timestampSeconds / seconds) * seconds;
}

function apiConfig() {
  const demoKey = process.env.COINGECKO_DEMO_API_KEY;
  const proKey = process.env.COINGECKO_PRO_API_KEY;
  return {
    url: process.env.COINGECKO_API_BASE || "https://api.coingecko.com/api/v3",
    headers: {
      accept: "application/json",
      ...(demoKey ? { "x-cg-demo-api-key": demoKey } : {}),
      ...(proKey ? { "x-cg-pro-api-key": proKey } : {})
    }
  };
}

async function fetchPrices() {
  const { url, headers } = apiConfig();
  const ids = [...new Set(Object.values(COINS))].join(",");
  const endpoint = new URL(`${url.replace(/\\/$/, "")}/simple/price`);
  endpoint.searchParams.set("ids", ids);
  endpoint.searchParams.set("vs_currencies", "usd");
  endpoint.searchParams.set("include_last_updated_at", "true");

  const response = await fetch(endpoint, {
    headers,
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const error = new Error(`CoinGecko returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  const result = {};
  for (const [symbol, id] of Object.entries(COINS)) {
    const row = payload[id];
    const price = Number(row?.usd);
    const updatedAt = Number(row?.last_updated_at);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(updatedAt)) continue;
    // Reject stale observations rather than broadcasting old values as live.
    if (Math.abs(Date.now() / 1000 - updatedAt) > 180) continue;
    result[symbol] = { price, sourceTimestamp: updatedAt };
  }
  if (!Object.keys(result).length) throw new Error("CoinGecko response contained no fresh supported prices.");
  return result;
}

function publishPrice(symbol, price, timestampSeconds) {
  for (const [timeframe, duration] of Object.entries(TIMEFRAMES)) {
    const start = bucketStart(timestampSeconds, duration);
    const key = `${symbol}:${timeframe}`;
    let candle = candles.get(key);
    if (!candle || candle.timestamp !== start) {
      candle = { timestamp: start, open: price, high: price, low: price, close: price };
      candles.set(key, candle);
    } else {
      candle = {
        ...candle,
        high: Math.max(candle.high, price),
        low: Math.min(candle.low, price),
        close: price
      };
      candles.set(key, candle);
    }
    marketStream.publishCandle({ asset: symbol, timeframe, candle });
  }
}

async function pollOnce() {
  if (inFlight) return;
  inFlight = true;
  try {
    const prices = await fetchPrices();
    const now = Math.floor(Date.now() / 1000);
    for (const [symbol, observation] of Object.entries(prices)) {
      lastPrices[symbol] = observation.price;
      publishPrice(symbol, observation.price, Math.min(now, observation.sourceTimestamp));
    }
    lastSuccessAt = new Date().toISOString();
    lastError = null;
    consecutiveFailures = 0;
  } catch (error) {
    lastError = error.message;
    consecutiveFailures += 1;
    console.error("CoinGecko market-data poll failed:", error.message);
  } finally {
    inFlight = false;
  }
}

function scheduleNext(delay) {
  if (stopped) return;
  timer = setTimeout(async () => {
    await pollOnce();
    const backoff = consecutiveFailures
      ? Math.min(DEFAULT_INTERVAL_MS * (2 ** Math.min(consecutiveFailures, 3)), MAX_BACKOFF_MS)
      : DEFAULT_INTERVAL_MS;
    scheduleNext(backoff);
  }, delay);
  timer.unref?.();
}

function start() {
  if (!stopped) return status();
  stopped = false;
  // One request for all seven assets; keep within public API rate limits.
  pollOnce().finally(() => scheduleNext(DEFAULT_INTERVAL_MS));
  return status();
}

function stop() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}

function status() {
  return {
    provider: "CoinGecko REST",
    configured: true,
    running: !stopped,
    pollingIntervalMs: DEFAULT_INTERVAL_MS,
    lastSuccessAt,
    lastError,
    consecutiveFailures,
    assetsWithPrices: Object.keys(lastPrices),
    prices: { ...lastPrices },
    candleMethod: "OHLC aggregated from timestamped CoinGecko spot-price observations; not exchange tick-level candles."
  };
}

module.exports = { start, stop, pollOnce, status, COINS, TIMEFRAMES };
