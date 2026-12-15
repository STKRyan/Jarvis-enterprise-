(() => {
  const byId = id => document.getElementById(id);
  const tab = byId('discordTab');
  const panel = byId('discordCommandCenter');
  if (!tab || !panel) return;
  const status = byId('dccStatus');
  const guildSelect = byId('dccGuild');
  const channelSelect = byId('dccChannel');
  const transcriptSelect = byId('dccTranscriptChannel');

  function showStatus(message) { status.textContent = message; }
  async function request(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Request failed (' + response.status + ').');
      error.status = response.status;
      throw error;
    }
    return data;
  }
  function openPanel() {
    panel.hidden = false;
    loadGuilds();
    refreshStatus();
  }
  function closePanel() { panel.hidden = true; }
  tab.addEventListener('click', openPanel);
  byId('dccClose').addEventListener('click', closePanel);

  async function loadGuilds() {
    guildSelect.innerHTML = '<option value="">Loading servers…</option>';
    channelSelect.innerHTML = '<option value="">Select a server first</option>';
    transcriptSelect.innerHTML = '<option value="">Select a server first</option>';
    try {
      const data = await request('/api/discord/voice/guilds');
      guildSelect.innerHTML = '<option value="">Choose a Discord server</option>';
      for (const guild of data.guilds || []) {
        const option = document.createElement('option');
        option.value = guild.id;
        option.textContent = guild.name;
        guildSelect.appendChild(option);
      }
      if (!data.guilds?.length) showStatus('The bot is online but has no shared servers. Invite the existing bot to a server first.');
    } catch (error) {
      guildSelect.innerHTML = '<option value="">Server list unavailable</option>';
      showStatus(error.status === 403 || error.status === 401
        ? error.message + ' Ask the Jarvis owner to configure JARVIS_VOICE_CONTROL_OWNER_EMAILS for your local account.'
        : error.message);
    }
  }

  guildSelect.addEventListener('change', async () => {
    const guildId = guildSelect.value;
    channelSelect.innerHTML = '<option value="">Loading channels…</option>';
    transcriptSelect.innerHTML = '<option value="">Loading text channels…</option>';
    if (!guildId) { channelSelect.innerHTML = '<option value="">Select a server first</option>'; transcriptSelect.innerHTML = '<option value="">Select a server first</option>'; return; }
    try {
      const data = await request('/api/discord/voice/guilds/' + encodeURIComponent(guildId) + '/channels');
      channelSelect.innerHTML = '<option value="">Choose a voice destination</option>';
      transcriptSelect.innerHTML = '<option value="">Choose a transcript channel</option>'; 
      for (const channel of data.channels || []) {
        const option = document.createElement('option');
        option.value = channel.id;
        option.dataset.type = channel.type;
        option.textContent = (channel.type === 'voice' ? '🔊 ' : '# ') + channel.name + (channel.type === 'text' ? ' (text only)' : '');
        if (channel.type !== 'voice') option.disabled = true;
        channelSelect.appendChild(option);
        if (channel.type === 'text') {
          const textOption = document.createElement('option');
          textOption.value = channel.id;
          textOption.textContent = '# ' + channel.name;
          transcriptSelect.appendChild(textOption);
        }
      }
      if (!data.channels?.some(channel => channel.type === 'voice')) showStatus('No accessible voice channels were found in this server.');
    } catch (error) {
      channelSelect.innerHTML = '<option value="">Could not load channels</option>';
      transcriptSelect.innerHTML = '<option value="">Could not load text channels</option>'; 
      showStatus(error.message);
    }
  });

  async function refreshStatus() {
    try {
      const s = await request('/api/discord/voice/status');
      showStatus([
        'Bot: ' + (s.botTag || (s.connected ? 'Connected' : 'Offline')),
        'Gateway: ' + (s.connected ? 'ONLINE' : 'OFFLINE'),
        'Voice: ' + s.voiceState,
        'Server ID: ' + (s.guildId || '—'),
        'Channel ID: ' + (s.channelId || '—'),
        'Listening: ' + (s.listening ? 'active (consent required)' : 'off'),
        'Speech queue: ' + s.queuedSpeech
      ].join('\n'));
    } catch (error) { showStatus(error.message); }
  }

  byId('dccJoin').addEventListener('click', async () => {
    if (!guildSelect.value || !channelSelect.value || channelSelect.selectedOptions[0]?.dataset.type !== 'voice') {
      showStatus('Choose a Discord server and a voice channel first.');
      return;
    }
    byId('dccJoin').disabled = true;
    showStatus('Sending Jarvis to the selected voice channel…');
    try {
      const data = await request('/api/discord/voice/join', {
        method: 'POST', body: JSON.stringify({ guildId: guildSelect.value, channelId: channelSelect.value })
      });
      showStatus(data.message + '\n' + JSON.stringify(data.status, null, 2));
    } catch (error) { showStatus(error.message); }
    finally { byId('dccJoin').disabled = false; }
  });

  byId('dccListen').addEventListener('click', async () => {
    if (!guildSelect.value || !transcriptSelect.value) {
      showStatus('Choose the server and a text channel for transcript replies.');
      return;
    }
    try {
      const data = await request('/api/discord/voice/listen', {
        method: 'POST', body: JSON.stringify({ guildId: guildSelect.value, textChannelId: transcriptSelect.value })
      });
      showStatus(data.message + '\nEvery participant must opt in with !voice-consent in Discord before Jarvis processes speech.');
    } catch (error) { showStatus(error.message); }
  });

  byId('dccStopListen').addEventListener('click', async () => {
    try {
      const data = await request('/api/discord/voice/stop-listening', { method: 'POST', body: '{}' });
      showStatus(data.message);
    } catch (error) { showStatus(error.message); }
  });

  byId('dccLeave').addEventListener('click', async () => {
    try {
      const data = await request('/api/discord/voice/leave', { method: 'POST', body: '{}' });
      showStatus(data.message);
    } catch (error) { showStatus(error.message); }
  });

  byId('dccSpeak').addEventListener('click', async () => {
    const text = byId('dccSpeakText').value.trim();
    if (!text) { showStatus('Enter a short message for Jarvis to say.'); return; }
    try {
      const data = await request('/api/discord/voice/speak', { method: 'POST', body: JSON.stringify({ text }) });
      showStatus(data.message + ' Queue: ' + data.queueLength);
      byId('dccSpeakText').value = '';
    } catch (error) { showStatus(error.message); }
  });

  byId('dccRefresh').addEventListener('click', refreshStatus);
  let statusTimer = null;
  tab.addEventListener('click', () => {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = setInterval(() => { if (!panel.hidden) refreshStatus(); }, 15000);
  });
})();
