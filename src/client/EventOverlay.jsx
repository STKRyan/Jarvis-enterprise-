import React, { useEffect, useMemo, useRef, useState } from "react";

const MARKETS = ["BTC/USDT","ETH/USDT","SOL/USDT","BNB/USDT","XRP/USDT","AVAX/USDT","DOGE/USDT"];
const DEFAULT_PREFS = Object.fromEntries(MARKETS.map(m => [m,{ visual:true, voice:false }]));
const readPrefs = () => {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem("jarvis-alert-prefs") || "{}") }; }
  catch { return DEFAULT_PREFS; }
};
const styleByPriority = p => p === "CRITICAL" ? { borderColor:"#ff3158", color:"#ff3158" } :
  p === "HIGH" ? { borderColor:"#ffb347", color:"#ffb347" } : { borderColor:"#62ddff", color:"#62ddff" };

export default function EventOverlay() {
  const [prefs,setPrefs] = useState(readPrefs);
  const [events,setEvents] = useState([]);
  const [lastStatus,setLastStatus] = useState("CONNECTING");
  const [settingsOpen,setSettingsOpen] = useState(false);
  const [brainScores,setBrainScores] = useState([]);
  const prefsRef = useRef(prefs);
  const voicePriorityRef = useRef(0);
  useEffect(()=>{prefsRef.current=prefs;},[prefs]);
  const visibleEvents = useMemo(() => events.slice(0,4),[events]);

  useEffect(() => {
    localStorage.setItem("jarvis-alert-prefs",JSON.stringify(prefs));
  },[prefs]);

  useEffect(() => {
    let socket, retry, closed=false, delay=1000;
    const connect=()=>{
      if(closed) return;
      const protocol=location.protocol==="https:"?"wss:":"ws:";
      socket=new WebSocket(protocol+"//"+location.host+"/ws/events");
      socket.onopen=()=>{delay=1000;setLastStatus("CONNECTED");};
      socket.onmessage=e=>{
        let item; try{item=JSON.parse(e.data);}catch{return;}
        if(item.type!=="jarvis_event") return;
        const event=item.event;
        const rank={CRITICAL:4,HIGH:3,NORMAL:2,LOW:1};
        setEvents(current=>[...current,event].sort((a,b)=>(rank[b.priority]||0)-(rank[a.priority]||0)||Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,12));
        if (Array.isArray(event.brainScores) && event.brainScores.length) setBrainScores(event.brainScores);
        const pref=prefsRef.current[event.market] || {visual:true,voice:false};
        const incomingPriority=rank[event.priority]||0;
        if(pref.voice && "speechSynthesis" in window && incomingPriority>=voicePriorityRef.current) {
          try {
            window.speechSynthesis.cancel();
            voicePriorityRef.current=incomingPriority;
            const utterance=new SpeechSynthesisUtterance(event.title+". "+event.message);
            utterance.rate=1.05;
            utterance.onend=()=>{if(voicePriorityRef.current===incomingPriority)voicePriorityRef.current=0;};
            window.speechSynthesis.speak(utterance);
          } catch {}
        }
      };
      socket.onclose=()=>{if(!closed){setLastStatus("RECONNECTING");retry=setTimeout(connect,delay);delay=Math.min(delay*2,15000);}};
      socket.onerror=()=>setLastStatus("CONNECTION ERROR");
    };
    connect();
    return ()=>{closed=true;clearTimeout(retry);if(socket&&socket.readyState<WebSocket.CLOSING)socket.close();};
  },[prefs]);

  const update=(market,key,value)=>setPrefs(p=>({...p,[market]:{...(p[market]||{}),[key]:value}}));
  return <div className="jarvis-event-console" style={{position:"relative",zIndex:30,margin:"12px 16px",color:"#fff",fontFamily:"monospace"}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
      <strong style={{color:"#68deff"}}>EVENT & ALERT CONTROL</strong>
      <span style={{fontSize:11,color:"#9aa9bb"}}>EVENT STREAM: {lastStatus}</span>
      <button type="button" onClick={()=>setSettingsOpen(v=>!v)} style={btn}>ALERT SETTINGS</button>
    </div>
    {settingsOpen && <div style={{marginTop:10,padding:12,border:"1px solid #29465b",background:"#081321"}}>
      <p style={{marginBottom:8,color:"#9d4edd"}}>Per-market visual and voice alerts</p>
      {MARKETS.map(m=><div key={m} style={{display:"flex",gap:14,padding:"6px 0",borderBottom:"1px solid #1b2b3d",fontSize:12,alignItems:"center"}}>
        <b style={{width:90}}>{m}</b>
        <label><input type="checkbox" checked={prefs[m]?.visual??true} onChange={e=>update(m,"visual",e.target.checked)}/> Visuals</label>
        <label><input type="checkbox" checked={prefs[m]?.voice??false} onChange={e=>update(m,"voice",e.target.checked)}/> Voice</label>
      </div>)}
      <p style={{fontSize:11,color:"#91a0b4",marginTop:8}}>Voice is opt-in per market. Browser audio requires user permission/interaction.</p>
    </div>}
    {events[0]?.type==="RUG_PULL_WARNING" && <div role="alert" style={{position:"fixed",inset:0,zIndex:999,display:"flex",alignItems:"center",justifyContent:"center",background:"rgba(110,0,22,.36)",border:"8px solid rgba(255,35,75,.72)",pointerEvents:"none",textAlign:"center"}}><div style={{padding:24,background:"rgba(18,0,8,.96)",color:"#ff5270",fontSize:22,fontWeight:800,boxShadow:"0 0 50px rgba(255,0,50,.5)"}}>CRITICAL RISK WARNING<br/><span style={{fontSize:14}}>{events[0].message}</span></div></div>}
    {brainScores.length>0 && <div style={{marginTop:12,padding:12,border:"1px solid #29465b",background:"#07111d"}}>
      <strong style={{color:"#9d4edd",fontSize:12}}>EIGHT-BRAIN CONFIDENCE · LATEST EVALUATION</strong>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,marginTop:8}}>
        {brainScores.map(brain=><div key={brain.name} style={{fontSize:11}}><div style={{display:"flex",justifyContent:"space-between",gap:4}}><span>{brain.name}</span><b>{(Number(brain.confidence||0)*100).toFixed(0)}%</b></div><div style={{height:4,background:"#1b2b3d",marginTop:4}}><div style={{height:4,width:(Math.max(0,Math.min(1,Number(brain.confidence||0)))*100)+"%",background:brain.direction==="UP"?"#00c087":brain.direction==="DOWN"?"#ff5570":"#9d4edd"}}/></div><span style={{color:"#91a0b4"}}>{brain.direction}</span></div>)}
      </div>
    </div>}
    <div aria-live="polite" style={{display:"grid",gap:8,marginTop:10}}>
      {visibleEvents.map(event=>{
        const pref=prefs[event.market] || {visual:true};
        if(!pref.visual) return null;
        return <div key={event.id} className={event.priority==="CRITICAL"?"jarvis-alert-critical":event.priority==="HIGH"?"jarvis-alert-high":"jarvis-alert-normal"}
          style={{border:"1px solid",...styleByPriority(event.priority),padding:"10px 12px",background:"rgba(3,8,15,.94)",boxShadow:event.priority==="CRITICAL"?"0 0 24px rgba(255,49,88,.25)":"none"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:11}}><b>{event.type==="LIQUIDITY_SWEEP"?"🪙":event.type==="RUG_PULL_WARNING"?"⚠️":event.type==="WHALE_CASCADE"?"🐋":"◆"} {event.priority} · {event.title}</b><span>{event.market} {event.timeframe||""}</span></div>
          <div style={{fontSize:12,color:"#dce8f4",marginTop:4}}>{event.message}</div>
          {event.confidence!==null&&<div style={{fontSize:10,marginTop:5}}>Consensus confidence: {(event.confidence*100).toFixed(1)}%</div>}
        </div>;
      })}
    </div>
    <style>{`@keyframes jarvisPulse{0%,100%{opacity:1}50%{opacity:.72}} @keyframes jarvisSweep{0%{transform:translateY(-12px);opacity:0}25%{opacity:1}100%{transform:translateY(12px);opacity:.2}} .jarvis-alert-critical{animation:jarvisPulse .8s infinite} .jarvis-alert-normal{position:relative} .jarvis-alert-normal:after{content:"🪙  🪙  🪙";display:block;letter-spacing:12px;animation:jarvisSweep 1.2s ease-in-out infinite alternate;color:#f2c14e} @media(prefers-reduced-motion:reduce){.jarvis-alert-critical,.jarvis-alert-normal:after{animation:none}}`}</style>
  </div>;
}
const btn={background:"#101d2b",color:"#68deff",border:"1px solid #29465b",padding:"7px 10px",cursor:"pointer"};
