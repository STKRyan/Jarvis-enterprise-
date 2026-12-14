(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const clock = $('utc-clock');
  const status = $('system-status');
  const latency = $('latency');
  const feedState = $('feed-state');
  function updateClock(){ if(clock) clock.textContent = new Date().toISOString().replace('T',' ').replace('Z',' UTC'); }
  async function checkBackend(){
    const started = performance.now();
    try {
      const response = await fetch('/health', {cache:'no-store', credentials:'same-origin'});
      if(!response.ok) throw new Error('health endpoint returned ' + response.status);
      const data = await response.json();
      if(status) { status.textContent = data.status === 'online' ? 'ONLINE' : 'DEGRADED'; status.classList.toggle('text-cyan', data.status === 'online'); }
      if(latency) latency.textContent = Math.round(performance.now()-started) + 'ms';
      if(feedState) feedState.textContent = 'MARKET FEED UNVERIFIED';
    } catch (_) {
      if(status) status.textContent = 'OFFLINE';
      if(latency) latency.textContent = '—';
      if(feedState) feedState.textContent = 'BACKEND UNAVAILABLE';
    }
  }
  $('open-calls')?.addEventListener('click', () => {
    $('market-scanner')?.scrollIntoView({behavior:'smooth',block:'start'});
    $('brain-status').textContent = 'Initial calls require a connected, validated signal service.';
  });
  updateClock();
  checkBackend();
  setInterval(updateClock,1000);
  setInterval(checkBackend,15000);
})();
