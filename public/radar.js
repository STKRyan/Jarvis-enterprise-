'use strict';
(() => {
  const markets = ['BTC','ETH','SOL','DOGE','BNB','HYPE','XRP'];
  const latest = new Map();
  let zoom = 1, pan = 0;
  const root = document.getElementById('radarGrid');
  const fmt = value => value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toFixed(2);
  const stale = item => {
    if (!item.observedAt) return true;
    const age = Date.now() - Date.parse(item.observedAt);
    return !Number.isFinite(age) || age > 30000 || age < -5000;
  };
  function card(market) {
    const item = latest.get(market);
    const box = document.createElement('article'); box.className = 'radar-card';
    const head = document.createElement('div'); head.className = 'radar-card-head';
    const name = document.createElement('span'); name.textContent = market + ' / RADAR';
    const status = document.createElement('span'); status.className = 'section-tag';
    status.textContent = !item ? 'NO FEED' : stale(item) ? 'STALE' : 'LIVE';
    status.classList.add(item && !stale(item) ? 'radar-fresh' : 'radar-stale');
    head.append(name,status);
    const metrics = document.createElement('div'); metrics.className = 'radar-metrics';
    const fields = [['PRICE',item && item.price],['RSI',item && item.rsi],['TRAMA',item && item.trama],['TIMEFRAME',item && item.timeframe]];
    fields.forEach(([label,value]) => {
      const cell = document.createElement('div'), small = document.createElement('small'), strong = document.createElement('strong');
      small.textContent = label; strong.textContent = value == null ? '—' : (label === 'TIMEFRAME' ? String(value) : fmt(value));
      cell.append(small,strong); metrics.append(cell);
    });
    const stamp = document.createElement('div'); stamp.className = 'footnote';
    stamp.textContent = item && item.observedAt ? 'SOURCE TIME: ' + new Date(item.observedAt).toLocaleString() : 'Waiting for source timestamp…';
    box.append(head,metrics,stamp);
    if (item && Array.isArray(item.candles)) {
      const canvas = document.createElement('canvas'); canvas.setAttribute('aria-label',market+' radar candles'); canvas.height = 150; canvas.width = 600;
      draw(canvas,item.candles); box.append(canvas);
    }
    return box;
  }
  function draw(canvas,candles) {
    const ctx = canvas.getContext('2d'), data = candles.slice(Math.max(0,Math.floor(pan)),Math.max(0,Math.floor(pan))+Math.max(5,Math.floor(60/zoom)));
    ctx.clearRect(0,0,canvas.width,canvas.height);
    const nums = data.flatMap(x=>[Number(x.high),Number(x.low)]).filter(Number.isFinite);
    if (!nums.length) return;
    const min=Math.min(...nums),max=Math.max(...nums),span=max-min||1,step=canvas.width/Math.max(1,data.length);
    const y=v=>canvas.height-((Number(v)-min)/span)*(canvas.height-16)-8;
    data.forEach((c,i)=>{const o=Number(c.open),cl=Number(c.close),hi=Number(c.high),lo=Number(c.low);if(![o,cl,hi,lo].every(Number.isFinite))return;
      ctx.strokeStyle=cl>=o?'#42e6bd':'#ff648c';ctx.fillStyle=ctx.strokeStyle;const x=i*step+step/2;
      ctx.beginPath();ctx.moveTo(x,y(hi));ctx.lineTo(x,y(lo));ctx.stroke();ctx.fillRect(x-step*.25,Math.min(y(o),y(cl)),Math.max(2,step*.5),Math.max(1,Math.abs(y(o)-y(cl))));
    });
  }
  function render() { root.replaceChildren(...markets.map(card)); }
  window.addEventListener('jarvis:market-message', event => {
    const message = event.detail;
    if (!message || message.type !== 'market.radar') return;
    const data = message.data || {}, market = String(data.market || '').toUpperCase();
    if (!markets.includes(market)) return;
    latest.set(market,{...data,observedAt:message.observedAt || data.observedAt});
    render();
    const status = document.getElementById('radarStatus');
    status.textContent = stale(latest.get(market)) ? 'STALE SOURCE DATA' : 'RADAR FEED LIVE';
    status.dataset.tone = stale(latest.get(market)) ? 'warn' : 'good';
  });
  document.getElementById('radarZoomIn').addEventListener('click',()=>{zoom=Math.min(4,zoom*1.25);render();});
  document.getElementById('radarZoomOut').addEventListener('click',()=>{zoom=Math.max(.5,zoom/1.25);render();});
  document.getElementById('radarPanLeft').addEventListener('click',()=>{pan=Math.max(0,pan-5);render();});
  document.getElementById('radarPanRight').addEventListener('click',()=>{pan=Math.min(500,pan+5);render();});
  document.getElementById('radarWindowLabel').textContent='WINDOW: '+zoom.toFixed(2)+'×';
  render();
})();