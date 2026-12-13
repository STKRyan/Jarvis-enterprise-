import React, { useEffect, useRef, useState } from "react";
import { createChart } from "lightweight-charts";

export const SUPPORTED_ASSETS = [
  "BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT",
  "XRP/USDT", "AVAX/USDT", "DOGE/USDT"
];

const chartTime = value => { const n = Number(value); return Math.floor(n > 1e12 ? n / 1000 : n); };

export function TradingChart() {
  const [asset, setAsset] = useState(SUPPORTED_ASSETS[0]);
  const [timeframe, setTimeframe] = useState("5m");
  const [feedStatus, setFeedStatus] = useState("CONNECTING");
  const [lastCandleAt, setLastCandleAt] = useState(null);
  const chartContainerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);

  // Chart lifecycle is independent from the selected feed subscription.
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return undefined;

    const chart = createChart(container, {
      width: container.clientWidth,
      height: 400,
      layout: { background: { color: "#0B0E14" }, textColor: "#8A99AD" },
      grid: { vertLines: { color: "#1E2329" }, horizLines: { color: "#1E2329" } },
      crosshair: { mode: 0 },
      rightPriceScale: { borderColor: "#303846" },
      timeScale: { borderColor: "#303846", timeVisible: true, secondsVisible: false }
    });
    const series = chart.addCandlestickSeries({
      upColor: "#00C087", downColor: "#FF3B5C",
      borderVisible: false, wickUpColor: "#00C087", wickDownColor: "#FF3B5C"
    });
    chartRef.current = chart;
    seriesRef.current = series;

    const resizeObserver = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect?.width;
      if (width && chartRef.current) chartRef.current.applyOptions({ width });
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  // Changing the chart timeframe changes only this chart's subscription.
  // Both server-side analytical engines continue running independently.
  useEffect(() => {
    let socket;
    let retryTimer;
    let disposed = false;
    let retryDelay = 1000;
    setFeedStatus("CONNECTING");
    setLastCandleAt(null);
    seriesRef.current?.setData([]);

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const params = new URLSearchParams({ asset, timeframe });
      socket = new WebSocket(protocol + "//" + window.location.host + "/ws/market?" + params.toString());

      socket.onopen = () => { retryDelay = 1000; setFeedStatus("CONNECTED — AWAITING DATA"); };
      socket.onmessage = event => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === "feed_status") {
          setFeedStatus(message.status || "FEED STATUS UNKNOWN");
          return;
        }
        if (message.type !== "candle" || message.asset !== asset || message.timeframe !== timeframe) return;
        const c = message.candle || {};
        const values = [c.timestamp, c.open, c.high, c.low, c.close].map(Number);
        if (values.some(v => !Number.isFinite(v)) || values[1] <= 0 ||
            values[2] < Math.max(values[1], values[4]) ||
            values[3] > Math.min(values[1], values[4])) return;
        seriesRef.current?.update({
          time: chartTime(values[0]),
          open: values[1], high: values[2], low: values[3], close: values[4]
        });
        setLastCandleAt(new Date(values[0] > 1e12 ? values[0] : values[0] * 1000).toLocaleTimeString());
        setFeedStatus("LIVE");
      };
      socket.onerror = () => setFeedStatus("CONNECTION ERROR");
      socket.onclose = () => {
        if (disposed) return;
        setFeedStatus("DISCONNECTED — RETRYING");
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 15000);
      };
    };

    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    };
  }, [asset, timeframe]);

  return (
    <section className="jarvis-trading-chart" style={{ padding: 16, background: "#0B0E14", color: "#FFF" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <select aria-label="Market asset" value={asset} onChange={event => setAsset(event.target.value)}
          style={{ background: "#1E2329", color: "#FFF", padding: 8 }}>
          {SUPPORTED_ASSETS.map(symbol => <option key={symbol} value={symbol}>{symbol}</option>)}
        </select>
        {["5m", "15m"].map(period => (
          <button key={period} type="button" aria-pressed={timeframe === period}
            onClick={() => setTimeframe(period)}
            style={{ background: timeframe === period ? "#00C087" : "#1E2329", color: "#FFF", padding: "8px 14px", border: 0, cursor: "pointer" }}>
            {period.toUpperCase()}
          </button>
        ))}
        <span role="status" aria-live="polite" style={{ color: feedStatus === "LIVE" ? "#00C087" : "#E6B85C", fontSize: 12 }}>
          {feedStatus}
        </span>
      </div>
      <div ref={chartContainerRef} style={{ width: "100%", height: 400 }} />
      <div style={{ color: "#8A99AD", fontSize: 12, marginTop: 8 }}>
        {asset} · {timeframe.toUpperCase()} · Last candle: {lastCandleAt || "—"}
        {" · "}Chart selection does not stop either analysis engine.
      </div>
    </section>
  );
}

export default TradingChart;
