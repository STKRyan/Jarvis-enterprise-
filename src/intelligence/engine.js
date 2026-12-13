"use strict";

/**
 * Jarvis nine-brain paper intelligence engine.
 * Pure deterministic evaluators: no exchange credentials, order placement, or live-money execution.
 */
const BRAIN_IDS = Object.freeze([
  "five_candle", "market_intelligence", "technical_analysis", "order_book",
  "initial_call", "hold", "scalp", "snipe_flip", "goats_veto"
]);
const clamp = (n, lo=0, hi=1) => Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : lo));
const mean = xs => xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : 0;
const direction = n => n > 0 ? "UP" : n < 0 ? "DOWN" : "NEUTRAL";
const abstain = (brain, reason, at) => ({ brain, action:"NO_CALL", direction:"NEUTRAL", confidence:0, reasons:[reason], timestamp:at });

function validateInput(x) {
  if (!x || !Array.isArray(x.candles) || x.candles.length < 5) throw new Error("At least five OHLCV candles are required");
  if (![5,15].includes(Number(x.timeframeMinutes))) throw new Error("timeframeMinutes must be 5 or 15");
  for (const c of x.candles) {
    for (const k of ["open","high","low","close"]) if (!Number.isFinite(Number(c[k]))) throw new Error("Invalid OHLC candle");
    if (Number(c.high) < Math.max(Number(c.open),Number(c.close)) || Number(c.low) > Math.min(Number(c.open),Number(c.close)) || Number(c.high) < Number(c.low)) throw new Error("Malformed OHLC candle");
  }
  return x;
}
function fiveCandle(x, at) {
  const cs=x.candles.slice(-5), first=cs[0], last=cs[4];
  const moves=cs.map(c=>(c.close-c.open)/Math.max(c.open,1e-12));
  const score=clamp(mean(moves)*80,-1,1);
  const higher=cs.slice(1).every((c,i)=>c.high>=cs[i].high && c.low>=cs[i].low);
  const lower=cs.slice(1).every((c,i)=>c.high<=cs[i].high && c.low<=cs[i].low);
  const range=Math.max(last.high-last.low,1e-12), body=Math.abs(last.close-last.open);
  const rejection=Math.max(last.high-Math.max(last.open,last.close),Math.min(last.open,last.close)-last.low)/range;
  const s=clamp(score+(higher?0.2:0)-(lower?0.2:0),-1,1);
  return {brain:"five_candle",action:Math.abs(s)>=0.2?"WATCH":"NO_CALL",direction:direction(s),confidence:clamp(Math.abs(s)*0.65+(body/range)*0.2+(rejection<0.25?0.1:0)),reasons:[higher?"higher-high/higher-low sequence":lower?"lower-high/lower-low sequence":"mixed structure", "five-candle momentum", rejection>=0.45?"long rejection wick":"no dominant rejection wick"],timestamp:at};
}
function marketIntel(x,at) {
  const cs=x.candles.slice(-20), returns=cs.slice(1).map((c,i)=>(c.close-cs[i].close)/Math.max(cs[i].close,1e-12));
  const trend=mean(returns), vol=Math.sqrt(mean(returns.map(v=>(v-mean(returns))**2)));
  const s=clamp(trend/(vol+1e-9)*0.08,-1,1);
  return {brain:"market_intelligence",action:Math.abs(s)>.18?"WATCH":"NO_CALL",direction:direction(s),confidence:clamp(Math.abs(s)*0.6),reasons:["recent realized-return trend","volatility-adjusted direction"],timestamp:at};
}
function technical(x,at) {
  const closes=x.candles.map(c=>Number(c.close)), diffs=closes.slice(1).map((v,i)=>v-closes[i]);
  const gains=diffs.slice(-14).filter(v=>v>0), losses=diffs.slice(-14).filter(v=>v<0).map(Math.abs);
  const ag=mean(gains), al=mean(losses), rsi=al===0?100:100-100/(1+ag/al);
  const fast=mean(closes.slice(-5)), slow=mean(closes.slice(-14));
  const s=clamp((fast-slow)/Math.max(Math.abs(slow)*0.002,1e-9),-1,1);
  return {brain:"technical_analysis",action:Math.abs(s)>.15?"WATCH":"NO_CALL",direction:direction(s),confidence:clamp(Math.abs(s)*0.55+(rsi>55||rsi<45?0.2:0)),metrics:{rsi,fastMA:fast,slowMA:slow},reasons:["moving-average structure", "RSI calculated from supplied candles"],timestamp:at};
}
function orderBook(x,at) {
  const bids=Array.isArray(x.orderBook?.bids)?x.orderBook.bids:[], asks=Array.isArray(x.orderBook?.asks)?x.orderBook.asks:[];
  const total=side=>side.reduce((s,l)=>s+Math.max(0,Number(l.size)||0),0);
  const b=total(bids), a=total(asks);
  if(!bids.length||!asks.length) return abstain("order_book","Order-book data unavailable",at);
  const imbalance=(b-a)/Math.max(b+a,1e-12);
  return {brain:"order_book",action:Math.abs(imbalance)>.12?"WATCH":"NO_CALL",direction:direction(imbalance),confidence:clamp(Math.abs(imbalance)),metrics:{bidDepth:b,askDepth:a,imbalance},reasons:["supplied bid/ask depth imbalance; not independently verified whale flow"],timestamp:at};
}
function consensus(brains,at) {
  const usable=brains.filter(b=>b.confidence>=0.35&&b.direction!=="NEUTRAL");
  if(usable.length<2) return abstain("initial_call","Insufficient independent brain agreement",at);
  const score=mean(usable.map(b=>(b.direction==="UP"?1:-1)*b.confidence));
  return {brain:"initial_call",action:Math.abs(score)>=0.35?"PAPER_SIGNAL":"NO_CALL",direction:direction(score),confidence:clamp(Math.abs(score)),reasons:[usable.length+" contributing brains", "consensus across independent modules"],timestamp:at};
}
function holdBrain(x,initial,at) {
  if(!x.openPosition) return abstain("hold","No open paper position",at);
  const adverse=initial.direction!=="NEUTRAL"&&initial.direction!==x.openPosition.direction;
  return {brain:"hold",action:adverse?"REVIEW_EXIT":"HOLD",direction:x.openPosition.direction,confidence:adverse?0.7:0.55,reasons:[adverse?"new evidence conflicts with open position":"no confirmed reversal in supplied evidence"],timestamp:at};
}
function scalpBrain(x,ta,at) {
  const c=x.candles.at(-1), prev=x.candles.at(-2), atr=mean(x.candles.slice(-14).map(v=>v.high-v.low));
  if(!c||!prev||!atr||!ta||ta.confidence<0.4) return abstain("scalp","Insufficient volatility or technical confirmation",at);
  const side=ta.direction, entry=Number(c.close), stop=side==="UP"?entry-atr:entry+atr, target=side==="UP"?entry+1.5*atr:entry-1.5*atr;
  return {brain:"scalp",action:"PAPER_SETUP",direction:side,confidence:clamp(ta.confidence*0.8),metrics:{entry,stop,target,atr,riskReward:1.5},reasons:["ATR-based paper setup; validate fees, slippage and venue rules before use"],timestamp:at};
}
function snipeFlip(x,initial,at) {
  if(initial.action==="NO_CALL"||initial.confidence<0.7) return abstain("snipe_flip","Initial consensus below snipe threshold",at);
  return {brain:"snipe_flip",action:"WATCH_ONLY",direction:initial.direction,confidence:initial.confidence*0.8,reasons:["high-confidence watch; no execution authority","flip requires a newly timestamped opposing evidence set"],timestamp:at};
}
function goatsVeto(x,brains,at) {
  const hard=[];
  if(x.killSwitch===true) hard.push("kill switch active");
  if(x.dataAgeMs>Number(x.maxDataAgeMs||5000)) hard.push("market data is stale");
  if(x.dailyLossLimitReached===true) hard.push("daily loss limit reached");
  if(hard.length) return {brain:"goats_veto",action:"VETO",direction:"NEUTRAL",confidence:1,reasons:hard,timestamp:at};
  const signal=brains.find(b=>b.brain==="initial_call");
  const votes=brains.filter(b=>["five_candle","market_intelligence","technical_analysis","order_book"].includes(b.brain)&&b.confidence>=0.45&&b.direction!=="NEUTRAL");
  const agrees=votes.filter(b=>b.direction===signal?.direction).length;
  const risk=Number(x.riskReward||signal?.metrics?.riskReward||0);
  if(!signal||signal.action==="NO_CALL"||votes.length<2||agrees<2||risk>0&&risk<1.2)
    return {brain:"goats_veto",action:"VETO",direction:"NEUTRAL",confidence:signal?.confidence||0,reasons:["insufficient independent agreement or unacceptable risk/reward"],timestamp:at};
  return {brain:"goats_veto",action:"APPROVE_PAPER_ONLY",direction:signal.direction,confidence:signal.confidence,reasons:["hard risk checks passed","independent evidence threshold passed","paper-only authority"],timestamp:at};
}
function evaluate(input) {
  const x=validateInput(input), at=new Date().toISOString();
  const five=fiveCandle(x,at), market=marketIntel(x,at), ta=technical(x,at), book=orderBook(x,at);
  const initial=consensus([five,market,ta,book],at), hold=holdBrain(x,initial,at), scalp=scalpBrain(x,ta,at), snipe=snipeFlip(x,initial,at);
  const prior=[five,market,ta,book,initial,hold,scalp,snipe];
  const veto=goatsVeto(x,prior,at);
  return {mode:"PAPER_ONLY",market:String(x.market||"UNKNOWN"),timeframeMinutes:Number(x.timeframeMinutes),timestamp:at,brains:[five,market,ta,book,initial,hold,scalp,snipe,veto],decision:veto.action==="APPROVE_PAPER_ONLY"?initial.direction:"NO_CALL"};
}
module.exports={BRAIN_IDS,evaluate,validateInput};
