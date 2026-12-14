(() => {
  const root = document.getElementById("whaleIndicatorRoot");
  if (!root) return;
  const state = { status: "CONNECTING", activity: null, lastVerifiedAt: 0, volumeNotice: false };
  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
  const fmtTime = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString(); };
  function render() {
    root.replaceChildren();
    const header = el("div", "whale-head");
    const identity = el("div", "whale-identity");
    identity.append(el("span", "whale-glyph", "🐋"), el("div", "whale-heading"));
    identity.lastChild.append(el("h2", "", "WHALE ACTIVITY"), el("p", "whale-subtitle", "UPSTREAM ORDER-FLOW INTELLIGENCE"));
    const status = el("span", "whale-status", state.status === "CONNECTED" ? "LIVE CHANNEL" : state.status);
    header.append(identity, status);
    const grid = el("div", "whale-grid");
    const activity = state.activity;
    const age = activity ? Date.now() - new Date(activity.observedAt).getTime() : Infinity;
    const stale = !activity || !Number.isFinite(age) || age > 30000;
    const direction = stale ? "UNAVAILABLE" : activity.direction;
    const directionClass = direction === "BULLISH" ? "bullish" : direction === "BEARISH" ? "bearish" : direction === "NEUTRAL" ? "neutral" : "unknown";
    const primary = el("div", "whale-primary " + directionClass);
    primary.append(el("span", "whale-kicker", "DETECTED FLOW"), el("strong", "whale-direction", stale ? (activity ? "STALE DATA" : "AWAITING VERIFIED DATA") : direction));
    const note = stale ? (activity ? "Last verified observation is older than 30 seconds." : "No verified whale-flow observation has been received.") :
      direction === "NEUTRAL" ? "No directional whale pressure detected." : direction + " whale pressure detected by upstream data.";
    primary.append(el("p", "whale-note", note));
    const metrics = el("div", "whale-metrics");
    const imbalance = stale ? "—" : Number(activity.imbalance).toFixed(4);
    const intensity = stale ? "—" : (Number(activity.intensity) * 100).toFixed(0) + "%";
    const pressureLabel = stale ? "Unavailable" : direction === "BULLISH" ? "Buy-side bias" : direction === "BEARISH" ? "Sell-side bias" : "Balanced";
    [[ "FLOW IMBALANCE", imbalance ],[ "SIGNAL STRENGTH", intensity ],[ "PRESSURE", pressureLabel ]].forEach(([label,value]) => {
      const item = el("div", "whale-metric"); item.append(el("span", "whale-kicker", label), el("b", "", value)); metrics.append(item);
    });
    grid.append(primary, metrics);
    const footer = el("div", "whale-footer");
    footer.append(el("span", "", "Last verified: " + (activity ? fmtTime(activity.observedAt) : "Never")));
    footer.append(el("span", "", stale ? "SOURCE: NO CURRENT VERIFIED FLOW" : "SOURCE: " + String(activity.source || "UPSTREAM").toUpperCase()));
    root.append(header, grid, footer);
    if (state.volumeNotice) root.append(el("p", "whale-caveat", "Unusual volume observed; whale attribution is unconfirmed. This is not counted as a verified whale buy or sell."));
  }
  let socket, retry, closed = false, delay = 1000;
  function connect() {
    if (closed) return;
    try {
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(protocol + "//" + location.host + "/ws/events");
      socket.onopen = () => { delay = 1000; state.status = "CONNECTED"; render(); };
      socket.onmessage = event => {
        let packet; try { packet = JSON.parse(event.data); } catch { return; }
        if (packet.type !== "jarvis_event" || !packet.event) return;
        const item = packet.event;
        if (item.type === "WHALE_FLOW_UPDATE" && item.whaleActivity && Number.isFinite(Number(item.whaleActivity.imbalance))) {
          state.activity = item.whaleActivity;
          state.lastVerifiedAt = Date.now();
          state.volumeNotice = false;
          render();
        } else if (item.type === "WHALE_VOLUME_SPIKE") {
          state.volumeNotice = true;
          render();
        }
      };
      socket.onclose = () => { if (!closed) { state.status = "RECONNECTING"; render(); retry = setTimeout(connect, delay); delay = Math.min(delay * 2, 15000); } };
      socket.onerror = () => { state.status = "CONNECTION ERROR"; render(); };
    } catch { state.status = "CONNECTION ERROR"; render(); retry = setTimeout(connect, delay); }
  }
  render();
  connect();
  const freshnessTimer = setInterval(() => { if (state.activity && Date.now() - new Date(state.activity.observedAt).getTime() > 30000) render(); }, 5000);
  window.addEventListener("pagehide", () => { closed = true; clearTimeout(retry); clearInterval(freshnessTimer); if (socket) socket.close(); }, { once: true });
})();