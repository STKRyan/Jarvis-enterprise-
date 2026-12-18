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
const { shouldRespondToVoice, stripJarvisWakePhrase } = require('./voiceConversationPolicy');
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
  const baseUrl = normalizeControlBaseUrl(process.env.JARVIS_MARKET_API_URL);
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

function normalizeControlBaseUrl(value) {
  let baseUrl = String(value || 'https://jarvis-enterpris.onrender.com').trim();
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  return baseUrl;
}

async function requestJarvisControl(route, method = 'GET', payload) {
  let baseUrl = process.env.JARVIS_MARKET_API_URL || 'https://jarvis-enterpris.onrender.com';
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  const token = process.env.JARVIS_WORKER_SHARED_TOKEN || process.env.VOICE_SERVICE_TOKEN;
  if (!token) throw new Error('JARVIS_WORKER_SHARED_TOKEN is required for Discord voice controls.');
  const response = await fetch(baseUrl + route, {
    method,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(12_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Jarvis voice control API returned HTTP ${response.status}`);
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
      price === null || price <= 0 || market.source !== 'verified') return null;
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
    this.controlPollTimer = null;
    this.controlPollBusy = false;
    this.proactiveVoiceEnabled = String(process.env.JARVIS_VOICE_PROACTIVE || '').toLowerCase() === 'true';
    this.voiceChannelsCache = [];
    this.voiceChannelsFetchedAt = 0;
    this.signalHandler = signal => this.publishSignal(signal);
    this.messageHandler = message => { void this.handleCommand(message); };
    this.speakingHandler = userId => this.handleSpeaking(userId);
    this.voiceStateHandler = (oldState, newState) => {
      const activeChannelId = this.connection?.joinConfig?.channelId || process.env.DISCORD_VOICE_CHANNEL_ID;
      if (this.listening && newState.channelId !== activeChannelId) {
        this.withdrawConsent(oldState.id);
      }
      if (newState.id === this.client?.user?.id &&
          newState.channelId !== activeChannelId &&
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
        // Keep the poller ready; it remains idle until this process becomes the voice owner.
        this.startControlPolling();
        return true;
      }

      await this.joinChannel(DISCORD_GUILD_ID, DISCORD_VOICE_CHANNEL_ID);
      this.waitingForExistingSession = false;
      this.reconnectAttempts = 0;
      this.startMarketSignalPolling();
      this.startControlPolling();
      this.emit('ready');
      return true;
    } catch (error) {
      this.logError('startup_or_auto_join', error, {
        expectedApplicationId: EXPECTED_APPLICATION_ID,
        actualBotId: this.client?.user?.id || null,
        configuredGuildId: DISCORD_GUILD_ID,
        configuredVoiceChannelId: DISCORD_VOICE_CHANNEL_ID,
      });
      if (this.started) this.startControlPolling();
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
    const configuredGuildId = this.validateSnowflake(process.env.DISCORD_GUILD_ID, 'DISCORD_GUILD_ID');
    this.validateSnowflake(guildId, 'requested guild ID');
    const requestedChannelId = this.validateSnowflake(channelId, 'requested voice channel ID');
    const configuredChannelId = process.env.DISCORD_VOICE_CHANNEL_ID || null;

    const idCheck = {
      configuredChannelId,
      requestedChannelId,
      configuredGuildId,
      requestedGuildId: guildId,
      validation: 'pending',
    };
    console.info('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_check', ...idCheck }));

    if (guildId !== configuredGuildId) {
      idCheck.validation = 'failed_guild_mismatch';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Join rejected: requested guild does not match the configured DISCORD_GUILD_ID');
    }
    if (!this.client?.user || this.client.user.id !== EXPECTED_APPLICATION_ID) {
      idCheck.validation = 'failed_bot_identity';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Join rejected: authenticated bot identity has not been verified');
    }

    const guild = await this.client.guilds.fetch(configuredGuildId);
    if (guild.id !== configuredGuildId) {
      idCheck.validation = 'failed_fetched_guild_mismatch';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck, fetchedGuildId: guild?.id || null }));
      throw new Error('Fetched guild does not match DISCORD_GUILD_ID');
    }
    const channel = await guild.channels.fetch(requestedChannelId);
    idCheck.fetchedChannelId = channel?.id || null;
    idCheck.fetchedChannelGuildId = channel?.guildId || null;
    if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
      idCheck.validation = 'failed_channel_missing_or_not_voice';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Requested target is missing or is not a voice or stage channel');
    }
    if (channel.guildId !== configuredGuildId) {
      idCheck.validation = 'failed_channel_wrong_guild';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Requested voice channel does not belong to DISCORD_GUILD_ID');
    }
    idCheck.validation = 'passed';
    console.info('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));

    const botMember = guild.members.me || await guild.members.fetch(this.client.user.id);
    const permissions = channel.permissionsFor(botMember);
    const isAdministrator = botMember.permissions.has(PermissionFlagsBits.Administrator);
    const requiredPermissions = [
      ['ViewChannel', PermissionFlagsBits.ViewChannel],
      ['Connect', PermissionFlagsBits.Connect],
      ['Speak', PermissionFlagsBits.Speak],
    ];
    const missingPermissions = permissions
      ? requiredPermissions
          .filter(([, flag]) => !permissions.has(flag))
          .map(([name]) => name)
      : requiredPermissions.map(([name]) => name);

    // Log the actual effective channel permissions immediately before the voice
    // connection attempt. Administrator should normally bypass channel overwrites;
    // if it is true but a permission is still missing, retain the full evidence.
    console.info('[discord-voice]', JSON.stringify({
      event: 'voice_permission_audit',
      guildId: configuredGuildId,
      channelId: channel.id,
      channelName: channel.name,
      botId: botMember.id,
      applicationId: this.client.application?.id || EXPECTED_APPLICATION_ID,
      isAdministrator,
      effectivePermissions: permissions?.toArray() || [],
      requiredPermissions: requiredPermissions.map(([name]) => name),
      missingPermissions,
      status: missingPermissions.length === 0 ? 'PASS' : 'FAIL',
      timestamp: new Date().toISOString(),
    }));

    if (!permissions) {
      const error = new Error('Could not resolve the bot member permissions for the configured voice channel');
      this.logError('channel_permission_check', error, {
        guildId: configuredGuildId,
        channelId: channel.id,
        isAdministrator,
        missingPermissions,
      });
      throw error;
    }
    if (missingPermissions.length) {
      const error = new Error(`Bot is missing effective channel permissions: ${missingPermissions.join(', ')}`);
      this.logError('channel_permission_check', error, {
        guildId: configuredGuildId,
        channelId: channel.id,
        isAdministrator,
        effectivePermissions: permissions.toArray(),
        missingPermissions,
      });
      throw error;
    }

    console.info('[discord-voice]', JSON.stringify({
      event: 'voice_join_attempt',
      configuredChannelId: channelId,
      requestedChannelId: channelId,
      fetchedChannelId: channel.id,
      guildId: guild.id,
      botId: this.client.user.id,
      validation: 'passed',
      permissions: { viewChannel: true, connect: true, speak: true },
      timestamp: new Date().toISOString(),
    }));
    const current = getVoiceConnection(configuredGuildId);
    if (current && current.state.status !== VoiceConnectionStatus.Destroyed &&
        current.joinConfig?.channelId === channel.id) {
      this.connection = current;
      current.on('error', error => {
        this.logError('voice_connection', error, { guildId: configuredGuildId, channelId: channel.id });
        if (current.state.status !== VoiceConnectionStatus.Ready) this.scheduleReconnect();
      });
      try {
        if (current.state.status !== VoiceConnectionStatus.Ready) {
          await entersState(current, VoiceConnectionStatus.Ready, 12_000);
        }
        current.subscribe(this.player);
        this.reconnectAttempts = 0;
        return channel;
      } catch (error) {
        this.logError('existing_voice_connection_not_ready', error, {
          guildId: configuredGuildId, channelId: channel.id,
        });
        current.destroy();
        if (this.connection === current) this.connection = null;
      }
    }
    if (current && current.state.status !== VoiceConnectionStatus.Destroyed) {
      this.stopListening();
      current.destroy();
    }
    this.connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    this.connection.subscribe(this.player);
    this.connection.on('error', error => {
      this.logError('voice_connection', error, { guildId: configuredGuildId, channelId: channel.id });
      if (this.connection?.state?.status !== VoiceConnectionStatus.Ready) this.scheduleReconnect();
    });
    this.connection.on('stateChange', (oldState, newState) => {
      console.info('[discord-voice]', JSON.stringify({
        event: 'voice_connection_state_change',
        from: oldState.status,
        to: newState.status,
        guildId: configuredGuildId,
        channelId: channel.id,
        timestamp: new Date().toISOString(),
      }));
    });
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      const connection = this.connection;
      try {
        await Promise.any([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch (error) {
        this.logError('voice_disconnected', error, { guildId: configuredGuildId, channelId: channel.id });
        try { connection.destroy(); } catch (_) { /* already destroyed */ }
        if (this.connection === connection) this.connection = null;
        this.stopListening();
        this.emit('disconnected');
        this.scheduleReconnect();
      }
    });

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    } catch (error) {
      this.logError('voice_ready_timeout', error, {
        guildId: configuredGuildId,
        channelId: channel.id,
        connectionState: this.connection?.state?.status || null,
      });
      throw error;
    }
    this.reconnectAttempts = 0;
    // Resume announcements that arrived while the Discord transport was reconnecting.
    void this.playNext();
    return channel;
  }

  async getControlSnapshot() {
    const guildId = process.env.DISCORD_GUILD_ID;
    const guild = this.client && guildId ? await this.client.guilds.fetch(guildId).catch(() => null) : null;
    if (guild && Date.now() - this.voiceChannelsFetchedAt > 30_000) {
      const collection = await guild.channels.fetch().catch(() => null);
      if (collection) {
        this.voiceChannelsCache = [...collection.values()]
          .filter(channel => channel && [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type))
          .map(channel => ({ id: channel.id, name: channel.name, type: channel.type === ChannelType.GuildStageVoice ? 'stage' : 'voice' }))
          .sort((a, b) => a.name.localeCompare(b.name));
        this.voiceChannelsFetchedAt = Date.now();
      }
    }
    const channels = this.voiceChannelsCache;
    return {
      online: Boolean(this.started && this.client?.user),
      botName: this.client?.user?.username || null,
      guildId: guildId || null,
      connected: this.connection?.state?.status === VoiceConnectionStatus.Ready,
      connectionState: this.connection?.state?.status || 'offline',
      channelId: this.connection?.joinConfig?.channelId || null,
      listening: this.listening,
      proactive: this.proactiveVoiceEnabled,
      consentedUsers: [...this.consentedUsers.entries()].map(([id, displayName]) => ({ id, displayName })),
      channels,
      updatedAt: Date.now(),
    };
  }

  startControlPolling() {
    if (this.controlPollTimer) return;
    void this.pollVoiceControls();
    this.controlPollTimer = setInterval(() => { void this.pollVoiceControls(); }, 3000);
    this.controlPollTimer.unref?.();
  }

  stopControlPolling() {
    if (this.controlPollTimer) clearInterval(this.controlPollTimer);
    this.controlPollTimer = null;
  }

  async pollVoiceControls() {
    if (this.controlPollBusy || !this.started || this.waitingForExistingSession) return;
    this.controlPollBusy = true;
    try {
      const data = await requestJarvisControl('/api/discord/voice/worker/poll', 'GET');
      await requestJarvisControl('/api/discord/voice/worker/status', 'POST', {
        snapshot: await this.getControlSnapshot(),
      });
      for (const command of Array.isArray(data.commands) ? data.commands : []) {
        let result = null;
        let error = null;
        try {
          if (command.action === 'join') {
            this.autoJoinEnabled = true;
            const channel = await this.joinChannel(process.env.DISCORD_GUILD_ID, command.channelId);
            result = { joined: true, channelId: channel.id, channelName: channel.name };
          } else if (command.action === 'listen_start') {
            result = await this.startListeningFromControl(command.channelId || this.connection?.joinConfig?.channelId);
          } else if (command.action === 'listen_stop') {
            this.stopListening();
            result = { listening: false };
          } else if (command.action === 'leave') {
            this.stopListening();
            this.autoJoinEnabled = false;
            getVoiceConnection(process.env.DISCORD_GUILD_ID)?.destroy();
            this.connection = null;
            result = { connected: false };
          } else if (command.action === 'proactive') {
            this.proactiveVoiceEnabled = command.enabled === true;
            result = { proactive: this.proactiveVoiceEnabled };
          } else {
            throw new Error('Unsupported Discord voice control action.');
          }
        } catch (err) {
          error = err instanceof Error ? err.message : 'Voice control command failed.';
        }
        await requestJarvisControl('/api/discord/voice/worker/result', 'POST', {
          commandId: command.id,
          action: command.action,
          result,
          error,
          snapshot: await this.getControlSnapshot(),
        }).catch(err => this.logError('voice_control_result', err));
      }
    } catch (error) {
      const now = Date.now();
      if (now - this.marketPollLastErrorAt > 60_000) {
        this.marketPollLastErrorAt = now;
        this.logError('voice_control_poll', error);
      }
    } finally {
      this.controlPollBusy = false;
    }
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
    const baseUrl = (process.env.JARVIS_MARKET_API_URL || 'https://jarvis-enterprises-web.onrender.com').replace(/\/+$/, '');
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
        await this.joinChannel(process.env.DISCORD_GUILD_ID, process.env.DISCORD_VOICE_CHANNEL_ID);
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
    if (message.guild.id !== process.env.DISCORD_GUILD_ID) return;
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
        if (message.member?.voice?.channelId !== this.connection?.joinConfig?.channelId) {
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
  activateListeningSession(transcriptChannel = null) {
    if (this.listening) return false;
    if (this.connection?.state?.status !== VoiceConnectionStatus.Ready) {
      throw new Error('Jarvis must be connected to a Discord voice channel before listening can start.');
    }
    if (!process.env.GEMINI_API_KEY?.trim() && !process.env.JARVIS_WORKER_SHARED_TOKEN?.trim() && !process.env.VOICE_SERVICE_TOKEN?.trim()) {
      throw new Error('Voice conversation requires GEMINI_API_KEY or JARVIS_WORKER_SHARED_TOKEN matching the Jarvis AI web service.');
    }
    const receiver = this.connection.receiver;
    if (!receiver?.speaking) throw new Error('Discord voice receiver is unavailable');
    this.transcriptChannel = transcriptChannel;
    this.listening = true;
    this.listenSession += 1;
    this.consentedUsers.clear();
    receiver.speaking.on('start', this.speakingHandler);
    return true;
  }

  async startListeningFromControl(channelId) {
    this.autoJoinEnabled = true;
    const guildId = this.validateSnowflake(process.env.DISCORD_GUILD_ID, 'DISCORD_GUILD_ID');
    const requestedChannelId = this.validateSnowflake(channelId, 'requested voice channel ID');
    if (!this.connection || this.connection.joinConfig?.channelId !== requestedChannelId ||
        this.connection.state.status !== VoiceConnectionStatus.Ready) {
      await this.joinChannel(guildId, requestedChannelId);
    }
    this.activateListeningSession(null);
    return this.getControlSnapshot();
  }

  async startListening(message) {
    if (this.listening) {
      await message.reply('Voice transcription is already active.');
      return;
    }
    if (this.connection?.state?.status !== VoiceConnectionStatus.Ready) {
      await message.reply('Join a voice channel with !join before starting transcription.');
      return;
    }
    if (message.member?.voice?.channelId !== this.connection?.joinConfig?.channelId) {
      await message.reply('Join the active voice channel before starting transcription.');
      return;
    }
    this.activateListeningSession(message.channel);
    await message.reply('Voice listening is active. Audio is only processed for participants who opt in with !voice-consent. Use !voice-withdraw to opt out or !stop-listening to stop.');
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
    if (!this.listening) {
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
      const postTranscripts = String(process.env.JARVIS_VOICE_POST_TRANSCRIPTS || '').toLowerCase() === 'true';
      if (postTranscripts && this.transcriptChannel) {
        await this.transcriptChannel.send({
          content: `**${displayName || userId}:** ${transcript}`,
          allowedMentions: { parse: [] },
        });
      }

      // Wake-word mode is the safe default. Proactive comments require an explicit env opt-in.
      if (!shouldRespondToVoice(transcript, { JARVIS_VOICE_PROACTIVE: this.proactiveVoiceEnabled ? 'true' : 'false' })) return;
      const prompt = stripJarvisWakePhrase(transcript) || 'Hello Jarvis. What can you help me with?';
      const reply = await this.generateVoiceReply(userId, prompt);
      if (reply && this.listening && session === this.listenSession && this.consentedUsers.has(userId)) {
        if (postTranscripts && this.transcriptChannel) {
          await this.transcriptChannel.send({
            content: `**JARVIS → ${displayName || userId}:** ${reply}`,
            allowedMentions: { parse: [] },
          });
        }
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
          const error = new Error(remote.reason || 'Jarvis AI web service returned no speech audio.');
          if (remote.quotaCooldown === true) error.quotaCooldown = true;
          throw error;
        }
      } catch (remoteError) {
        // Do not bypass the website's shared Gemini cooldown by immediately retrying Gemini here.
        // The website endpoint tries the configured OpenAI speech fallback before reporting cooldown.
        if (remoteError?.quotaCooldown === true) throw remoteError;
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
      if (mimeType.includes('wav') || mimeType.includes('mpeg') || mimeType.includes('mp3')) {
        await fs.writeFile(audioFile, audioBytes);
      } else {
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
    this.stopControlPolling();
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

module.exports = { DiscordVoiceService, downsample48kStereoTo16kMono, marketScanToSignal, normalizeControlBaseUrl, pcmToWav, toAnnouncement };
