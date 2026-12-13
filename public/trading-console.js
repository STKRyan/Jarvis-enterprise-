(() => {
  const $ = id => document.getElementById(id);
  const target = { pct: 1 };
  const price = n => Number(n).toLocaleString(undefined,{maximumFractionDigits:8});
  const say = (message,bad=false) => { $("orderMessage").textContent=message; $("orderMessage").style.color=bad?"#ff5570":"#00d19a"; };
  const preview = () => {
    const entry=Number($("orderEntry").value), side=$("orderSide").value;
    if(!(entry>0)){ $("targetPreview").textContent="Enter a valid entry price."; return; }
    const tp=entry*(side==="LONG"?1+target.pct/100:1-target.pct/100);
    const sl=entry*(side==="LONG"?1-Number($("stopPercent").value)/100:1+Number($("stopPercent").value)/100);
    $("targetPreview").textContent="TP "+price(tp)+" · SL "+price(sl);
  };
  document.querySelectorAll(".targetPreset").forEach(b=>b.addEventListener("click",()=>{target.pct=Number(b.dataset.target);preview();}));
  ["orderEntry","orderSide","stopPercent"].forEach(id=>$(id).addEventListener("input",preview));
  $("manualMode").addEventListener("click",()=>{$("manualMode").classList.add("active");$("modeNotice").textContent="Manual paper orders enabled. Jarvis automation is locked pending a validated OHLCV adapter.";});
  $("submitPaperOrder").addEventListener("click",async()=>{
    const entry=Number($("orderEntry").value); if(!(entry>0)){say("Enter a valid positive entry price.",true);return;}
    const side=$("orderSide").value, amount=Number($("orderAmount").value), pct=target.pct/100, stop=Number($("stopPercent").value)/100;
    const body={market:$("orderMarket").value,timeframe:$("orderTimeframe").value,side,amount,entryPrice:entry,
      takeProfit:entry*(side==="LONG"?1+pct:1-pct),stopLoss:entry*(side==="LONG"?1-stop:1+stop),outcome:"OPEN"};
    try{const r=await fetch("/api/paper/trades",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(data.error||"Order rejected.");say("Paper order recorded · "+(data.id??"memory-only"));refreshPositions();}
    catch(e){say(e.message,true);}
  });
  async function refreshPositions(){
    try{const [p,h]=await Promise.all([fetch("/api/paper/trades?outcome=OPEN").then(r=>r.json()),fetch("/health").then(r=>r.json())]);
      const prices=(h.priceFeed&&h.priceFeed.prices)||{}, root=$("positionList");root.replaceChildren();
      if(!(p.trades||[]).length){root.textContent="No open paper positions.";return;}
      p.trades.forEach(t=>{const symbol=String(t.market).includes("/")?t.market:t.market+"/USDT",current=Number(prices[symbol]),entry=Number(t.entryPrice),amount=Number(t.amount),sign=t.side==="SHORT"?-1:1;
        const pnl=Number.isFinite(current)?amount*((current-entry)/entry)*sign:null,row=document.createElement("div");row.className="position-row";
        const title=document.createElement("b");title.textContent=t.market+" · "+t.side+" · "+t.timeframe;
        const detail=document.createElement("div");detail.textContent="Entry "+price(entry)+" · Current "+(Number.isFinite(current)?price(current):"waiting for feed");
        const levels=document.createElement("div");levels.textContent="Target "+(t.takeProfit?price(t.takeProfit):"—")+" · Stop "+(t.stopLoss?price(t.stopLoss):"—");
        const pnlEl=document.createElement("div");pnlEl.className=pnl===null?"muted":pnl>=0?"positive":"negative";pnlEl.textContent=pnl===null?"PnL unavailable":("Unrealized paper PnL "+(pnl>=0?"+":"")+"$"+pnl.toFixed(4));
        row.append(title,detail,levels,pnlEl);root.append(row);
      });
    }catch(e){$("positionList").textContent="Position tracker unavailable: "+e.message;}
  }
  async function prefill(){try{const h=await fetch("/health").then(r=>r.json()),v=h.priceFeed?.prices?.[$("orderMarket").value+"/USDT"];if(v){$("orderEntry").value=v;preview();}}catch{}}
  $("orderMarket").addEventListener("change",prefill);prefill();refreshPositions();setInterval(refreshPositions,5000);
  function feed(){const protocol=location.protocol==="https:"?"wss:":"ws:",socket=new WebSocket(protocol+"//"+location.host+"/ws/events");
    socket.onopen=()=>$("feedStatus").textContent="EVENT STREAM CONNECTED";
    socket.onmessage=e=>{let p;try{p=JSON.parse(e.data);}catch{return;}if(p.type!=="jarvis_event")return;const item=p.event,row=document.createElement("div");row.className="feed-row";
      const title=document.createElement("b");title.textContent="["+item.priority+"] "+item.title+" · "+item.market;
      const message=document.createElement("div");message.textContent=item.message||"";row.append(title,message);$("jarvisFeed").prepend(row);
      while($("jarvisFeed").children.length>30)$("jarvisFeed").lastChild.remove();
      if(["PAPER_SIGNAL","LIQUIDITY_SWEEP","WHALE_VOLUME_SPIKE","RUG_PULL_WARNING"].includes(item.type)){const call=document.createElement("div");call.className="feed-row";call.textContent=item.title+" · "+item.message;$("setupCallouts").prepend(call);while($("setupCallouts").children.length>6)$("setupCallouts").lastChild.remove();}
    };
    socket.onclose=()=>{$("feedStatus").textContent="RECONNECTING";setTimeout(feed,3000);};socket.onerror=()=>$("feedStatus").textContent="EVENT STREAM ERROR";
  }
  feed();
})();