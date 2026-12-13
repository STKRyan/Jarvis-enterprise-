const { TIMEFRAMES } = require("./engine");
const sources = new Map();
const timers = new Map();
const locks = new Map();
const states = Object.fromEntries(Object.keys(TIMEFRAMES).map(tf => [tf, { status: "WAITING_FOR_DATA_ADAPTER", lastCycleAt: null, error: null }]));

function registerMarketSource(timeframe, source) {
  if (!TIMEFRAMES[timeframe] || typeof source !== "function") throw new Error("A source function and valid timeframe are required.");
  sources.set(timeframe, source);
}
function start(onCandles, intervalOverrides = {}) {
  for (const timeframe of Object.keys(TIMEFRAMES)) {
    if (timers.has(timeframe)) continue;
    const interval = Number(intervalOverrides[timeframe]) || Math.min(TIMEFRAMES[timeframe] / 5, 15_000);
    timers.set(timeframe, setInterval(async () => {
      if (locks.get(timeframe)) return;
      const source = sources.get(timeframe);
      if (!source) { states[timeframe].status = "WAITING_FOR_DATA_ADAPTER"; return; }
      locks.set(timeframe, true);
      try {
        const marketBatch = await source({ timeframe, intervalMs: TIMEFRAMES[timeframe] });
        if (!Array.isArray(marketBatch)) throw new Error("Market source must return an array.");
        for (const item of marketBatch) await onCandles({ timeframe, ...item });
        states[timeframe] = { status: "RUNNING", lastCycleAt: new Date().toISOString(), error: null };
      } catch (error) {
        states[timeframe] = { ...states[timeframe], status: "DEGRADED", error: error.message };
      } finally { locks.delete(timeframe); }
    }, interval));
    if (typeof timers.get(timeframe).unref === "function") timers.get(timeframe).unref();
  }
}
function status() {
  return Object.fromEntries(Object.entries(states).map(([tf, state]) => [tf, { ...state, adapterConfigured: sources.has(tf), cycleLocked: Boolean(locks.get(tf)) }]));
}
function stop() { for (const timer of timers.values()) clearInterval(timer); timers.clear(); }
module.exports = { registerMarketSource, start, stop, status };
