'use strict';

const express = require('express');
const crypto = require('node:crypto');

const router = express.Router();
const sessions = new Map();
const MAX_SESSIONS = 1000;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_SCREEN_BYTES = 3 * 1024 * 1024;
const MAX_TURNS = 12;
const SESSION_COOKIE = 'jarvis_session';
const SESSION_SECRET = process.env.JARVIS_WEB_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

function sign(id) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(id).digest('hex');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function readSession(req, res) {
  const raw = String(req.headers.cookie || '').split(';').map(x => x.trim())
    .find(x => x.startsWith(SESSION_COOKIE + '='));
  const value = raw ? decodeURIComponent(raw.slice(SESSION_COOKIE.length + 1)) : '';
  const [id, signature] = value.split('.');
  if (id && signature && safeEqual(sign(id), signature) && sessions.has(id)) {
    const session = sessions.get(id);
    session.lastSeen = Date.now();
    return session;
  }
  const newId = crypto.randomBytes(24).toString('hex');
  const session = { id: newId, messages: [], lastSeen: Date.now(), requests: [] };
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
    if (oldest) sessions.delete(oldest[0]);
  }
  sessions.set(newId, session);
  res.cookie(SESSION_COOKIE, newId + '.' + sign(newId), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax', path: '/', maxAge: 8 * 60 * 60 * 1000,
  });
  return session;
}

function sameOrigin(req) {
  const origin = req.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === req.get('host'); } catch (_) { return false; }
}

function sessionGuard(req, res, next) {
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Cross-origin request rejected.' });
  req.jarvisSession = readSession(req, res);
  const now = Date.now();
  req.jarvisSession.requests = req.jarvisSession.requests.filter(t => now - t < 60_000);
  if (req.jarvisSession.requests.length >= 20) return res.status(429).json({ error: 'Please slow down and try again shortly.' });
  req.jarvisSession.requests.push(now);
  next();
}

function apiKey(res) {
  const key = process.env.OPENAI_API_KEY || process.env.JARVIS_OPENAI_API_KEY;
  if (!key) {
    res.status(503).json({ error: 'Voice and AI services are not configured yet. Add OPENAI_API_KEY to the website service.' });
    return null;
  }
  return key;
}

async function chatCompletion(key, session, userContent) {
  const messages = [
    { role: 'system', content: 'You are Jarvis, a concise voice and market-analysis assistant. Answer the user directly. Trading mode is paper-only. Never claim a live market feed, order book, screen, trade, or price is verified unless the provided context actually contains it. Do not execute trades. For market questions, distinguish observations from estimates and state when data is missing.' },
    ...session.messages.slice(-MAX_TURNS * 2),
    { role: 'user', content: userContent },
  ];
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.JARVIS_LLM_MODEL || 'gpt-4o-mini',
      messages,
      temperature: 0.4,
      max_tokens: 500,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || 'AI request failed (' + response.status + ').');
  const answer = String(data.choices?.[0]?.message?.content || '').trim();
  if (!answer) throw new Error('The AI service returned an empty response.');
  session.messages.push({ role: 'user', content: userContent }, { role: 'assistant', content: answer });
  session.messages = session.messages.slice(-MAX_TURNS * 2);
  return answer;
}

router.get('/api/assistant/session', (req, res) => {
  const session = readSession(req, res);
  res.json({ ready: true, session: session.id.slice(0, 8) });
});

router.post('/api/assistant/chat', express.json({ limit: '24kb' }), sessionGuard, async (req, res) => {
  const prompt = String(req.body?.message || '').trim();
  if (!prompt || prompt.length > 4000) return res.status(400).json({ error: 'Enter a message up to 4,000 characters.' });
  const key = apiKey(res);
  if (!key) return;
  try {
    const reply = await chatCompletion(key, req.jarvisSession, prompt);
    res.json({ reply });
  } catch (error) {
    console.error('[assistant-chat]', String(error.message || error).slice(0, 300));
    res.status(502).json({ error: 'Jarvis could not reach the AI service. Please try again.' });
  }
});

router.post('/api/assistant/voice', express.raw({
  type: ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav'],
  limit: MAX_AUDIO_BYTES,
}), sessionGuard, async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No microphone audio was received.' });
  const key = apiKey(res);
  if (!key) return;
  try {
    const audioType = String(req.get('content-type') || 'audio/webm').split(';')[0];
    const ext = audioType === 'audio/mp4' ? 'm4a' : audioType === 'audio/ogg' ? 'ogg'
      : audioType === 'audio/wav' || audioType === 'audio/x-wav' ? 'wav'
      : audioType === 'audio/mpeg' ? 'mp3' : 'webm';
    const form = new FormData();
    form.append('file', new Blob([req.body], { type: audioType }), 'jarvis-voice.' + ext);
    form.append('model', process.env.JARVIS_STT_MODEL || 'whisper-1');
    const stt = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: form,
      signal: AbortSignal.timeout(60_000),
    });
    const transcriptData = await stt.json().catch(() => ({}));
    if (!stt.ok) throw new Error(transcriptData.error?.message || 'Speech transcription failed.');
    const transcript = String(transcriptData.text || '').trim();
    if (!transcript) return res.status(422).json({ error: 'No speech was detected. Try speaking again.' });
    const reply = await chatCompletion(key, req.jarvisSession, transcript);
    const tts = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.JARVIS_TTS_MODEL || 'gpt-4o-mini-tts',
        voice: process.env.JARVIS_TTS_VOICE || 'onyx',
        input: reply.slice(0, 3500),
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!tts.ok) {
      const detail = await tts.text().catch(() => '');
      throw new Error(detail.slice(0, 250) || 'Speech synthesis failed.');
    }
    const audio = Buffer.from(await tts.arrayBuffer());
    res.json({ transcript, reply, audio: audio.toString('base64'), audioType: 'audio/mpeg' });
  } catch (error) {
    console.error('[assistant-voice]', String(error.message || error).slice(0, 300));
    res.status(502).json({ error: 'Voice processing failed. Check the AI service configuration and try again.' });
  }
});

router.post('/api/assistant/screen', express.raw({
  type: ['image/jpeg', 'image/png', 'image/webp'],
  limit: MAX_SCREEN_BYTES,
}), sessionGuard, async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No screen frame received.' });
  const key = apiKey(res);
  if (!key) return;
  const mime = String(req.get('content-type') || 'image/jpeg').split(';')[0];
  const prompt = String(req.get('x-screen-prompt') || 'Describe the visible interface and point out anything relevant to my question.').slice(0, 1000);
  try {
    const imageUrl = 'data:' + mime + ';base64,' + req.body.toString('base64');
    const reply = await chatCompletion(key, req.jarvisSession, [
      { type: 'text', text: 'Analyze this user-shared screen frame. ' + prompt },
      { type: 'image_url', image_url: { url: imageUrl, detail: 'low' } },
    ]);
    res.json({ reply });
  } catch (error) {
    console.error('[assistant-screen]', String(error.message || error).slice(0, 300));
    res.status(502).json({ error: 'Screen analysis failed. Please try again.' });
  }
});

module.exports = router;
