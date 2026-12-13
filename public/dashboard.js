'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const state = { socket: null, lastSequence: 0, candles: [], orderbook: null, position: null, markets: ['BTC'], timeframe: '5m', reconnectDelay: 1000, reconnectTimer: null };
  const maxCandles = 240;

  function status(text, tone = 'muted') {
    const el = $('connectionStatus');
    if (!el) return;
    el.textContent = text;
    el.dataset.tone = tone;
  }

  function number(value, digits = 2) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: digits }) : '—';
  }

  function line(y, label, cls) {
    return { y: y == null ? NaN : Number(y), label, cls };
  }

  function drawChart() {
    const canvas = $('priceChart');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * ratio));
    canvas.height = Math.max(1, Math.floor(rect.height * ratio));
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    const w = rect.width, h = rect.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(125,180,210,.12)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 5; i++) {
      const y = h * i / 5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    if (!state.candles.length) {
      ctx.fillStyle = '#91a6ba';
      ctx.font = '13px ui-monospace, monospace';
      ctx.fillText('Waiting for authenticated market feed…', 18, 30);
      return;
    }
    const values = state.candles.flatMap(c => [Number(c.high), Number(c.low)]).filter(Number.isFinite);
    if (!values.length) return;
    const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
    const y = p => h - ((p - min) / span) * (h - 24) - 12;
    const step = w / state.candles.length;
    state.candles.forEach((c, i) => {
      const x = i * step + step / 2;
      const open = Number(c.open), close = Number(c.close), high = Number(c.high), low = Number(c.low);
      if (![open,close,high,low].every(Number.isFinite)) return;
      const up = close >= open;
      ctx.strokeStyle = up ? '#42e6bd' : '#ff648c';
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath(); ctx.moveTo(x, y(high)); ctx.lineTo(x, y(low)); ctx.stroke();
      const top = Math.min(y(open), y(close)), body = Math.max(1, Math.abs(y(open)-y(close)));
      ctx.fillRect(x - Math.max(1, step*.28), top, Math.max(2, step*.56), body);
    });
    const p = state.position;
    if (p) {
      const overlays = [
        line(p.entryPrice, 'ENTRY', 'entry'),
        line(p.stopLoss, 'STOP', 'stop'),
        line(p.takeProfit1R, 'TAKE 50% @ 1R', 'target'),
        line(p.takeProfit, 'TARGET', 'target')
      ].filter(o => Number.isFinite(o.y) && o.y >= min && o.y <= max);
      overlays.forEach(o => {
        const yy = y(o.y);
        ctx.save();
        ctx.setLineDash(o.cls === 'entry' ? [5,4] : [8,4]);
        ctx.strokeStyle = o.cls === 'stop' ? '#ff648c' : o.cls === 'entry' ? '#68deff' : '#42e6bd';
        ctx.beginPath(); ctx.moveTo(0,yy); ctx.lineTo(w,yy); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = ctx.strokeStyle; ctx.font = '10px ui-monospace, monospace';
        ctx.fillText(o.label + ' ' + number(o.y), 8, Math.max(12, yy - 5));
        ctx.restore();
      });
    }
  }

  function renderBook(book) {
    state.orderbook = book;
    const root = $('orderbookRows');
    if (!root) return;
    root.replaceChildren();
    const bids = Array.isArray(book.bids) ? book.bids.slice(0, 12) : [];
    const asks = Array.isArray(book.asks) ? book.asks.slice(0, 12) : [];
    const rows = [...asks.reverse().map(x => ({...x, side:'ASK'})), ...bids.map(x => ({...x, side:'BID'}))];
    rows.forEach(row => {
      const el = document.createElement('div');
      el.className = 'book-row ' + row.side.toLowerCase();
      const side = document.createElement('span'); side.textContent = row.side;
      const price = document.createElement('span'); price.textContent = number(row.price, 4);
      const size = document.createElement('span'); size.textContent = number(row.size, 4);
      el.append(side, price, size); root.append(el);
    });
    $('bookTimestamp').textContent = book.observedAt ? new Date(book.observedAt).toLocaleTimeString() : 'Timestamp unavailable';
  }

  function renderHeatmap(data) {
    const root = $('heatmapRows');
    if (!root) return;
    root.replaceChildren();
    const levels = Array.isArray(data.levels) ? data.levels.slice(0, 18) : [];
    levels.forEach(level => {
      const row = document.createElement('div'); row.className = 'heat-row';
      const price = document.createElement('span'); price.textContent = number(level.price, 4);
      const bar = document.createElement('span'); bar.className = 'heat-bar';
      const fill = document.createElement('i');
      const intensity = Math.max(0, Math.min(100, Number(level.intensity) || 0));
      fill.style.width = intensity + '%'; bar.append(fill);
      const value = document.createElement('span'); value.textContent = intensity.toFixed(0) + '%';
      row.append(price,bar,value); root.append(row);
    });
    $('heatTimestamp').textContent = data.observedAt ? new Date(data.observedAt).toLocaleTimeString() : 'Timestamp unavailable';
  }

  function renderPosition(p) {
    state.position = p;
    $('positionMarket').textContent = p.market || '—';
    $('positionEntry').textContent = number(p.entryPrice, 6);
    $('chartEntry').textContent = number(p.entryPrice, 6);
    $('positionMark').textContent = number(p.currentPrice, 6);
    $('positionPnl').textContent = p.unrealizedPnl == null ? '—' : number(p.unrealizedPnl);
    $('positionStop').textContent = number(p.stopLoss ?? p.stop_loss, 6);
    $('chartStop').textContent = number(p.stopLoss ?? p.stop_loss, 6);
    $('positionTarget').textContent = number(p.takeProfit ?? p.take_profit, 6);
    $('chartTarget').textContent = number(p.takeProfit ?? p.take_profit, 6);
    $('positionState').textContent = p.marketDataStale ? 'MARKET DATA STALE' : 'POSITION CONTEXT LIVE';
    $('stripMarket').textContent = p.market || '—';
    $('stripEntry').textContent = number(p.entryPrice, 6);
    $('stripMark').textContent = number(p.currentPrice, 6);
    $('stripPnl').textContent = p.unrealizedPnl == null ? '—' : number(p.unrealizedPnl);
    $('stripStop').textContent = number(p.stopLoss ?? p.stop_loss, 6);
    $('stripTarget').textContent = number(p.takeProfit ?? p.take_profit, 6);
    drawChart();
  }

  function handleMessage(message) {
    if (!message || typeof message !== 'object') return;
    window.dispatchEvent(new CustomEvent('jarvis:market-message', {detail:message}));
    if (window.JarvisStrategyQueues) window.JarvisStrategyQueues.handle(message);
    if (Number.isInteger(message.sequence)) {
      if (message.sequence <= state.lastSequence) return;
      state.lastSequence = message.sequence;
    }
    switch (message.type) {
      case 'market.candles':
        state.candles = Array.isArray(message.data) ? message.data.slice(-maxCandles) : [];
        $('feedTimestamp').textContent = message.observedAt ? new Date(message.observedAt).toLocaleTimeString() : '—';
        drawChart(); break;
      case 'market.orderbook': renderBook(message.data || {}); break;
      case 'market.liquidity': renderHeatmap(message.data || {}); break;
      case 'account.position': renderPosition(message.data || {}); break;
      case 'account.risk':
        $('drawdownState').textContent = message.data && message.data.state || 'UNKNOWN';
        $('riskMessage').textContent = message.data && message.data.reason || 'Risk state not supplied';
        break;
      case 'jarvis.message': appendJarvis(message.data && message.data.text || 'Jarvis update unavailable'); break;
      case 'market.alert': appendJarvis('MARKET ALERT: ' + String(message.data && message.data.summary || 'Alert details unavailable')); break;
      case 'system.heartbeat': status('CONNECTED · ' + number(message.data && message.data.latencyMs,0) + ' ms', 'good'); break;
      default: break;
    }
    if (message.eventId && state.socket && state.socket.readyState === WebSocket.OPEN) {
      state.socket.send(JSON.stringify({ type:'event.ack', eventId:message.eventId, sequence:message.sequence }));
    }
  }

  function connect() {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = document.documentElement.dataset.marketWs || scheme + '//' + location.host + '/ws/market';
    try {
      const ws = new WebSocket(url);
      state.socket = ws;
      status('CONNECTING', 'warn');
      ws.onopen = () => { state.reconnectDelay = 1000; status('CONNECTED · awaiting feed', 'good'); ws.send(JSON.stringify({type:'stream.resume', afterSequence:state.lastSequence}));
        ws.send(JSON.stringify({type:'market.subscribe', markets:state.markets, timeframe:state.timeframe})); };
      ws.onmessage = event => { try { handleMessage(JSON.parse(event.data)); } catch (_) { status('INVALID FEED MESSAGE', 'bad'); } };
      ws.onerror = () => status('FEED ERROR', 'bad');
      ws.onclose = () => {
        status('DISCONNECTED · reconnecting', 'warn');
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(connect, state.reconnectDelay);
        state.reconnectDelay = Math.min(15000, state.reconnectDelay * 2);
      };
    } catch (_) { status('WEBSOCKET UNAVAILABLE', 'bad'); }
  }

  function appendJarvis(text) {
    const feed = $('jarvisMessages');
    const item = document.createElement('div');
    item.className = 'jarvis-message';
    item.textContent = text;
    feed.append(item);
    feed.scrollTop = feed.scrollHeight;
  }

  $('chatForm').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('chatInput');
    const message = input.value.trim();
    if (!message) return;
    appendJarvis('YOU: ' + message);
    input.value = '';
    try {
      const response = await fetch('/api/jarvis/chat', {
        method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin',
        body:JSON.stringify({message})
      });
      if (!response.ok) throw new Error('Chat service unavailable (' + response.status + ')');
      const data = await response.json();
      appendJarvis('JARVIS: ' + (data.answer || 'No response returned'));
    } catch (error) {
      appendJarvis('JARVIS: Private chat is not connected yet. ' + error.message);
    }
  });

  window.addEventListener('jarvis:subscribe', event => {
    const detail = event.detail || {};
    const allowed = ['BTC','ETH','SOL','DOGE','BNB','HYPE','XRP'];
    state.markets = Array.isArray(detail.markets) ? detail.markets.filter(m => allowed.includes(m)) : ['BTC'];
    if (!state.markets.length) state.markets = ['BTC'];
    state.timeframe = detail.timeframe === '15m' ? '15m' : '5m';
    const ws = state.socket;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({type:'market.subscribe', markets:state.markets, timeframe:state.timeframe}));
    }
  });
  window.addEventListener('resize', drawChart);
  $('modeIndicator').textContent = 'PAPER MODE · REAL-MONEY EXECUTION DISABLED';
  connect();
  drawChart();
})();
