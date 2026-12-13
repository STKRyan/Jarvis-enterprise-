const express = require("express");
const path = require("path");
const http = require("http");
const marketStream = require("./src/market/stream");
const coinGecko = require("./src/market/coingecko");
const trading = require("./src/trading/engine");
const store = require("./src/trading/store");
const scheduler = require("./src/trading/scheduler");
const eventBus = require("./src/events/eventBus");

const app = express();
const PORT = process.env.PORT || 3000;
app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.get("/health", (req, res) => {
  res.json({
    status: "online",
    service: "JARVIS Enterprises",
    tradingMode: "PAPER_ONLY",
    persistence: store.health(),
    engines: scheduler.status(),
    marketStream: marketStream.status(),
    priceFeed: coinGecko.status(),
    eventQueue: eventBus.status()
  });
});

app.get("/api/engine/status", (req, res) => {
  res.json({ mode: "PAPER_ONLY", engines: scheduler.status(), brains: trading.BRAIN_NAMES, vetoBrain: "independent" });
});

app.post("/api/engine/evaluate", async (req, res) => {
  try {
    const { timeframe, market, candles, context = {} } = req.body || {};
    if (!/^[A-Z0-9_-]{2,20}$/.test(String(market || ""))) return res.status(400).json({ error: "A valid market symbol is required." });
    const signal = trading.evaluateSignal({ timeframe, candles, context });
    const stored = await store.recordSignal(signal, market);
    for (const event of signal.events || []) eventBus.enqueue({ ...event, market, timeframe, brainScores: signal.brainScores });
    await store.audit("SIGNAL_EVALUATED", { timeframe, market, status: signal.status, direction: signal.direction, confidence: signal.confidence, veto: signal.veto });
    res.json({ ...signal, signalId: stored.id, persisted: stored.persisted, mode: "PAPER_ONLY" });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.get("/api/engine/stats", async (req, res) => {
  const timeframe = req.query.timeframe;
  const market = String(req.query.market || "BTC").toUpperCase();
  if (!["5m", "15m"].includes(timeframe) || !/^[A-Z0-9_-]{2,20}$/.test(market)) return res.status(400).json({ error: "Use timeframe=5m|15m and a valid market." });
  try { res.json(await store.stats(timeframe, market)); }
  catch (error) { res.status(503).json({ error: "Statistics unavailable.", detail: error.message }); }
});

app.get("/api/paper/trades", async (req, res) => {
  try {
    const outcome = req.query.outcome ? String(req.query.outcome).toUpperCase() : null;
    if (outcome && !["OPEN","WIN","LOSS","BREAKEVEN"].includes(outcome)) return res.status(400).json({ error: "Invalid outcome filter." });
    res.json({ mode: "PAPER_ONLY", trades: await store.listTrades({ outcome, limit: req.query.limit }) });
  } catch (error) { res.status(503).json({ error: "Paper positions unavailable." }); }
});
app.post("/api/paper/trades", async (req, res) => {
  try {
    const trade = req.body || {};
    if (!["5m", "15m"].includes(trade.timeframe)) return res.status(400).json({ error: "Invalid timeframe." });
    if (!/^[A-Z0-9_-]{2,20}$/.test(String(trade.market || ""))) return res.status(400).json({ error: "Invalid market." });
    if (!Number.isFinite(Number(trade.amount)) || Number(trade.amount) < 1 || Number(trade.amount) > 10) return res.status(400).json({ error: "Paper amount must be between $1 and $10." });
    const side = String(trade.side || "").toUpperCase();
    if (!["LONG","SHORT"].includes(side)) return res.status(400).json({ error: "Side must be LONG or SHORT." });
    const entryPrice = Number(trade.entryPrice);
    const takeProfit = trade.takeProfit == null ? null : Number(trade.takeProfit);
    const stopLoss = trade.stopLoss == null ? null : Number(trade.stopLoss);
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) return res.status(400).json({ error: "Entry price must be positive." });
    if (takeProfit !== null && (!Number.isFinite(takeProfit) || takeProfit <= 0)) return res.status(400).json({ error: "Take-profit price is invalid." });
    if (stopLoss !== null && (!Number.isFinite(stopLoss) || stopLoss <= 0)) return res.status(400).json({ error: "Stop-loss price is invalid." });
    const saved = await store.recordTrade({ ...trade, side, takeProfit, stopLoss, outcome: "OPEN", entryPrice, mode: "PAPER_ONLY" });
    await store.audit("PAPER_TRADE_RECORDED", { timeframe: trade.timeframe, market: trade.market, side, outcome: "OPEN", amount: trade.amount, takeProfit, stopLoss });
    res.status(201).json({ ...saved, mode: "PAPER_ONLY" });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.use((err, req, res, next) => {
  console.error("JARVIS request error:", err.message);
  res.status(500).json({ error: "Internal server error." });
});

async function start() {
  const persisted = await store.initialize();
  if (!persisted) console.warn("JARVIS persistence warning:", store.health().warning);
  // Schedulers remain idle until a validated market-data adapter is registered.
  scheduler.start(async ({ timeframe, market, candles, context }) => {
    const signal = trading.evaluateSignal({ timeframe, candles, context });
    await store.recordSignal(signal, market);
    for (const event of signal.events || []) eventBus.enqueue({ ...event, market, timeframe, brainScores: signal.brainScores });
    await store.audit("SCHEDULED_SIGNAL_EVALUATED", { timeframe, market, status: signal.status, events: (signal.events || []).map(event => event.type) });
  });
  const server = http.createServer(app);
  marketStream.attach(server);
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`JARVIS Enterprises running on port ${PORT}`);
    coinGecko.start();
  });
  const shutdown = () => {
    coinGecko.stop();
    marketStream.close();
    server.close(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
start().catch(error => { console.error("JARVIS startup failed:", error); process.exit(1); });

module.exports = app;
