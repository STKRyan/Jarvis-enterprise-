'use strict';

const express = require('express');
const auth = require('../services/auth/emailAuthService');

const router = express.Router();
const SESSION_COOKIE = auth.SESSION_COOKIE;
const ID_PATTERN = new RegExp('^[0-9]{17,20}

function readLocalSessionToken(req) {
  const cookies = String(req.headers.cookie || '').split(';').map(value => value.trim());
  const item = cookies.find(value => value.startsWith(SESSION_COOKIE + '='));
  if (!item) return null;
  try { return decodeURIComponent(item.slice(SESSION_COOKIE.length + 1)); } catch (_) { return null; }
}

function sameOrigin(req) {
  const origin = req.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get('host');
  } catch (_) {
    return false;
  }
}

async function requireVoiceOwner(req, res, next) {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Cross-origin command rejected.' });
  try {
    const user = await auth.authenticateSession(readLocalSessionToken(req));
    if (!user) return res.status(401).json({ error: 'Sign in with your Jarvis local account first.' });
    const owners = String(process.env.JARVIS_VOICE_CONTROL_OWNER_EMAILS || '')
      .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    if (!owners.length || !owners.includes(String(user.email || '').toLowerCase())) {
      return res.status(403).json({ error: 'This account is not authorized to operate the Discord bot.' });
    }
    req.voiceOwner = user;
    return next();
  } catch (error) {
    console.error('[discord-command-center] owner authentication failed:', String(error?.message || error).slice(0, 200));
    return res.status(503).json({ error: 'Could not verify your Jarvis session right now.' });
  }
}

function serviceFor(req, res) {
  const service = req.app.locals.discordVoice;
  if (!service) {
    res.status(503).json({ error: 'Discord voice service is not available.' });
    return null;
  }
  return service;
}

router.get('/api/discord/voice/status', requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (service) res.json(service.getVoiceStatus());
});

router.get('/api/discord/voice/guilds', requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  try { res.json({ guilds: await service.listAvailableGuilds() }); }
  catch (error) { res.status(503).json({ error: String(error.message || 'Could not list Discord servers.') }); }
});

router.get('/api/discord/voice/guilds/:guildId/channels', requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  if (!ID_PATTERN.test(req.params.guildId)) return res.status(400).json({ error: 'Invalid Discord server ID.' });
  try { res.json({ channels: await service.listAvailableChannels(req.params.guildId) }); }
  catch (error) { res.status(400).json({ error: String(error.message || 'Could not list Discord channels.') }); }
});

router.post('/api/discord/voice/join', express.json({ limit: '4kb' }), requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  const guildId = String(req.body?.guildId || '');
  const channelId = String(req.body?.channelId || '');
  if (!ID_PATTERN.test(guildId) || !ID_PATTERN.test(channelId)) {
    return res.status(400).json({ error: 'Choose a valid Discord server and voice channel.' });
  }
  try {
    const channel = await service.joinChannel(guildId, channelId);
    res.json({ success: true, message: 'Jarvis joined ' + channel.name + '.', status: service.getVoiceStatus() });
  } catch (error) {
    res.status(400).json({ error: String(error.message || 'Could not join the selected channel.') });
  }
});

router.post('/api/discord/voice/listen', express.json({ limit: '2kb' }), requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  const guildId = String(req.body?.guildId || '');
  const textChannelId = String(req.body?.textChannelId || '');
  if (!ID_PATTERN.test(guildId) || !ID_PATTERN.test(textChannelId)) {
    return res.status(400).json({ error: 'Choose the active server and a text channel for transcript replies.' });
  }
  try {
    await service.startListeningFromWebsite(guildId, textChannelId);
    res.json({ success: true, message: 'Voice conversation listening is active. Speakers must opt in with !voice-consent.', status: service.getVoiceStatus() });
  } catch (error) {
    res.status(400).json({ error: String(error.message || 'Could not start voice listening.') });
  }
});

router.post('/api/discord/voice/stop-listening', express.json({ limit: '1kb' }), requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  service.stopListening();
  res.json({ success: true, message: 'Voice listening stopped and all speaker consent cleared.', status: service.getVoiceStatus() });
});

router.post('/api/discord/voice/leave', express.json({ limit: '1kb' }), requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  service.leaveVoiceChannel();
  res.json({ success: true, message: 'Jarvis left the voice channel.', status: service.getVoiceStatus() });
});

router.post('/api/discord/voice/speak', express.json({ limit: '4kb' }), requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  try {
    const result = service.queueSpeech(req.body?.text);
    res.status(202).json({ success: true, message: 'Jarvis speech queued.', ...result });
  } catch (error) {
    res.status(400).json({ error: String(error.message || 'Could not queue speech.') });
  }
});

