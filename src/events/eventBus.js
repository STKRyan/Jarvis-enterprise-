const marketStream = require("../market/stream");
const PRIORITY = Object.freeze({ CRITICAL: 100, HIGH: 80, NORMAL: 50, LOW: 20 });
const queue = [];
const recent = new Map();
let draining = false;
let emitted = 0;
let dropped = 0;

function enqueue(event) {
  if (!event || typeof event.type !== "string") return false;
  const priority = PRIORITY[event.priority] || PRIORITY.NORMAL;
  const key = [event.type, event.market || "ALL", event.timeframe || "ALL"].join(":");
  const now = Date.now();
  const last = recent.get(key) || 0;
  if (now - last < 4000) { dropped++; return false; }
  recent.set(key, now);
  const item = {
    id: `evt_${now}_${Math.random().toString(36).slice(2,8)}`,
    type: event.type,
    priority: event.priority || "NORMAL",
    priorityScore: priority,
    market: event.market || "ALL",
    timeframe: event.timeframe || null,
    title: String(event.title || event.type).slice(0, 100),
    message: String(event.message || "").slice(0, 300),
    confidence: Number.isFinite(Number(event.confidence)) ? Number(event.confidence) : null,
    brainScores: event.brainScores || null,
    whaleActivity: event.whaleActivity && typeof event.whaleActivity === "object" ? event.whaleActivity : null,
    createdAt: new Date(now).toISOString()
  };
  if (queue.length >= 100) { queue.pop(); dropped++; }
  queue.push(item);
  queue.sort((a,b) => b.priorityScore-a.priorityScore || Date.parse(a.createdAt)-Date.parse(b.createdAt));
  drain();
  return true;
}

function drain() {
  if (draining) return;
  draining = true;
  setImmediate(() => {
    try {
      while (queue.length) {
        const item = queue.shift();
        marketStream.publishEvent(item);
        emitted++;
      }
    } finally { draining = false; if (queue.length) drain(); }
  });
}

function status() {
  return { queued: queue.length, emitted, dropped, priorities: PRIORITY };
}
module.exports = { enqueue, status, PRIORITY };
