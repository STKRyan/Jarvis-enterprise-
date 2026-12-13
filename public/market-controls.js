'use strict';
(() => {
  const marketInputs = Array.from(document.querySelectorAll('input[name="market"]'));
  const timeframeSelect = document.getElementById('timeframeSelect');
  const riskSelect = document.getElementById('riskLevelSelect');
  const riskStatus = document.getElementById('riskControlStatus');
  const selectedMarkets = () => marketInputs.filter(input => input.checked).map(input => input.value);
  function publishSelection() {
    const markets = selectedMarkets();
    if (!markets.length) { marketInputs[0].checked = true; }
    const active = selectedMarkets();
    const summary = document.getElementById('marketSummary');
    if (summary) summary.textContent = active.length > 2 ? active.slice(0,2).join(',') + ' +' + (active.length - 2) : active.join(',');
    const timeframe = timeframeSelect.value;
    const first = active[0] || 'BTC';
    const label = document.getElementById('marketLabel');
    if (label) label.textContent = first + (active.length > 1 ? ' +' + (active.length - 1) : '');
    window.dispatchEvent(new CustomEvent('jarvis:subscribe', {detail:{markets:active,timeframe}}));
  }
  marketInputs.forEach(input => input.addEventListener('change', publishSelection));
  timeframeSelect.addEventListener('change', publishSelection);
  riskSelect.addEventListener('change', async () => {
    riskStatus.textContent = 'VALIDATING RISK PROFILE…';
    riskStatus.dataset.tone = 'warn';
    try {
      const response = await fetch('/api/risk/profile', {
        method:'POST', credentials:'same-origin',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({level:riskSelect.value})
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.applied !== true) throw new Error(data.error || 'Authenticated risk service is not connected');
      riskStatus.textContent = 'RISK PROFILE: ' + riskSelect.value.toUpperCase() + ' · SERVER VERIFIED';
      riskStatus.dataset.tone = 'good';
    } catch (error) {
      riskStatus.textContent = 'NOT APPLIED · SERVER VALIDATION REQUIRED';
      riskStatus.title = error.message;
      riskStatus.dataset.tone = 'warn';
    }
  });
  document.querySelectorAll('.nav-tab').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('.nav-tab').forEach(x => x.classList.toggle('active', x === button));
    document.getElementById('dashboardView').hidden = button.dataset.view !== 'dashboardView';
    document.getElementById('radarView').hidden = button.dataset.view !== 'radarView';
  }));
  publishSelection();
})();