module.exports = router;
);

function readLocalSessionToken(req) {
  const cookies = String(req.headers.cookie || '').split(';').map(value => value.trim());
  const item = cookies.find(value => value.startsWith(SESSION_COOKIE + '='));
  if (!item) return null;
  try { return decodeURIComponent(item.slice(SESSION_COOKIE.length + 1)); } catch (_) { return null; }
}

function sameOrigin(req) {
  const origin = req.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get('host');
  } catch (_) {
    return false;
  }
}

async function requireVoiceOwner(req, res, next) {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Cross-origin command rejected.' });
  try {
    const user = await auth.authenticateSession(readLocalSessionToken(req));
    if (!user) return res.status(401).json({ error: 'Sign in with your Jarvis local account first.' });
    const owners = String(process.env.JARVIS_VOICE_CONTROL_OWNER_EMAILS || '')
      .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    if (!owners.length || !owners.includes(String(user.email || '').toLowerCase())) {
      return res.status(403).json({ error: 'This account is not authorized to operate the Discord bot.' });
    }
    req.voiceOwner = user;
    return next();
  } catch (error) {
    console.error('[discord-command-center] owner authentication failed:', String(error?.message || error).slice(0, 200));
    return res.status(503).json({ error: 'Could not verify your Jarvis session right now.' });
  }
}

function serviceFor(req, res) {
  const service = req.app.locals.discordVoice;
  if (!service) {
    res.status(503).json({ error: 'Discord voice service is not available.' });
    return null;
  }
  return service;
}

router.get('/api/discord/voice/status', requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (service) res.json(service.getVoiceStatus());
});

router.get('/api/discord/voice/guilds', requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  try { res.json({ guilds: await service.listAvailableGuilds() }); }
  catch (error) { res.status(503).json({ error: String(error.message || 'Could not list Discord servers.') }); }
});

router.get('/api/discord/voice/guilds/:guildId/channels', requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  if (!ID_PATTERN.test(req.params.guildId)) return res.status(400).json({ error: 'Invalid Discord server ID.' });
  try { res.json({ channels: await service.listAvailableChannels(req.params.guildId) }); }
  catch (error) { res.status(400).json({ error: String(error.message || 'Could not list Discord channels.') }); }
});

router.post('/api/discord/voice/join', express.json({ limit: '4kb' }), requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  const guildId = String(req.body?.guildId || '');
  const channelId = String(req.body?.channelId || '');
  if (!ID_PATTERN.test(guildId) || !ID_PATTERN.test(channelId)) {
    return res.status(400).json({ error: 'Choose a valid Discord server and voice channel.' });
  }
  try {
    const channel = await service.joinChannel(guildId, channelId);
    res.json({ success: true, message: 'Jarvis joined ' + channel.name + '.', status: service.getVoiceStatus() });
  } catch (error) {
    res.status(400).json({ error: String(error.message || 'Could not join the selected channel.') });
  }
});

router.post('/api/discord/voice/listen', express.json({ limit: '2kb' }), requireVoiceOwner, async (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  const guildId = String(req.body?.guildId || '');
  const textChannelId = String(req.body?.textChannelId || '');
  if (!ID_PATTERN.test(guildId) || !ID_PATTERN.test(textChannelId)) {
    return res.status(400).json({ error: 'Choose the active server and a text channel for transcript replies.' });
  }
  try {
    await service.startListeningFromWebsite(guildId, textChannelId);
    res.json({ success: true, message: 'Voice conversation listening is active. Speakers must opt in with !voice-consent.', status: service.getVoiceStatus() });
  } catch (error) {
    res.status(400).json({ error: String(error.message || 'Could not start voice listening.') });
  }
});

router.post('/api/discord/voice/stop-listening', express.json({ limit: '1kb' }), requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  service.stopListening();
  res.json({ success: true, message: 'Voice listening stopped and all speaker consent cleared.', status: service.getVoiceStatus() });
});

router.post('/api/discord/voice/leave', express.json({ limit: '1kb' }), requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  service.leaveVoiceChannel();
  res.json({ success: true, message: 'Jarvis left the voice channel.', status: service.getVoiceStatus() });
});

router.post('/api/discord/voice/speak', express.json({ limit: '4kb' }), requireVoiceOwner, (req, res) => {
  const service = serviceFor(req, res);
  if (!service) return;
  try {
    const result = service.queueSpeech(req.body?.text);
    res.status(202).json({ success: true, message: 'Jarvis speech queued.', ...result });
  } catch (error) {
    res.status(400).json({ error: String(error.message || 'Could not queue speech.') });
  }
});

module.exports = router;
