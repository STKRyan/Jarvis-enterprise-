'use strict';

// Discord voice announcements are deliberately downstream of the trading engine.
// The engine publishes already-adjudicated signals; this service never creates trades.
const { Client, GatewayIntentBits } = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
} = require('@discordjs/voice');
const { getAudioUrl } = require('google-tts-api');
const { EventEmitter } = require('node:events');

if (!process.env.FFMPEG_PATH) {
  try { process.env.FFMPEG_PATH = require('ffmpeg-static'); } catch (_) { /* system ffmpeg may be installed */ }
}

const SIGNAL_EVENT = 'signal';
const MAX_QUEUE = 20;
const MAX_SPEECH_CHARS = 240;
const DEDUPE_TTL_MS = 10 * 60 * 1000;

function numberOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toAnnouncement(signal) {
  if (!signal || typeof signal !== 'object') return null;
  const status = String(signal.status || signal.state || '').toLowerCase();
  const confirmed = signal.confirmed === true || ['confirmed', 'active', 'locked'].includes(status);
  const direction = String(signal.direction || signal.side || '').toUpperCase();
  if (!confirmed || !['UP', 'DOWN', 'LONG', 'SHORT'].includes(direction)) return null;

  const asset = String(signal.asset || signal.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const timeframe = Number(signal.timeframe ?? signal.timeframe_minutes);
  const confidence = numberOrNull(signal.confidence);
  if (!asset || ![5, 15].includes(timeframe) || confidence === null || confidence < 65) return null;

  const side = ['UP', 'LONG'].includes(direction) ? 'UP' : 'DOWN';
  const entry = numberOrNull(signal.entry);
  const confidenceText = Math.round(confidence);
  const entryText = entry === null ? '' : `, entry ${entry}`;
  const message = `Jarvis confirmed ${asset}, ${timeframe} minute, ${side}. Confidence ${confidenceText} percent${entryText}.`;
  return { message: message.slice(0, MAX_SPEECH_CHARS), key: String(signal.id || signal.signal_id || [asset, timeframe, side, signal.created_at || signal.timestamp || ''].join(':')) };
}

class DiscordVoiceService extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.connection = null;
    this.player = null;
    this.queue = [];
    this.seen = new Map();
    this.started = false;
    this.busy = false;
    this.signalHandler = signal => this.publishSignal(signal);
  }

  async start() {
    if (this.started) return true;
    const { DISCORD_BOT_TOKEN, DISCORD_GUILD_ID, DISCORD_VOICE_CHANNEL_ID } = process.env;
    if (!DISCORD_BOT_TOKEN || !DISCORD_GUILD_ID || !DISCORD_VOICE_CHANNEL_ID) {
      this.emit('disabled', 'Discord voice credentials/channel are not configured');
      return false;
    }

    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
    this.player = createAudioPlayer();
    this.player.on(AudioPlayerStatus.Idle, () => { this.busy = false; void this.playNext(); });
    this.player.on('error', error => {
      this.busy = false;
      this.emit('error', error);
      void this.playNext();
    });

    await this.client.login(DISCORD_BOT_TOKEN);
    await this.client.guilds.fetch(DISCORD_GUILD_ID);
    this.connection = joinVoiceChannel({
      channelId: DISCORD_VOICE_CHANNEL_ID,
      guildId: DISCORD_GUILD_ID,
      adapterCreator: this.client.guilds.cache.get(DISCORD_GUILD_ID).voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });
    this.connection.subscribe(this.player);
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(this.connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(this.connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch (_) {
        try { this.connection.destroy(); } catch (_) { /* already destroyed */ }
        this.connection = null;
        this.emit('disconnected');
      }
    });
    await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    this.started = true;
    this.emit('ready');
    return true;
  }

  publishSignal(signal) {
    const announcement = toAnnouncement(signal);
    if (!announcement) return false;
    const now = Date.now();
    for (const [key, timestamp] of this.seen) {
      if (now - timestamp > DEDUPE_TTL_MS) this.seen.delete(key);
    }
    if (this.seen.has(announcement.key)) return false;
    this.seen.set(announcement.key, now);
    if (this.queue.length >= MAX_QUEUE) this.queue.shift();
    this.queue.push(announcement.message);
    void this.playNext();
    return true;
  }

  attachSignalEngine(engine) {
    if (!engine || typeof engine.on !== 'function') {
      throw new TypeError('Signal engine must expose an EventEmitter-compatible on(event, listener) API');
    }
    engine.on(SIGNAL_EVENT, this.signalHandler);
    return () => engine.off?.(SIGNAL_EVENT, this.signalHandler);
  }

  async playNext() {
    if (this.busy || !this.player || !this.connection || !this.queue.length) return;
    const text = this.queue.shift();
    this.busy = true;
    try {
      const url = getAudioUrl(text, { lang: 'en', slow: false });
      const resource = createAudioResource(url, { inputType: StreamType.Arbitrary });
      this.player.play(resource);
    } catch (error) {
      this.busy = false;
      this.emit('error', error);
      void this.playNext();
    }
  }

  async stop() {
    this.queue.length = 0;
    this.player?.stop(true);
    this.connection?.destroy();
    this.connection = null;
    this.client?.destroy();
    this.client = null;
    this.started = false;
    this.busy = false;
  }
}

module.exports = { DiscordVoiceService, toAnnouncement };
