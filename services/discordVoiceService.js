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
const EXPECTED_APPLICATION_ID = '1581413296446378006';
const EXPECTED_VOICE_CHANNEL_ID = '1575642619349041244';
const SNOWFLAKE_PATTERN = /^\d{17,20}$/;

function numberOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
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
    this.messageContentWarningLogged = false;
    this.signalHandler = signal => this.publishSignal(signal);
    this.messageHandler = message => { void this.handleCommand(message); };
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
    this.client.on('interactionCreate', async interaction => {
      if (!interaction.isChatInputCommand()) return;
      console.log('JARVIS_SLASH_PERMISSION_AUDIT', {
        applicationId: interaction.applicationId,
        botId: this.client.user?.id,
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        commandName: interaction.commandName,
        appPermissions: interaction.appPermissions?.toArray(),
        memberPermissions: interaction.memberPermissions?.toArray(),
      });
    });
    this.client.on('messageCreate', this.messageHandler);
    this.player = createAudioPlayer();
    this.player.on(AudioPlayerStatus.Idle, () => { this.busy = false; void this.playNext(); });
    this.player.on('error', error => {
      this.busy = false;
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

      // Discord does not expose a dependable API flag for the Developer Portal's
      // Message Content Intent toggle. Confirm it manually in Developer Portal.
      console.warn('[discord-voice] Message Content Intent is required: enable it under Developer Portal > Application > Bot > Privileged Gateway Intents. Portal state cannot be verified by this service.');

      this.started = true;
      await this.joinChannel(DISCORD_GUILD_ID, DISCORD_VOICE_CHANNEL_ID);
      this.emit('ready');
      return true;
    } catch (error) {
      this.logError('startup_or_auto_join', error, {
        expectedApplicationId: EXPECTED_APPLICATION_ID,
        actualBotId: this.client?.user?.id || null,
        configuredGuildId: DISCORD_GUILD_ID,
        configuredVoiceChannelId: DISCORD_VOICE_CHANNEL_ID,
      });
      throw error;
    }
  }

  async joinChannel(guildId, channelId) {
    const configuredGuildId = this.validateSnowflake(process.env.DISCORD_GUILD_ID, 'DISCORD_GUILD_ID');
    const configuredChannelId = this.validateSnowflake(process.env.DISCORD_VOICE_CHANNEL_ID, 'DISCORD_VOICE_CHANNEL_ID');
    this.validateSnowflake(guildId, 'requested guild ID');
    this.validateSnowflake(channelId, 'requested voice channel ID');

    const idCheck = {
      configuredChannelId,
      requestedChannelId: channelId,
      expectedChannelId: EXPECTED_VOICE_CHANNEL_ID,
      configuredGuildId,
      requestedGuildId: guildId,
      validation: 'pending',
    };
    console.info('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_check', ...idCheck }));

    if (configuredChannelId !== EXPECTED_VOICE_CHANNEL_ID) {
      idCheck.validation = 'failed_configured_channel_mismatch';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('DISCORD_VOICE_CHANNEL_ID must equal the approved voice channel ID');
    }
    if (guildId !== configuredGuildId) {
      idCheck.validation = 'failed_guild_mismatch';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Join rejected: requested guild does not match DISCORD_GUILD_ID');
    }
    if (channelId !== configuredChannelId || channelId !== EXPECTED_VOICE_CHANNEL_ID) {
      idCheck.validation = 'failed_requested_channel_mismatch';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Join rejected: requested channel does not match the approved DISCORD_VOICE_CHANNEL_ID');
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
    const channel = await guild.channels.fetch(configuredChannelId);
    idCheck.fetchedChannelId = channel?.id || null;
    idCheck.fetchedChannelGuildId = channel?.guildId || null;
    if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
      idCheck.validation = 'failed_channel_missing_or_not_voice';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Configured target is missing or is not a voice or stage channel');
    }
    if (channel.guildId !== configuredGuildId) {
      idCheck.validation = 'failed_channel_wrong_guild';
      console.error('[discord-voice]', JSON.stringify({ event: 'voice_channel_id_validation', ...idCheck }));
      throw new Error('Configured voice channel does not belong to DISCORD_GUILD_ID');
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
      channelId: configuredChannelId,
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
        channelId: configuredChannelId,
        isAdministrator,
        missingPermissions,
      });
      throw error;
    }
    if (missingPermissions.length) {
      const error = new Error(`Bot is missing effective channel permissions: ${missingPermissions.join(', ')}`);
      this.logError('channel_permission_check', error, {
        guildId: configuredGuildId,
        channelId: configuredChannelId,
        isAdministrator,
        effectivePermissions: permissions.toArray(),
        missingPermissions,
      });
      throw error;
    }

    console.info('[discord-voice]', JSON.stringify({
      event: 'voice_join_attempt',
      configuredChannelId,
      requestedChannelId: channelId,
      fetchedChannelId: channel.id,
      guildId: guild.id,
      botId: this.client.user.id,
      validation: 'passed',
      permissions: { viewChannel: true, connect: true, speak: true },
      timestamp: new Date().toISOString(),
    }));
    const current = getVoiceConnection(configuredGuildId);
    if (current) current.destroy();
    this.connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    this.connection.subscribe(this.player);
    this.connection.on('stateChange', (oldState, newState) => {
      console.info('[discord-voice]', JSON.stringify({
        event: 'voice_connection_state_change',
        from: oldState.status,
        to: newState.status,
        guildId: configuredGuildId,
        channelId: configuredChannelId,
        timestamp: new Date().toISOString(),
      }));
    });
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      const connection = this.connection;
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch (error) {
        this.logError('voice_disconnected', error, { guildId: configuredGuildId, channelId: configuredChannelId });
        try { connection.destroy(); } catch (_) { /* already destroyed */ }
        if (this.connection === connection) this.connection = null;
        this.emit('disconnected');
      }
    });

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    } catch (error) {
      this.logError('voice_ready_timeout', error, {
        guildId: configuredGuildId,
        channelId: configuredChannelId,
        connectionState: this.connection?.state?.status || null,
      });
      throw error;
    }
    return channel;
  }

  async handleCommand(message) {
    if (!message || message.author?.bot || !message.guild) return;
    if (!message.content) {
      if (!this.messageContentWarningLogged) {
        this.messageContentWarningLogged = true;
        console.warn('[discord-voice] Received a guild message with empty content. Verify Message Content Intent is enabled in the Discord Developer Portal and authorized for this bot.');
      }
      return;
    }
    const [command] = String(message.content).trim().split(/\s+/);
    if (!['!join', '!leave'].includes((command || '').toLowerCase())) return;
    if (message.guild.id !== process.env.DISCORD_GUILD_ID) return;

    try {
      if (command.toLowerCase() === '!join') {
        const channel = await this.joinChannel(
          process.env.DISCORD_GUILD_ID,
          process.env.DISCORD_VOICE_CHANNEL_ID
        );
        await message.reply(`Joined configured voice channel: ${channel.name}`);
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
      this.logError('text_command', error, {
        guildId: message.guild.id,
        channelId: process.env.DISCORD_VOICE_CHANNEL_ID || null,
        command: command.toLowerCase(),
      });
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
      this.logError('tts_or_audio_resource', error);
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
