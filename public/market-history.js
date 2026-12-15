(() => {
  "use strict";
  if (document.getElementById("jarvisHistoryLauncher")) return;

  const style = document.createElement("style");
  style.textContent = `
    #jarvisHistoryLauncher{position:fixed;left:14px;top:14px;z-index:1100;background:#08243a;border:1px solid #68deff;color:#dff8ff;padding:10px 14px;border-radius:8px;font:700 12px monospace;cursor:pointer;box-shadow:0 5px 24px #0008}
    #jarvisHistoryPanel{position:fixed;inset:62px 14px 14px;z-index:1099;display:none;overflow:auto;background:rgba(3,8,16,.98);border:1px solid rgba(104,222,255,.35);border-radius:14px;padding:16px;color:#fff;font:12px monospace;box-shadow:0 18px 60px #000b}
    #jarvisHistoryPanel.open{display:block}
    #jarvisHistoryPanel *{box-sizing:border-box}
    .jh-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
    .jh-title{font-size:18px;color:#68deff;font-weight:bold}
    .jh-controls{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
    .jh-controls select,.jh-controls button{background:#091827;border:1px solid #29465d;color:#fff;padding:9px;border-radius:6px}
    .jh-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin:12px 0}
    .jh-card{border:1px solid #1d4056;background:#071421;padding:11px;border-radius:8px;min-width:0}
    .jh-card b{display:block;color:#68deff;font-size:15px;margin-bottom:5px}
    .jh-card small,.jh-muted{color:#9bb0c5;line-height:1.5}
    #jhChart{width:100%;height:240px;background:#050d17;border:1px solid #1d4056;border-radius:8px;display:block}
    #jhStatus{margin:10px 0;color:#b9eaff;line-height:1.5}
    #jhTable{width:100%;border-collapse:collapse;margin-top:12px;font-size:11px}
    #jhTable th,#jhTable td{text-align:left;padding:8px;border-bottom:1px solid #1b3042}
    #jhTable th{color:#68deff;position:sticky;top:0;background:#071421}
    .jh-table-wrap{overflow:auto;max-height:300px}
    @media(max-width:700px){#jarvisHistoryLauncher{top:auto;bottom:14px;left:14px}#jarvisHistoryPanel{inset:12px 8px 64px;padding:11px}.jh-title{font-size:15px}#jhChart{height:190px}}
  `;
  document.head.appendChild(style);

  const launcher = document.createElement("button");
  launcher.id = "jarvisHistoryLauncher";
  launcher.textContent = "HISTORICAL DATA";
  launcher.type = "button";
  document.body.appendChild(launcher);

  const panel = document.createElement("section");
  panel.id = "jarvisHistoryPanel";
  panel.setAttribute("aria-label", "Historical market data");
  panel.innerHTML = `
    <div class="jh-head"><div><div class="jh-title">JARVIS MARKET HISTORY</div><div class="jh-muted">Kalshi + Polymarket historical probability records</div></div><button id="jhClose" class="jh-controls">CLOSE ✕</button></div>
    <div class="jh-controls"><label>Asset <select id="jhAsset"></select></label><label>Provider <select id="jhProvider"><option value="polymarket">Polymarket</option><option value="kalshi">Kalshi</option></select></label><label>Market / outcome <select id="jhMarket"><option value="">No imported markets</option></select></label><label>Resolution <select id="jhResolution"><option value="">Select resolution</option></select></label><button id="jhRefresh" type="button">REFRESH</button></div>
    <div id="jhStatus" role="status">Loading historical data status…</div>
    <div id="jhSummary" class="jh-grid"></div>
    <canvas id="jhChart" width="1200" height="240" aria-label="Historical probability chart"></canvas>
    <div class="jh-muted" style="margin-top:8px">Chart shows the latest stored observations for the selected asset and provider. Probability is expressed from 0% to 100%. Empty results mean data has not yet been imported for that selection.</div>
    <div class="jh-table-wrap"><table id="jhTable"><thead><tr><th>Observed (UTC)</th><th>Market</th><th>Probability</th><th>Interval</th></tr></thead><tbody id="jhRows"></tbody></table></div>
  `;
  document.body.appendChild(panel);

  const $ = id => document.getElementById(id);
  const assets = ["BTC","ETH","SOL","XRP","ZEC","HYPE","DOGE","BNB","GOLD","SILVER","OIL"];
  for (const asset of assets) {
    const option = document.createElement("option");
    option.value = asset; option.textContent = asset;
    $("jhAsset").appendChild(option);
  }
  function status(message) { $("jhStatus").textContent = message; }
  function card(title, value, detail) {
    const el = document.createElement("div"); el.className = "jh-card";
    const b = document.createElement("b"); b.textContent = value;
    const label = document.createElement("div"); label.textContent = title;
    const small = document.createElement("small"); small.textContent = detail || "";
    el.append(b, label, small); return el;
  }
  function draw(points) {
    const canvas = $("jhChart"), ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height, pad = 36;
    ctx.clearRect(0,0,w,h); ctx.strokeStyle = "#244158"; ctx.lineWidth = 1;
    for (let i=0;i<=4;i++) {
      const y=pad+(h-pad*2)*i/4; ctx.beginPath();ctx.moveTo(pad,y);ctx.lineTo(w-pad,y);ctx.stroke();
      ctx.fillStyle="#9bb0c5";ctx.font="14px monospace";ctx.fillText((100-i*25)+"%",4,y+4);
    }
    if (!points.length) {
      ctx.fillStyle="#9bb0c5";ctx.font="18px monospace";ctx.fillText("No imported observations for this selection",pad+10,h/2);return;
    }
    const values=points.map(p=>Math.max(0,Math.min(1,p.probability)));
    ctx.strokeStyle="#68deff";ctx.lineWidth=3;ctx.beginPath();
    values.forEach((v,i)=>{const x=pad+(w-pad*2)*(values.length===1?0:i/(values.length-1));const y=pad+(h-pad*2)*(1-v);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
    ctx.stroke();
  }
  async function loadSummary() {
    const response=await fetch("/api/market-history/summary",{cache:"no-store"});
    const data=await response.json(); if(!response.ok) throw new Error(data.error||"Could not load summary.");
    $("jhSummary").replaceChildren();
    if (!data.available) {
      $("jhSummary").append(card("Import status","NOT IMPORTED",data.message||"History tables are not available."));
      return;
    }
    if (!data.summary.length) $("jhSummary").append(card("Import status","NO RECORDS","Run the historical importer to populate the database."));
    for (const item of data.summary) {
      $("jhSummary").append(card(item.asset+" · "+item.provider,Number(item.rows).toLocaleString()+" rows","Latest: "+(item.latestObservation?new Date(item.latestObservation).toISOString():"—")));
    }
  }
  async function loadMarkets() {
    const asset=$("jhAsset").value,provider=$("jhProvider").value;
    status("Finding imported "+asset+" "+provider+" markets…");
    const response=await fetch("/api/market-history/markets?asset="+encodeURIComponent(asset)+"&provider="+encodeURIComponent(provider),{cache:"no-store"});
    const data=await response.json(); if(!response.ok) throw new Error(data.error||"Could not load market list.");
    const select=$("jhMarket"); select.replaceChildren();
    for(const market of (data.markets||[])){
      const option=document.createElement("option");
      option.value=JSON.stringify([market.marketId,market.tokenId||""]);
      option.textContent=[market.title,market.outcome].filter(Boolean).join(" · ").slice(0,180);
      option.title=market.title+" · "+market.outcome+" · "+market.rows+" rows";
      option.dataset.intervals=JSON.stringify(market.intervals||[]);
      select.appendChild(option);
    }
    if(!select.options.length){
      const option=document.createElement("option"); option.value=""; option.textContent="No imported markets"; select.appendChild(option);
      draw([]); $("jhRows").replaceChildren();
      status(data.message||"No history imported for this asset/provider yet.");
      return;
    }
    updateResolutions();
    await loadSeries();
  }
  function updateResolutions() {
    const selected=$("jhMarket").selectedOptions[0];
    let intervals=[];
    try { intervals=JSON.parse(selected?.dataset.intervals||"[]"); } catch (_) {}
    const resolution=$("jhResolution"); resolution.replaceChildren();
    for(const minutes of intervals){
      const option=document.createElement("option");
      option.value=String(minutes);
      option.textContent=minutes===0?"Exact / settlement tick":(minutes>=60?(minutes/60)+"h":minutes+"m");
      resolution.appendChild(option);
    }
    if(intervals.includes(180)) resolution.value="180";
    else if(intervals.includes(5)) resolution.value="5";
    else if(intervals.length) resolution.value=String(intervals[0]);
  }
  async function loadSeries() {
    const asset=$("jhAsset").value,provider=$("jhProvider").value;
    let selection;
    try { selection=JSON.parse($("jhMarket").value); } catch (_) { selection=null; }
    if(!Array.isArray(selection)||selection.length!==2){draw([]);return;}
    const marketId=selection[0],tokenId=selection[1];
    const intervalMinutes=$("jhResolution").value;
    if(intervalMinutes===""){draw([]);return;}
    status("Loading "+asset+" "+provider+" historical market…");
    const response=await fetch("/api/market-history/series?asset="+encodeURIComponent(asset)+"&provider="+encodeURIComponent(provider)+"&market_id="+encodeURIComponent(marketId)+"&token_id="+encodeURIComponent(tokenId)+"&interval_minutes="+encodeURIComponent(intervalMinutes)+"&limit=500",{cache:"no-store"});
    const data=await response.json(); if(!response.ok) throw new Error(data.error||"Could not load history.");
    draw(data.points||[]);
    $("jhRows").replaceChildren();
    for(const point of [...(data.points||[])].reverse().slice(0,100)){
      const tr=document.createElement("tr");
      const values=[point.observedAt?new Date(point.observedAt).toISOString().replace("T"," ").replace("Z",""):"—",point.title||point.marketId,(point.probability*100).toFixed(2)+"%",(point.intervalMinutes===0?"exact tick":point.intervalMinutes+"m")];
      for(const value of values){const td=document.createElement("td");td.textContent=String(value);tr.appendChild(td);}
      $("jhRows").appendChild(tr);
    }
    status(data.count?("Loaded "+data.count+" observations for "+asset+" from "+provider+"."):(data.message||"No history imported for this asset/provider yet."));
  }
  async function refresh() {
    try { await loadSummary(); await loadMarkets(); }
    catch(error){status(error.message);}
  }
  launcher.onclick=()=>{panel.classList.toggle("open");if(panel.classList.contains("open"))refresh();};
  $("jhClose").onclick=()=>panel.classList.remove("open");
  $("jhRefresh").onclick=refresh;
  $("jhAsset").onchange=refresh;
  $("jhProvider").onchange=refresh;
  $("jhMarket").onchange=()=>{updateResolutions();loadSeries();};
  $("jhResolution").onchange=loadSeries;
})();