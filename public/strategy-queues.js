'use strict';
(() => {
  const STRATEGIES = ['snipe','scalp','flip','hold'];
  const labels = {snipe:'SNIPE',scalp:'SCALP',flip:'FLIP',hold:'HOLD'};
  const stats = Object.fromEntries(STRATEGIES.map(k => [k,{wins:0,losses:0,closedTrades:0,winRate:null}]));
  const signals = Object.fromEntries(STRATEGIES.map(k => [k,[]]));
  const css = `
  .strategy-queues{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 12px}
  .strategy-queue{min-width:0;background:rgba(7,15,27,.88);border:1px solid rgba(104,222,255,.17);border-radius:13px;padding:12px;overflow:hidden}
  .strategy-queue[data-strategy=snipe]{border-top:2px solid #ff648c}.strategy-queue[data-strategy=scalp]{border-top:2px solid #68deff}
  .strategy-queue[data-strategy=flip]{border-top:2px solid #a78bfa}.strategy-queue[data-strategy=hold]{border-top:2px solid #42e6bd}
  .strategy-queue-head{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:9px}
  .strategy-queue-title{font-weight:800;letter-spacing:.12em;font-size:11px}.strategy-queue-count{font-size:9px;color:#8da2b8}
  .strategy-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;padding:8px 0;border-top:1px solid #ffffff12;border-bottom:1px solid #ffffff12;margin-bottom:8px}
  .strategy-stats small{display:block;color:#8da2b8;font-size:8px;margin-bottom:3px}.strategy-stats strong{font-size:11px}
  .strategy-signal{padding:9px;margin:7px 0;border:1px solid #ffffff14;border-radius:8px;background:#ffffff05}
  .strategy-signal-top{display:flex;justify-content:space-between;gap:6px;font-size:9px;margin-bottom:6px}
  .strategy-signal-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;color:#8da2b8;font-size:9px}
  .strategy-signal-meta b{display:block;color:#e9f4ff;font-size:10px;margin-top:3px}
  .strategy-empty{font-size:9px;color:#8da2b8;padding:12px 4px;line-height:1.5}
  .strategy-risk{font-size:8px;color:#8da2b8;letter-spacing:.08em}
  @media(max-width:1050px){.strategy-queues{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media(max-width:560px){.strategy-queues{grid-template-columns:1fr}.strategy-queue{padding:10px}}
  `;
  function safeNumber(v){const n=Number(v);return Number.isFinite(n)?n.toLocaleString(undefined,{maximumFractionDigits:5}):'—';}
  function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=String(text);return node;}
  function renderCard(signal){
    const card=el('article','strategy-signal');
    const top=el('div','strategy-signal-top');
    top.append(el('b','',String(signal.direction||signal.side||'WAIT').toUpperCase()),el('span','strategy-risk',String(signal.status||'OBSERVING').toUpperCase()));
    const meta=el('div','strategy-signal-meta');
    [['ENTRY',signal.entryPrice],['STOP',signal.stopLoss],['TARGET',signal.takeProfit],['CONFIDENCE',signal.confidence==null?'—':safeNumber(signal.confidence)+'%']].forEach(([k,v])=>{const cell=el('div','',k);cell.append(el('b','',v==null?'—':safeNumber(v)));meta.append(cell);});
    card.append(top,meta);return card;
  }
  function render(){
    const root=document.getElementById('strategyQueues');if(!root)return;
    STRATEGIES.forEach(key=>{
      const queue=root.querySelector('[data-strategy="'+key+'"]');if(!queue)return;
      const count=queue.querySelector('.strategy-queue-count');count.textContent=signals[key].length+' ACTIVE';
      const s=stats[key];
      queue.querySelector('[data-stat=wins]').textContent=String(s.wins);
      queue.querySelector('[data-stat=losses]').textContent=String(s.losses);
      queue.querySelector('[data-stat=rate]').textContent=s.winRate==null?'—':safeNumber(s.winRate)+'%';
      const list=queue.querySelector('.strategy-signal-list');list.replaceChildren();
      if(!signals[key].length)list.append(el('div','strategy-empty','No verified signal in this queue. Waiting for this strategy’s own trigger.'));
      else signals[key].forEach(signal=>list.append(renderCard(signal)));
    });
  }
  function mount(){
    if(document.getElementById('strategyQueues'))return;
    const style=document.createElement('style');style.textContent=css;document.head.append(style);
    const root=el('section','strategy-queues');root.id='strategyQueues';
    STRATEGIES.forEach(key=>{
      const panel=el('article','strategy-queue');panel.dataset.strategy=key;
      const head=el('div','strategy-queue-head');head.append(el('span','strategy-queue-title',labels[key]),el('span','strategy-queue-count','0 ACTIVE'));
      const metrics=el('div','strategy-stats');
      [['WINS','wins'],['LOSSES','losses'],['WIN RATE','rate']].forEach(([label,key2])=>{const cell=el('div');cell.append(el('small','',label),el('strong','',key2==='rate'?'—':'0'));cell.querySelector('strong').dataset.stat=key2;metrics.append(cell);});
      const list=el('div','strategy-signal-list');
      panel.append(head,metrics,list);root.append(panel);
    });
    const anchor=document.querySelector('.workspace');anchor?.parentNode.insertBefore(root,anchor);
    render();
  }
  function handle(message){
    if(!message||typeof message!=='object')return;
    if(message.type==='strategy.signal'){
      const data=message.data||{},key=String(data.strategy||'').toLowerCase();
      if(!STRATEGIES.includes(key))return;
      const id=String(data.signalId||data.id||'');
      if(!id)return;
      signals[key]=[data,...signals[key].filter(x=>String(x.signalId||x.id)!==id)].slice(0,8);render();
    }
    if(message.type==='strategy.outcome'){
      const data=message.data||{},key=String(data.strategy||'').toLowerCase();
      if(!STRATEGIES.includes(key)||!['win','loss','void'].includes(String(data.outcome||'').toLowerCase()))return;
      const s=stats[key];if(data.persisted!==true)return;
      if(data.outcome==='win')s.wins++;if(data.outcome==='loss')s.losses++;
      s.closedTrades=s.wins+s.losses;s.winRate=s.closedTrades?100*s.wins/s.closedTrades:null;render();
    }
    if(message.type==='strategy.performance'){
      const rows=Array.isArray(message.data)?message.data:[];
      rows.forEach(row=>{const key=String(row.strategy_key||row.strategy||'').toLowerCase();if(!STRATEGIES.includes(key))return;
        stats[key]={wins:Number(row.wins)||0,losses:Number(row.losses)||0,closedTrades:Number(row.closed_trades)||0,winRate:row.win_rate_percent==null?null:Number(row.win_rate_percent)};});
      render();
    }
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
  window.JarvisStrategyQueues={handle};
})();
