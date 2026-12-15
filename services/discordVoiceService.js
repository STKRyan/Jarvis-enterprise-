'use strict';

// Discord voice announcements are deliberately downstream of the trading engine.
// The engine publishes already-adjudicated signals; this service never creates trades.
const {
  Client,
  GatewayIntentBits,
  ChannelType,
  PermissionFlagsBits,
} = require('discord.js');
const {
  joinVoiceChannel,
  getVoiceConnection,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  EndBehaviorType,
  entersState,
  StreamType,
} = require('@discordjs/voice');
const { OpusDecoder } = require('@discordjs/opus');
const { execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

if (!process.env.FFMPEG_PATH) {
  try { process.env.FFMPEG_PATH = require('ffmpeg-static'); } catch (_) { /* system ffmpeg may be installed */ }
}

const SIGNAL_EVENT = 'signal';
const MAX_QUEUE = 20;
const MAX_SPEECH_CHARS = 240;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const EXPECTED_APPLICATION_ID = '1581413296446378006';
const EXPECTED_VOICE_CHANNEL_ID = '1575642619349041244';
const SNOWFLAKE_PATTERN = /^\d{17,20}$/;
const MAX_UTTERANCE_BYTES = 48_000 * 2 * 2 * 15;
const MAX_TRANSCRIPTION_QUEUE = 4;
const MAX_TRANSCRIPT_CHARS = 1800;

function downsample48kStereoTo16kMono(pcm) {
  if (!Buffer.isBuffer(pcm) || pcm.length % 4 !== 0) {
    throw new TypeError('Discord input must be signed 16-bit little-endian stereo PCM.');
  }
  const frames = pcm.length / 4;
  const output = Buffer.alloc(Math.floor(frames / 3) * 2);
  let out = 0;
  for (let frame = 0; frame + 2 < frames; frame += 3) {
    let total = 0;
    for (let offset = 0; offset < 3; offset += 1) {
      const at = (frame + offset) * 4;
      total += pcm.readInt16LE(at) + pcm.readInt16LE(at + 2);
    }
    output.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(total / 6))), out);
    out += 2;
  }
  return output;
}

