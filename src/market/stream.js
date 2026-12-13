const { WebSocketServer } = require("ws");
const { URL } = require("url");
const ALLOWED_ASSETS = new Set(["BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT", "XRP/USDT", "AVAX/USDT", "DOGE/USDT"]);
const ALLOWED_TIMEFRAMES = new Set(["5m", "15m"]);
let wss;

function attach(server) {
  wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    let url;
    try { url = new URL(request.url, "http://localhost"); } catch { socket.destroy(); return; }
    if (url.pathname !== "/ws/market") return;
    const asset = url.searchParams.get("asset");
    const timeframe = url.searchParams.get("timeframe");
    if (!ALLOWED_ASSETS.has(asset) || !ALLOWED_TIMEFRAMES.has(timeframe)) { socket.write("HTTP/1.1 400 Bad Request\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(request, socket, head, ws => {
      ws.asset = asset;
      ws.timeframe = timeframe;
      wss.emit("connection", ws, request);
    });
  });
  wss.on("connection", ws => {
    ws.send(JSON.stringify({ type: "feed_status", status: "WAITING_FOR_MARKET_DATA_ADAPTER", asset: ws.asset, timeframe: ws.timeframe, message: "WebSocket connected to JARVIS; no upstream market feed is configured." }));
  });
  return wss;
}

// Called by a future validated market-data adapter. No synthetic candles are generated here.
function publishCandle({ asset, timeframe, candle }) {
  if (!wss || !ALLOWED_ASSETS.has(asset) || !ALLOWED_TIMEFRAMES.has(timeframe)) return 0;
  const payload = JSON.stringify({ type: "candle", asset, timeframe, candle });
  let sent = 0;
  for (const client of wss.clients) {
    if (client.readyState === 1 && client.asset === asset && client.timeframe === timeframe) { client.send(payload); sent++; }
  }
  return sent;
}
function status() {
  return { attached: Boolean(wss), connectedClients: wss ? wss.clients.size : 0, upstreamConfigured: false };
}
module.exports = { attach, publishCandle, status, close, ALLOWED_ASSETS, ALLOWED_TIMEFRAMES };
