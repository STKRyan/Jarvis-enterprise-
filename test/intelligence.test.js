"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {BRAIN_IDS,evaluate}=require("../src/intelligence/engine");
const candles=Array.from({length:20},(_,i)=>({open:100+i,high:102+i,low:99+i,close:101.5+i,volume:1000}));
test("exposes nine independently named brains",()=>assert.equal(BRAIN_IDS.length,9));
test("evaluates 5m and 15m independently and remains paper-only",()=>{
 for(const timeframeMinutes of [5,15]){
  const result=evaluate({market:"BTC",timeframeMinutes,candles,orderBook:{bids:[{size:8}],asks:[{size:2}]},dataAgeMs:100, maxDataAgeMs:5000});
  assert.equal(result.mode,"PAPER_ONLY");
  assert.equal(result.timeframeMinutes,timeframeMinutes);
  assert.equal(result.brains.length,9);
  assert.equal(result.brains[8].brain,"goats_veto");
 }
});
test("kill switch vetoes every signal",()=>{
 const result=evaluate({market:"BTC",timeframeMinutes:5,candles,killSwitch:true});
 assert.equal(result.decision,"NO_CALL");
 assert.equal(result.brains[8].action,"VETO");
});
test("rejects unsupported timeframes and malformed candles",()=>{
 assert.throws(()=>evaluate({timeframeMinutes:1,candles}));
 assert.throws(()=>evaluate({timeframeMinutes:5,candles:candles.slice(0,4)}));
});