function pcmToWav(pcm, sampleRate = 48_000, channels = 2) {
  if (!Buffer.isBuffer(pcm) || pcm.length === 0 || pcm.length % (channels * 2) !== 0) {
    throw new TypeError('PCM audio must be non-empty signed 16-bit little-endian samples.');
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

let geminiClients = null;
let geminiClientsKey = null;
async function getGeminiClients() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured on the Discord voice worker.');
  if (!geminiClients || geminiClientsKey !== apiKey) {
    const { GoogleGenAI } = await import('@google/genai');
    geminiClients = {
      chat: new GoogleGenAI({ apiKey }),
      tts: new GoogleGenAI({ apiKey, apiVersion: 'v1beta' }),
    };
    geminiClientsKey = apiKey;
  }
  return geminiClients;
}

async function requestJarvisApi(route, payload) {
  const baseUrl = (process.env.JARVIS_MARKET_API_URL || 'https://jarvis-enterpris.onrender.com').replace(/\/+$/, '');
  const token = process.env.JARVIS_WORKER_SHARED_TOKEN || process.env.VOICE_SERVICE_TOKEN;
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(baseUrl + route, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Jarvis AI API returned HTTP ${response.status}`);
  return data;
}

function numberOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function marketScanToSignal(market, interval, now = Date.now()) {
  if (!market || typeof market !== 'object') return null;
  const timeframe = interval === '15m' ? 15 : interval === '5m' ? 5 : 0;
  const direction = String(market.call || '').toUpperCase();
  const asset = String(market.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const score = numberOrNull(market.score);
  const price = numberOrNull(market.price);
  const threshold = asset === 'BTC' ? 70 : 78;
  if (!timeframe || !asset || !['BUY', 'SELL'].includes(direction) ||
      score === null || score < threshold || score > 100 ||
      price === null || price <= 0 || market.source === 'unavailable') return null;
  const roundStart = Math.floor(now / (timeframe * 60_000)) * timeframe * 60_000;
  return {
    id: `market-scan-${asset}-${timeframe}-${roundStart}`,
    asset,
    timeframe,
    direction: direction === 'BUY' ? 'UP' : 'DOWN',
    status: 'confirmed',
    confirmed: true,
    confidence: score,
    entry: price,
    timestamp: new Date(now).toISOString(),
    paper_only: true,
    reason: String(market.reason || 'Five-candle market scan'),
    netReturnPct: numberOrNull(market.netReturnPct),
    volumeExpansion: numberOrNull(market.volumeExpansion),
  };
}

function safeErrorDetails(error) {
  const raw = error?.rawError && typeof error.rawError === 'object' ? error.rawError : {};
  return {
    name: error?.name || null,
    message: String(error?.message || 'Unknown error').slice(0, 500),
    discordCode: error?.code ?? raw.code ?? null,
    httpStatus: error?.status ?? error?.statusCode ?? error?.httpStatus ?? null,
    method: error?.method || null,
    path: typeof error?.url === 'string' ? error.url.replace(/[?].*$/, '') : null,
    apiMessage: typeof raw.message === 'string' ? raw.message.slice(0, 300) : null,
  };
}

function toAnnouncement(signal) {
  if (!signal || typeof signal !== 'object' || signal.paper_only !== true) return null;
  const status = String(signal.status || signal.state || '').toLowerCase();
  const confirmed = signal.confirmed === true || ['confirmed', 'active', 'locked'].includes(status);
  const direction = String(signal.direction || signal.side || '').toUpperCase();
  if (!confirmed || !['UP', 'DOWN', 'LONG', 'SHORT'].includes(direction)) return null;

  const asset = String(signal.asset || signal.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const timeframe = Number(signal.timeframe ?? signal.timeframe_minutes);
  const confidence = numberOrNull(signal.confidence);
  const timestamp = Date.parse(signal.timestamp || signal.created_at || '');
  const ageMs = Date.now() - timestamp;
  if (!asset || ![5, 15].includes(timeframe) || confidence === null || confidence < 60 || confidence > 100 ||
      !Number.isFinite(timestamp) || ageMs < -15_000 || ageMs > 120_000) return null;

  const side = ['UP', 'LONG'].includes(direction) ? 'UP' : 'DOWN';
  const entry = numberOrNull(signal.entry);
  const strengthText = Math.round(confidence);
  const entryText = entry === null ? '' : `, reference price ${entry}`;
  const move = numberOrNull(signal.netReturnPct);
  const volume = numberOrNull(signal.volumeExpansion);
  const scanDetail = move === null ? '' : `, five-candle move ${move.toFixed(2)} percent`;
  const volumeDetail = volume === null ? '' : `, volume ${volume.toFixed(2)} times baseline`;
  const reason = typeof signal.reason === 'string' ? ` ${signal.reason}` : '';
  const message = `Jarvis ${asset} ${timeframe}-minute market scan: ${side}, score ${strengthText} out of 100${entryText}${scanDetail}${volumeDetail}.${reason} Paper only.`;
  return { message: message.slice(0, MAX_SPEECH_CHARS), key: String(signal.id || signal.signal_id || [asset, timeframe, side, signal.timestamp || ''].join(':')), priority: asset === 'BTC' ? 10 : 0 };
}

class DiscordVoiceService extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.connection = null;
    this.activeGuildId = null;
    this.activeChannelId = null;
    this.player = null;
    this.queue = [];
    this.seen = new Map();
    this.started = false;
    this.busy = false;
    this.messageContentWarningLogged = false;
    this.currentAudioDir = null;
    this.listening = false;
    this.listenSession = 0;
    this.transcriptChannel = null;
    this.consentedUsers = new Map();
    this.audioStreams = new Map();
    this.transcriptionQueue = [];
    this.transcriptionTasks = new Map();
    this.userConversations = new Map();
    this.processingTranscription = false;
    this.joinInFlight = null;
    this.latestSignalContext = null;
    this.waitingForExistingSession = false;
    this.autoJoinEnabled = true;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.marketPollTimer = null;
    this.marketPollBusy = false;
    this.marketPollLastErrorAt = 0;
    this.signalHandler = signal => this.publishSignal(signal);
    this.messageHandler = message => { void this.handleCommand(message); };
    this.speakingHandler = userId => this.handleSpeaking(userId);
    this.voiceStateHandler = (oldState, newState) => {
      if (this.listening && oldState.channelId === this.activeChannelId &&
          newState.channelId !== this.activeChannelId) {
        this.withdrawConsent(oldState.id);
      }
      if (newState.id === this.client?.user?.id &&
          newState.channelId !== this.activeChannelId &&
          this.started && this.autoJoinEnabled) {
        this.waitingForExistingSession = false;
        this.scheduleReconnect();
      }
    };
  }

  logError(context, error, extra = {}) {
    const connection = this.connection;
    const record = {
      event: 'discord_voice_error',
      context,
      ...extra,
      discord: safeErrorDetails(error),
      voice: {
        status: connection?.state?.status || null,
        reason: connection?.state?.reason || null,
        channelId: connection?.joinConfig?.channelId || null,
        guildId: connection?.joinConfig?.guildId || null,
      },
      timestamp: new Date().toISOString(),
    };
    console.error('[discord-voice]', JSON.stringify(record));
  }

  validateSnowflake(value, name) {
    if (typeof value !== 'string' || !SNOWFLAKE_PATTERN.test(value)) {
      throw new Error(`${name} is missing or is not a valid Discord ID`);
    }
    return value;
  }

  async start() {
    if (this.started) return true;
    const { DISCORD_BOT_TOKEN, DISCORD_GUILD_ID, DISCORD_VOICE_CHANNEL_ID } = process.env;
    if (!DISCORD_BOT_TOKEN) {
      this.emit('disabled', 'DISCORD_BOT_TOKEN is not configured');
      return false;
    }

    try {
      this.validateSnowflake(DISCORD_GUILD_ID, 'DISCORD_GUILD_ID');
      this.validateSnowflake(DISCORD_VOICE_CHANNEL_ID, 'DISCORD_VOICE_CHANNEL_ID');
    } catch (error) {
      this.emit('disabled', error.message);
      this.logError('configuration_validation', error);
      return false;
    }

    this.client = new Client({ intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.MessageContent,
    ] });
    this.client.on('messageCreate', this.messageHandler);
    this.client.on('voiceStateUpdate', this.voiceStateHandler);
    this.client.on('error', error => this.logError('discord_client', error));
    this.player = createAudioPlayer();
    this.player.on(AudioPlayerStatus.Idle, () => {
      this.busy = false;
      this.removeCurrentAudio();
      void this.playNext();
    });
    this.player.on('error', error => {
      this.busy = false;
      this.removeCurrentAudio();
      this.logError('audio_player', error);
      this.emit('error', error);
      void this.playNext();
    });

    try {
      await this.client.login(DISCORD_BOT_TOKEN);
      const actualBotId = this.client.user?.id;
      if (actualBotId !== EXPECTED_APPLICATION_ID) {
        const error = new Error(`Authenticated bot identity mismatch: expected ${EXPECTED_APPLICATION_ID}, received ${actualBotId || 'unknown'}`);
        this.logError('identity_verification', error, { expectedApplicationId: EXPECTED_APPLICATION_ID, actualBotId: actualBotId || null });
        await this.stop();
        throw error;
      }

      const guild = await this.client.guilds.fetch(DISCORD_GUILD_ID);
      if (!guild || guild.id !== DISCORD_GUILD_ID) {
        throw new Error('Configured Discord guild could not be verified');
      }

      // Mention-based chat and text commands require Message Content Intent; verify it in the Developer Portal.

      // During Render rolling deploys, the old worker can briefly remain in voice.
      // A new instance must not create a second voice session for the same bot user.
      const cachedVoiceChannel = guild.voiceStates.cache.get(this.client.user.id)?.channelId || null;
      let existingVoiceChannel = cachedVoiceChannel;
      if (!existingVoiceChannel) {
        const botMember = await guild.members.fetch(this.client.user.id).catch(() => null);
        existingVoiceChannel = botMember?.voice?.channelId || null;
      }

      this.started = true;
      this.autoJoinEnabled = true;
      if (existingVoiceChannel) {
        this.waitingForExistingSession = true;
        console.warn('[discord-voice] Existing bot voice session detected; this instance will wait until it disconnects before taking ownership.');
        return true;
      }

      await this.joinChannel(DISCORD_GUILD_ID, DISCORD_VOICE_CHANNEL_ID);
      this.waitingForExistingSession = false;
      this.reconnectAttempts = 0;
      this.startMarketSignalPolling();
      this.emit('ready');
      return true;
    } catch (error) {
      this.logError('startup_or_auto_join', error, {
        expectedApplicationId: EXPECTED_APPLICATION_ID,
        actualBotId: this.client?.user?.id || null,
        configuredGuildId: DISCORD_GUILD_ID,
        configuredVoiceChannelId: DISCORD_VOICE_CHANNEL_ID,
      });
      this.scheduleReconnect();
      throw error;
    }
  }

  async joinChannel(guildId, channelId) {
    if (this.joinInFlight) return this.joinInFlight;
    this.joinInFlight = this.joinChannelOnce(guildId, channelId).finally(() => {
      this.joinInFlight = null;
    });
    return this.joinInFlight;
  }

  async joinChannelOnce(guildId, channelId) {
    this.validateSnowflake(guildId, 'requested guild ID');
    this.validateSnowflake(channelId, 'requested voice channel ID');
    if (!this.client?.user || this.client.user.id !== EXPECTED_APPLICATION_ID) {
      throw new Error('Discord bot is not connected or its identity has not been verified');
    }

    const guild = await this.client.guilds.fetch(guildId);
    if (!guild || guild.id !== guildId) throw new Error('Discord server could not be verified');
    const channel = await guild.channels.fetch(channelId);
    if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
      throw new Error('Select a voice or stage channel that the bot can access');
    }
    if (channel.guildId !== guildId) throw new Error('Selected channel does not belong to the selected server');

    const botMember = guild.members.me || await guild.members.fetch(this.client.user.id);
    const permissions = channel.permissionsFor(botMember);
    const required = [
      ['ViewChannel', PermissionFlagsBits.ViewChannel],
      ['Connect', PermissionFlagsBits.Connect],
      ['Speak', PermissionFlagsBits.Speak],
    ];
    const missing = permissions ? required.filter(([, flag]) => !permissions.has(flag)).map(([name]) => name) : required.map(([name]) => name);
    if (missing.length) throw new Error('Discord channel permissions missing for the bot: ' + missing.join(', '));

    const current = this.connection || getVoiceConnection(guildId);
    if (current && current.state.status !== VoiceConnectionStatus.Destroyed &&
        current.joinConfig?.guildId === guildId && current.joinConfig?.channelId === channelId) {
      this.connection = current;
      if (current.state.status !== VoiceConnectionStatus.Ready) await entersState(current, VoiceConnectionStatus.Ready, 15_000);
      current.subscribe(this.player);
      this.activeGuildId = guildId;
      this.activeChannelId = channelId;
      return channel;
    }

    this.stopListening();
    if (current && current.state.status !== VoiceConnectionStatus.Destroyed) current.destroy();
    // This bot identity can only occupy one voice channel at a time. Destroy any
    // prior guild connection before moving to the requested destination.
    for (const cachedGuild of this.client.guilds.cache.values()) {
      const existing = getVoiceConnection(cachedGuild.id);
      if (existing && existing !== current && existing.state.status !== VoiceConnectionStatus.Destroyed) existing.destroy();
    }

    this.connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    this.connection.subscribe(this.player);
    const activeConnection = this.connection;
    activeConnection.on('error', error => this.logError('voice_connection', error, { guildId, channelId }));
    activeConnection.on('stateChange', (oldState, newState) => {
      console.info('[discord-voice]', JSON.stringify({
        event: 'voice_connection_state_change',
        from: oldState.status,
        to: newState.status,
        guildId,
        channelId,
        timestamp: new Date().toISOString(),
      }));
    });
    activeConnection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.any([
          entersState(activeConnection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(activeConnection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch (error) {
        this.logError('voice_disconnected', error, { guildId, channelId });
        try { activeConnection.destroy(); } catch (_) { /* already destroyed */ }
        if (this.connection === activeConnection) this.connection = null;
        this.stopListening();
        this.emit('disconnected');
        this.scheduleReconnect();
      }
    });
    await entersState(activeConnection, VoiceConnectionStatus.Ready, 30_000);
    this.activeGuildId = guildId;
    this.activeChannelId = channelId;
    this.reconnectAttempts = 0;
    void this.playNext();
    return channel;
  }

  async listAvailableGuilds() {
    if (!this.client?.isReady()) throw new Error('Discord bot is not connected yet');
    return this.client.guilds.cache.map(guild => ({ id: guild.id, name: guild.name, icon: guild.iconURL?.({ size: 64 }) || null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listAvailableChannels(guildId) {
    this.validateSnowflake(guildId, 'server ID');
    if (!this.client?.isReady()) throw new Error('Discord bot is not connected yet');
    const guild = await this.client.guilds.fetch(guildId);
    const channels = await guild.channels.fetch();
    return [...channels.values()]
      .filter(channel => channel && [ChannelType.GuildVoice, ChannelType.GuildStageVoice, ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type))
      .map(channel => ({
        id: channel.id,
        name: channel.name,
        type: [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type) ? 'voice' : 'text',
        parentId: channel.parentId || null,
      }))
      .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  }

  async startListeningFromWebsite(guildId, textChannelId) {
    if (this.listening) throw new Error('Voice transcription is already active');
    if (!this.connection || this.connection.state.status !== VoiceConnectionStatus.Ready) {
      throw new Error('Jarvis must join a voice channel before listening');
    }
    if (this.activeGuildId !== guildId) throw new Error('The selected server is not the server Jarvis is currently connected to');
    if (!process.env.GEMINI_API_KEY?.trim() && !process.env.JARVIS_WORKER_SHARED_TOKEN?.trim() && !process.env.VOICE_SERVICE_TOKEN?.trim()) {
      throw new Error('Voice conversation requires the configured Jarvis AI speech service');
    }
    const guild = await this.client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(textChannelId);
    if (!channel || channel.guildId !== guildId || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
      throw new Error('Choose a text channel in the currently selected server for transcript replies');
    }
    const botMember = guild.members.me || await guild.members.fetch(this.client.user.id);
    const permissions = channel.permissionsFor(botMember);
    if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions?.has(PermissionFlagsBits.SendMessages)) {
      throw new Error('The bot needs View Channel and Send Messages in the transcript channel');
    }
    const receiver = this.connection.receiver;
    if (!receiver?.speaking) throw new Error('Discord voice receiver is unavailable');
    this.transcriptChannel = channel;
    this.listening = true;
    this.listenSession += 1;
    this.consentedUsers.clear();
    receiver.speaking.on('start', this.speakingHandler);
    return true;
  }

  leaveVoiceChannel() {
    this.autoJoinEnabled = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopListening();
    const connection = this.connection;
    this.connection = null;
    this.activeGuildId = null;
    this.activeChannelId = null;
    if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
    return true;
  }

  queueSpeech(message) {
    const text = String(message || '').trim();
    if (!text || text.length > MAX_SPEECH_CHARS) throw new Error('Speech text must be between 1 and ' + MAX_SPEECH_CHARS + ' characters');
    if (!this.connection || this.connection.state.status !== VoiceConnectionStatus.Ready) throw new Error('Jarvis must join a voice channel before speaking');
    if (this.queue.length >= MAX_QUEUE) throw new Error('Jarvis speech queue is full; try again shortly');
    this.queue.push(text);
    void this.playNext();
    return { queued: true, queueLength: this.queue.length };
  }

  getVoiceStatus() {
    return {
      connected: Boolean(this.client?.isReady()),
      botTag: this.client?.user?.tag || null,
      voiceState: this.connection?.state?.status || 'disconnected',
      guildId: this.connection?.joinConfig?.guildId || this.activeGuildId || null,
      channelId: this.connection?.joinConfig?.channelId || this.activeChannelId || null,
      listening: this.listening,
      queuedSpeech: this.queue.length,
    };
  }

  startMarketSignalPolling() {
    if (this.marketPollTimer) return;
    void this.pollMarketSignals();
    this.marketPollTimer = setInterval(() => { void this.pollMarketSignals(); }, 30_000);
    this.marketPollTimer.unref?.();
  }

  async pollMarketSignals() {
    if (this.marketPollBusy || !this.started) return;
    this.marketPollBusy = true;
    const baseUrl = (process.env.JARVIS_MARKET_API_URL || 'https://jarvis-enterpris.onrender.com').replace(/\/+$/, '');
    try {
      for (const interval of ['5m', '15m']) {
        const response = await fetch(`${baseUrl}/api/market/scan?interval=${interval}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) throw new Error(`Market scan ${interval} returned HTTP ${response.status}`);
        const payload = await response.json();
        const markets = Array.isArray(payload?.markets) ? payload.markets : [];
        for (const market of markets) {
          const signal = marketScanToSignal(market, interval);
          if (signal) this.publishSignal(signal);
        }
      }
    } catch (error) {
      if (Date.now() - this.marketPollLastErrorAt > 60_000) {
        this.marketPollLastErrorAt = Date.now();
        this.logError('market_signal_poll', error, { apiBase: baseUrl });
      }
    } finally {
      this.marketPollBusy = false;
    }
  }

  recoverFromVoiceError(error) {
    this.logError('voice_transport_recovery', error);
    this.stopListening();
    const failedConnection = this.connection;
    this.connection = null;
    if (failedConnection) {
      try { failedConnection.destroy(); } catch (destroyError) {
        this.logError('voice_transport_destroy', destroyError);
      }
    }
    this.busy = false;
    this.player?.stop(true);
    this.removeCurrentAudio();
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (!this.started || !this.autoJoinEnabled || this.reconnectTimer) return;
    const delayMs = Math.min(60_000, 5_000 * (2 ** this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 4);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (!this.started || !this.autoJoinEnabled) return;
      try {
        await this.joinChannel(this.activeGuildId || process.env.DISCORD_GUILD_ID, this.activeChannelId || process.env.DISCORD_VOICE_CHANNEL_ID);
        this.waitingForExistingSession = false;
        this.reconnectAttempts = 0;
        this.startMarketSignalPolling();
        void this.playNext();
        console.info('[discord-voice] Reconnected to the configured voice channel.');
      } catch (error) {
        this.logError('voice_reconnect', error);
        this.scheduleReconnect();
      }
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  async handleCommand(message) {
    if (this.waitingForExistingSession) return;
    if (!message || message.author?.bot || !message.guild) return;
    if (!this.client?.guilds?.cache?.has(message.guild.id)) return;
    if (!message.content) {
      if (!this.messageContentWarningLogged) {
        this.messageContentWarningLogged = true;
        console.warn('[discord-voice] Empty message content received. Enable Message Content Intent in Developer Portal > Application > Bot > Privileged Gateway Intents.');
      }
      return;
    }

    const content = String(message.content).trim();
    const [command] = content.split(/\s+/);
    const normalizedCommand = (command || '').toLowerCase();
    const isAskCommand = /^!ask(?:\s|$)/i.test(content);
    const isMention = Boolean(this.client?.user?.id && message.mentions?.users?.has(this.client.user.id));
    let isReplyToJarvis = false;
    if (message.reference?.messageId) {
      const referenced = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
      isReplyToJarvis = Boolean(referenced?.author?.id && referenced.author.id === this.client?.user?.id);
    }

    if (isAskCommand || isMention || isReplyToJarvis) {
      const prompt = content
        .replace(new RegExp('<@!?' + this.client.user.id + '>', 'g'), '')
        .replace(/^!ask(?:\s+|$)/i, '')
        .trim() || 'Hello Jarvis. What can you help me with?';
      try {
        const reply = await this.generateVoiceReply(message.author.id, prompt);
        await message.reply({
          content: reply || 'Jarvis could not generate a response. Check the Gemini API key on the Discord voice worker.',
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        this.logError('text_conversation', error, { userId: message.author.id });
        await message.reply('Jarvis is online, but its AI response service is not configured or is temporarily unavailable.').catch(() => {});
      }
      return;
    }

    if (normalizedCommand === '!help') {
      await message.reply([
        '**Jarvis commands**',
        '`!status` — connection and AI readiness.',
        '`!voice-test` — test spoken output.',
        '`!listen` — moderator starts consent-based voice conversation.',
        '`!voice-consent` — opt in while connected to the voice channel.',
        '`!voice-withdraw` — stop processing your speech.',
        '`!stop-listening` — moderator stops the session.',
        '`!ask your question` or mention Jarvis — text conversation.',
        'Confirmed 5m and 15m paper signals are announced when the market feed is available.',
      ].join('\\n'), { allowedMentions: { parse: [] } });
      return;
    }

    if (!['!join', '!leave', '!listen', '!stop-listening', '!voice-consent', '!voice-withdraw', '!voice-test', '!status'].includes(normalizedCommand)) return;

    try {
      if (normalizedCommand === '!status') {
        await message.reply([
          'Jarvis Discord status:',
          `Voice connection: ${this.connection?.state?.status || 'offline'}`,
          `Listening: ${this.listening ? 'yes' : 'no'}`,
          `AI speech: ${process.env.GEMINI_API_KEY ? 'direct Gemini configured' : (process.env.JARVIS_WORKER_SHARED_TOKEN || process.env.VOICE_SERVICE_TOKEN) ? 'remote Jarvis API configured' : 'missing AI key/token'}`,
          `Queued announcements: ${this.queue.length}`,
          `Voice channel: ${process.env.DISCORD_VOICE_CHANNEL_ID || 'not configured'}`,
          'Voice conversation: moderator runs !listen, each speaker runs !voice-consent, then speaks.',
          'Text conversation: mention Jarvis or use !ask your question.',
        ].join('\n'));
        return;
      }

      if (normalizedCommand === '!voice-test') {
        if (this.connection?.state?.status !== VoiceConnectionStatus.Ready) {
          await message.reply('Jarvis is not connected to voice yet.').catch(() => {});
          return;
        }
        if (!process.env.GEMINI_API_KEY && !process.env.JARVIS_WORKER_SHARED_TOKEN && !process.env.VOICE_SERVICE_TOKEN) {
          await message.reply('Voice output needs GEMINI_API_KEY or VOICE_SERVICE_TOKEN linked to the Jarvis AI web service.').catch(() => {});
          return;
        }
        if (this.queue.length >= MAX_QUEUE) this.queue.shift();
        this.queue.unshift('Jarvis voice test. I am connected and ready to talk.');
        void this.playNext();
        await message.reply('Voice test queued. You should hear Jarvis in the configured voice channel.');
        return;
      }

      if (normalizedCommand === '!join') {
        this.autoJoinEnabled = true;
        const channel = await this.joinChannel(
          process.env.DISCORD_GUILD_ID,
          process.env.DISCORD_VOICE_CHANNEL_ID
        );
        await message.reply(`Joined configured voice channel: ${channel.name}`);
        return;
      }

      if (normalizedCommand === '!listen') {
        if (!message.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) {
          await message.reply('Only a server moderator with Manage Server permission can start voice transcription.');
          return;
        }
        await this.startListening(message);
        return;
      }

      if (normalizedCommand === '!stop-listening') {
        this.stopListening();
        await message.reply('Voice transcription stopped. All speaker consent has been cleared.');
        return;
      }

      if (normalizedCommand === '!voice-consent') {
        if (!this.listening) {
          await message.reply('Transcription is not active. Ask a moderator to start it with !listen.');
          return;
        }
        if (message.member?.voice?.channelId !== this.activeChannelId) {
          await message.reply('Join the configured voice channel before opting in.');
          return;
        }
        this.consentedUsers.set(message.author.id, message.member.displayName || message.author.username);
        await message.reply('You opted in to voice transcription. Your speech will be transcribed and Jarvis will answer aloud. Use !voice-withdraw at any time to opt out.');
        return;
      }

      if (normalizedCommand === '!voice-withdraw') {
        this.withdrawConsent(message.author.id);
        await message.reply('Your voice transcription consent has been withdrawn.');
        return;
      }

      const connection = getVoiceConnection(message.guild.id);
      if (!connection) {
        await message.reply('I am not connected to a voice channel.');
        return;
      }
      this.autoJoinEnabled = false;
      this.stopListening();
      connection.disconnect();
      this.connection = null;
      this.activeGuildId = null;
      this.activeChannelId = null;
      this.queue.length = 0;
      this.player?.stop(true);
      await message.reply('Disconnected from the voice channel.');
    } catch (error) {
      this.logError('text_command', error, {
        guildId: message.guild.id,
        channelId: process.env.DISCORD_VOICE_CHANNEL_ID || null,
        command: normalizedCommand,
      });
      this.emit('error', error);
      await message.reply(`Voice command failed: ${error.message}`).catch(() => {});
    }
  }
  async startListening(message) {
    if (this.listening) {
      await message.reply('Voice transcription is already active.');
      return;
    }
    if (this.connection?.state?.status !== VoiceConnectionStatus.Ready) {
      await message.reply('Join the configured voice channel with !join before starting transcription.');
      return;
    }
    if (message.member?.voice?.channelId !== this.activeChannelId) {
      await message.reply('Join the configured voice channel before starting transcription.');
      return;
    }

    if (!process.env.GEMINI_API_KEY?.trim() && !process.env.JARVIS_WORKER_SHARED_TOKEN?.trim() && !process.env.VOICE_SERVICE_TOKEN?.trim()) {
      throw new Error('Voice conversation requires GEMINI_API_KEY or JARVIS_WORKER_SHARED_TOKEN matching the Jarvis AI web service.');
    }
    const receiver = this.connection.receiver;
    if (!receiver?.speaking) throw new Error('Discord voice receiver is unavailable');

    await message.reply('Voice transcription is active. No audio is processed until a participant types !voice-consent while connected to the voice channel. Transcripts will appear here; use !stop-listening to stop.');
    this.transcriptChannel = message.channel;
    this.listening = true;
    this.listenSession += 1;
    this.consentedUsers.clear();
    receiver.speaking.on('start', this.speakingHandler);
  }

  handleSpeaking(userId) {
    if (!this.listening || !this.consentedUsers.has(userId) || this.audioStreams.has(userId)) return;

    const stream = this.connection?.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 },
    });
    if (!stream) return;

    const decoder = new OpusDecoder(48_000, 2);
    const chunks = [];
    const session = this.listenSession;
    let bytes = 0;
    let truncated = false;
    let finalized = false;
    this.audioStreams.set(userId, stream);

    const finish = () => {
      if (finalized) return;
      finalized = true;
      if (this.audioStreams.get(userId) === stream) this.audioStreams.delete(userId);
      if (!truncated && bytes > 0 && this.listening && session === this.listenSession && this.consentedUsers.has(userId)) {
        this.enqueueTranscription({
          pcm: Buffer.concat(chunks, bytes),
          userId,
          displayName: this.consentedUsers.get(userId),
          session,
        });
      }
    };

    stream.on('data', packet => {
      try {
        const pcm = decoder.decode(packet);
        if (bytes + pcm.length > MAX_UTTERANCE_BYTES) {
          truncated = true;
          console.warn('[discord-voice] Discarded an utterance exceeding the 15-second transcription limit.');
          stream.destroy();
          return;
        }
        chunks.push(pcm);
        bytes += pcm.length;
      } catch (error) {
        this.logError('voice_opus_decode', error, { userId });
        stream.destroy();
      }
    });
    stream.on('error', error => this.logError('voice_receive_stream', error, { userId }));
    stream.on('end', finish);
    stream.on('close', finish);
  }

  enqueueExternalPcm(userId, pcm) {
    if (!this.listening || !this.transcriptChannel) {
      return { accepted: false, reason: 'transcription_not_active' };
    }
    if (typeof userId !== 'string' || !SNOWFLAKE_PATTERN.test(userId)) {
      return { accepted: false, reason: 'invalid_discord_user_id' };
    }
    if (!this.consentedUsers.has(userId)) {
      return { accepted: false, reason: 'speaker_consent_required' };
    }
    if (!Buffer.isBuffer(pcm) || pcm.length === 0 || pcm.length > MAX_UTTERANCE_BYTES || pcm.length % 4 !== 0) {
      return { accepted: false, reason: 'invalid_pcm_payload' };
    }
    if (this.transcriptionQueue.length >= MAX_TRANSCRIPTION_QUEUE) {
      return { accepted: false, reason: 'transcription_queue_full' };
    }

    this.enqueueTranscription({
      pcm,
      userId,
      displayName: this.consentedUsers.get(userId),
      session: this.listenSession,
    });
    return { accepted: true, reason: 'queued' };
  }

  enqueueTranscription(utterance) {
    if (this.transcriptionQueue.length >= MAX_TRANSCRIPTION_QUEUE) {
      console.warn('[discord-voice] Transcription queue is full; discarded one utterance.');
      return false;
    }
    this.transcriptionQueue.push(utterance);
    void this.processTranscriptionQueue();
    return true;
  }

  async processTranscriptionQueue() {
    if (this.processingTranscription) return;
    this.processingTranscription = true;
    try {
      while (this.transcriptionQueue.length) {
        const utterance = this.transcriptionQueue.shift();
        try {
          await this.transcribeUtterance(utterance);
        } catch (error) {
          if (error.name !== 'AbortError' && error.code !== 'ABORT_ERR') {
            this.logError('voice_transcription', error, { userId: utterance.userId });
          }
        }
      }
    } finally {
      this.processingTranscription = false;
      if (this.transcriptionQueue.length) void this.processTranscriptionQueue();
    }
  }

  async generateVoiceReply(userId, transcript) {
    const history = this.userConversations.get(userId) || [];
    const context = this.latestSignalContext
      ? { latestVerifiedPaperSignal: this.latestSignalContext }
      : { liveSignalStatus: 'No verified live signal is currently available. Do not invent prices or order-book readings.' };
    let reply = '';
    try {
      const remote = await requestJarvisApi('/api/jarvis/chat', {
        message: transcript,
        history: history.map(item => ({ role: item.role === 'assistant' ? 'model' : 'user', text: item.content })),
        context: { ...context, source: 'discord_voice', tradingMode: 'paper_only' },
      });
      reply = String(remote.reply || '').trim();
    } catch (remoteError) {
      if (!process.env.GEMINI_API_KEY?.trim()) throw remoteError;
      const { chat } = await getGeminiClients();
      const response = await chat.models.generateContent({
        model: process.env.JARVIS_GEMINI_CHAT_MODEL || 'gemini-2.5-flash',
        contents: [
          ...history.map(item => ({
            role: item.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: item.content }],
          })),
          { role: 'user', parts: [{ text: `${JSON.stringify(context)}\\n\\nUser message: ${transcript}` }] },
        ],
        config: {
          systemInstruction: 'You are Jarvis, a helpful, concise conversational assistant in a Discord voice call or text channel. Focus on BTC 5-minute and 15-minute first, but answer questions about ETH, SOL, XRP, DOGE, BNB, HYPE, Gold, Silver, and Oil. Trading is paper-only. Never invent live prices or signals.',
          temperature: 0.4,
          maxOutputTokens: 350,
        },
      });
      reply = String(response.text || '').trim();
    }
    if (!reply) return null;
    this.userConversations.set(userId, [
      ...history,
      { role: 'user', content: transcript },
      { role: 'assistant', content: reply },
    ].slice(-24));
    return reply.slice(0, MAX_SPEECH_CHARS);
  }
  async transcribeUtterance({ pcm, userId, displayName, session }) {
    const controller = new AbortController();
    this.transcriptionTasks.set(userId, controller);
    try {
      let transcript = '';
      try {
        const mono16k = downsample48kStereoTo16kMono(pcm);
        const remote = await requestJarvisApi('/api/jarvis/transcribe', {
          mimeType: 'audio/wav',
          audioBase64: pcmToWav(mono16k, 16_000, 1).toString('base64'),
        });
        transcript = String(remote.transcript || '').trim().slice(0, MAX_TRANSCRIPT_CHARS);
      } catch (remoteError) {
        if (!process.env.GEMINI_API_KEY?.trim()) throw remoteError;
        const { chat } = await getGeminiClients();
        const transcription = await chat.models.generateContent({
          model: process.env.JARVIS_GEMINI_AUDIO_MODEL || 'gemini-2.5-flash',
          contents: [{
            role: 'user',
            parts: [
              { text: 'Transcribe this voice recording accurately. Return only the words spoken. If there is no intelligible speech, return an empty response.' },
              { inlineData: { mimeType: 'audio/wav', data: pcmToWav(pcm).toString('base64') } },
            ],
          }],
        });
        transcript = String(transcription.text || '').trim().slice(0, MAX_TRANSCRIPT_CHARS);
      }
      if (!transcript || !this.listening || session !== this.listenSession || !this.consentedUsers.has(userId)) return;
      await this.transcriptChannel.send({
        content: `**${displayName || userId}:** ${transcript}`,
        allowedMentions: { parse: [] },
      });
      const reply = await this.generateVoiceReply(userId, transcript);
      if (reply && this.listening && session === this.listenSession && this.consentedUsers.has(userId)) {
        await this.transcriptChannel.send({
          content: `**JARVIS → ${displayName || userId}:** ${reply}`,
          allowedMentions: { parse: [] },
        });
        if (this.queue.length >= MAX_QUEUE) this.queue.shift();
        this.queue.push(reply);
        void this.playNext();
      }
    } finally {
      if (this.transcriptionTasks.get(userId) === controller) this.transcriptionTasks.delete(userId);
    }
  }
  withdrawConsent(userId) {
    this.consentedUsers.delete(userId);
    this.userConversations.delete(userId);
    this.transcriptionQueue = this.transcriptionQueue.filter(utterance => utterance.userId !== userId);
    this.transcriptionTasks.get(userId)?.abort();
    const stream = this.audioStreams.get(userId);
    if (stream) stream.destroy();
  }

  stopListening() {
    this.listening = false;
    this.listenSession += 1;
    this.connection?.receiver?.speaking?.off('start', this.speakingHandler);
    for (const stream of this.audioStreams.values()) stream.destroy();
    this.audioStreams.clear();
    for (const controller of this.transcriptionTasks.values()) controller.abort();
    this.transcriptionTasks.clear();
    this.consentedUsers.clear();
    this.userConversations.clear();
    this.transcriptionQueue.length = 0;
    this.transcriptChannel = null;
  }

  publishSignal(signal) {
    if (this.waitingForExistingSession) return false;
    const announcement = toAnnouncement(signal);
    if (!announcement) return false;
    const now = Date.now();
    for (const [key, timestamp] of this.seen) {
      if (now - timestamp > DEDUPE_TTL_MS) this.seen.delete(key);
    }
    if (this.seen.has(announcement.key)) return false;
    this.seen.set(announcement.key, now);
    this.latestSignalContext = announcement.message;
    if (process.env.DISCORD_ALERT_CHANNEL_ID && this.client) {
      void this.client.channels.fetch(process.env.DISCORD_ALERT_CHANNEL_ID)
        .then(channel => channel?.send({
          content: announcement.message,
          allowedMentions: { parse: [] },
        }))
        .catch(error => this.logError('market_text_notification', error, { signalKey: announcement.key }));
    }
    if (this.queue.length >= MAX_QUEUE) this.queue.shift();
    if (announcement.priority > 0) this.queue.unshift(announcement.message);
    else this.queue.push(announcement.message);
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
    if (this.busy || !this.player || !this.connection ||
        this.connection.state.status !== VoiceConnectionStatus.Ready || !this.queue.length) return;
    const text = this.queue.shift();
    this.busy = true;
    let tempDir;
    try {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-piper-'));
      const audioFile = path.join(tempDir, 'speech.wav');
      let audioBytes = null;
      let mimeType = 'audio/wav';
      try {
        const remote = await requestJarvisApi('/api/jarvis/tts', {
          text,
          voiceName: process.env.JARVIS_GEMINI_TTS_VOICE || 'Charon',
          style: 'Calm, clear British gentleman speaking naturally at a steady conversational pace.',
        });
        if (remote.audioBase64) {
          audioBytes = Buffer.from(remote.audioBase64, 'base64');
          mimeType = String(remote.mimeType || 'audio/wav').toLowerCase();
        } else {
          throw new Error(remote.reason || 'Jarvis AI web service returned no speech audio.');
        }
      } catch (remoteError) {
        if (!process.env.GEMINI_API_KEY?.trim()) throw remoteError;
        const { tts } = await getGeminiClients();
        const speech = await tts.models.generateContent({
          model: process.env.JARVIS_GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts',
          contents: [{
            role: 'user',
            parts: [{
              text,
              speechMetadata: { style: 'Calm, clear British gentleman speaking naturally at a steady conversational pace.' },
            }],
          }],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: process.env.JARVIS_GEMINI_TTS_VOICE || 'Charon' } } },
          },
        });
        const audioPart = speech.candidates?.[0]?.content?.parts?.find(part => part.inlineData?.data);
        if (!audioPart?.inlineData?.data) throw new Error('Gemini speech generation returned no audio.');
        audioBytes = Buffer.from(audioPart.inlineData.data, 'base64');
        mimeType = String(audioPart.inlineData.mimeType || 'audio/pcm;rate=24000').toLowerCase();
      }
      if (!audioBytes?.length) throw new Error('Jarvis speech generation returned empty audio.');
      if (mimeType.includes('wav')) await fs.writeFile(audioFile, audioBytes);
      else {
        const sampleRate = Number(mimeType.match(/rate=(\\d+)/)?.[1] || 24_000);
        const channels = /stereo|channels=2/.test(mimeType) ? 2 : 1;
        await fs.writeFile(audioFile, pcmToWav(audioBytes, sampleRate, channels));
      }
      if (!this.connection || !this.player) {
        await fs.rm(tempDir, { recursive: true, force: true });
        this.busy = false;
        return;
      }
      this.currentAudioDir = tempDir;
      const resource = createAudioResource(audioFile, { inputType: StreamType.Arbitrary });
      this.player.play(resource);
    } catch (error) {
      if (this.currentAudioDir === tempDir) {
        this.removeCurrentAudio();
      } else if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
      this.busy = false;
      this.logError('tts_or_audio_resource', error);
      this.emit('error', error);
      void this.playNext();
    }
  }

  removeCurrentAudio() {
    const tempDir = this.currentAudioDir;
    this.currentAudioDir = null;
    if (tempDir) {
      void fs.rm(tempDir, { recursive: true, force: true })
        .catch(error => this.logError('tts_audio_cleanup', error));
    }
  }

  async stop() {
    this.autoJoinEnabled = false;
    if (this.marketPollTimer) clearInterval(this.marketPollTimer);
    this.marketPollTimer = null;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopListening();
    this.queue.length = 0;
    this.player?.stop(true);
    this.removeCurrentAudio();
    const connection = this.connection || (this.client && process.env.DISCORD_GUILD_ID ? getVoiceConnection(process.env.DISCORD_GUILD_ID) : null);
    connection?.destroy();
    this.connection = null;
    this.client?.off('voiceStateUpdate', this.voiceStateHandler);
    this.client?.destroy();
    this.client = null;
    this.started = false;
    this.busy = false;
  }
}

module.exports = { DiscordVoiceService, downsample48kStereoTo16kMono, marketScanToSignal, pcmToWav, toAnnouncement };
