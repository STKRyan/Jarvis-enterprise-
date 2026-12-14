'use strict';

// Discord voice announcements are deliberately downstream of the trading engine.
// The engine publishes already-adjudicated signals; this service never creates trades.
const { Client, GatewayIntentBits, ChannelType } = require('discord.js');
const {
  joinVoiceChannel,
  getVoiceConnection,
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
    this.messageHandler = message => { void this.handleCommand(message); };
  }

  async start() {
    if (this.started) return true;
    const { DISCORD_BOT_TOKEN, DISCORD_GUILD_ID, DISCORD_VOICE_CHANNEL_ID } = process.env;
    if (!DISCORD_BOT_TOKEN || !DISCORD_GUILD_ID) {
      this.emit('disabled', 'Discord bot token or guild ID is not configured');
      return false;
    }

    this.client = new Client({ intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.MessageContent,
    ] });
    this.client.on('messageCreate', this.messageHandler);
    this.player = createAudioPlayer();
    this.player.on(AudioPlayerStatus.Idle, () => { this.busy = false; void this.playNext(); });
    this.player.on('error', error => {
      this.busy = false;
      this.emit('error', error);
      void this.playNext();
    });

    await this.client.login(DISCORD_BOT_TOKEN);
    await this.client.guilds.fetch(DISCORD_GUILD_ID);
    this.started = true;
    if (DISCORD_VOICE_CHANNEL_ID) {
      await this.joinChannel(DISCORD_GUILD_ID, DISCORD_VOICE_CHANNEL_ID);
    }
    this.emit('ready');
    return true;
  }

  async joinChannel(guildId, channelId) {
    const guild = await this.client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);
    if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
      throw new Error('The requested channel is not a voice or stage channel');
    }
    const current = getVoiceConnection(guildId);
    if (current) current.destroy();
    this.connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });
    this.connection.subscribe(this.player);
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      const connection = this.connection;
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch (_) {
        try { connection.destroy(); } catch (_) { /* already destroyed */ }
        if (this.connection === connection) this.connection = null;
        this.emit('disconnected');
      }
    });
    await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    return channel;
  }

  async handleCommand(message) {
    if (!message || message.author?.bot || !message.guild) return;
    const [command, channelId] = String(message.content || '').trim().split(/\\s+/);
    if (!['!join', '!leave'].includes((command || '').toLowerCase())) return;
    if (message.guild.id !== process.env.DISCORD_GUILD_ID) return;

    try {
      if (command.toLowerCase() === '!join') {
        const requestedId = channelId || message.member?.voice?.channelId || process.env.DISCORD_VOICE_CHANNEL_ID;
        if (!requestedId) {
          await message.reply('Join a voice channel first, or use !join <voice-channel-id>.');
          return;
        }
        const channel = await this.joinChannel(message.guild.id, requestedId);
        await message.reply(`Joined voice channel: ${channel.name}`);
        return;
      }

      const connection = getVoiceConnection(message.guild.id);
      if (!connection) {
        await message.reply('I am not connected to a voice channel.');
        return;
      }
      connection.disconnect();
      this.connection = null;
      this.queue.length = 0;
      this.player?.stop(true);
      await message.reply('Disconnected from the voice channel.');
    } catch (error) {
      this.emit('error', error);
      await message.reply(`Voice command failed: ${error.message}`).catch(() => {});
    }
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
    const connection = this.connection || (this.client && process.env.DISCORD_GUILD_ID ? getVoiceConnection(process.env.DISCORD_GUILD_ID) : null);
    connection?.destroy();
    this.connection = null;
    this.client?.destroy();
    this.client = null;
    this.started = false;
    this.busy = false;
  }
}

module.exports = { DiscordVoiceService, toAnnouncement };
