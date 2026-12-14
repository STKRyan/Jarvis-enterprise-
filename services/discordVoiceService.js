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

function pcmToWav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48_000, 24);
  header.writeUInt32LE(192_000, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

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
  const entryText = entry === null ? '' : `, entry ${entry}`;
  const message = `Jarvis confirmed ${asset}, ${timeframe} minute, ${side}. Signal strength ${strengthText} out of 100${entryText}. Paper only.`;
  return { message: message.slice(0, MAX_SPEECH_CHARS), key: String(signal.id || signal.signal_id || [asset, timeframe, side, signal.timestamp || ''].join(':')) };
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
    this.signalHandler = signal => this.publishSignal(signal);
    this.messageHandler = message => { void this.handleCommand(message); };
    this.speakingHandler = userId => this.handleSpeaking(userId);
    this.voiceStateHandler = (oldState, newState) => {
      if (this.listening && newState.channelId !== process.env.DISCORD_VOICE_CHANNEL_ID) {
        this.withdrawConsent(oldState.id);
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
    if (current) {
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
        this.stopListening();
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
    const normalizedCommand = (command || '').toLowerCase();
    if (!['!join', '!leave', '!listen', '!stop-listening', '!voice-consent', '!voice-withdraw'].includes(normalizedCommand)) return;
    if (message.guild.id !== process.env.DISCORD_GUILD_ID) return;

    try {
      if (normalizedCommand === '!join') {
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
        if (message.member?.voice?.channelId !== process.env.DISCORD_VOICE_CHANNEL_ID) {
          await message.reply('Join the configured voice channel before opting in.');
          return;
        }
        this.consentedUsers.set(message.author.id, message.member.displayName || message.author.username);
        await message.reply('You opted in to voice transcription. Your speech will be transcribed and posted in the transcription channel. Use !voice-withdraw at any time to opt out.');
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

  async startListening(message) {
    if (this.listening) {
      await message.reply('Voice transcription is already active.');
      return;
    }
    if (this.connection?.state?.status !== VoiceConnectionStatus.Ready) {
      await message.reply('Join the configured voice channel with !join before starting transcription.');
      return;
    }
    if (message.member?.voice?.channelId !== process.env.DISCORD_VOICE_CHANNEL_ID) {
      await message.reply('Join the configured voice channel before starting transcription.');
      return;
    }

    const whisperModel = path.resolve(process.env.JARVIS_WHISPER_MODEL || path.join(__dirname, '..', 'models', 'ggml-base.en.bin'));
    const python = process.env.JARVIS_PIPER_PYTHON || 'python3';
    const piperVoice = process.env.JARVIS_PIPER_VOICE || 'en_GB-alan-medium';
    const piperDataDir = path.resolve(process.env.JARVIS_PIPER_DATA_DIR || path.join(__dirname, '..', 'models'));
    await fs.access(whisperModel);
    await fs.access(path.join(piperDataDir, `${piperVoice}.onnx`));
    await fs.access(path.join(piperDataDir, `${piperVoice}.onnx.json`));
    await execFileAsync(process.env.JARVIS_WHISPER_BIN || 'whisper-cli', ['--help'], { timeout: 5000, maxBuffer: 1024 * 1024 });
    await execFileAsync(python, ['-m', 'piper_tts', '--help'], { timeout: 5000, maxBuffer: 1024 * 1024 });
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
    const apiKey = process.env.OPENAI_API_KEY || process.env.JARVIS_OPENAI_API_KEY;
    if (!apiKey) return null;
    const history = this.userConversations.get(userId) || [];
    const messages = [
      { role: 'system', content: 'You are Jarvis, a concise conversational assistant speaking to a Discord voice participant. Respond naturally and briefly. Trading mode is paper-only. Never claim prices, order books, live market feeds, or trades are verified unless actual data is supplied. Never execute trades.' },
      ...history,
      { role: 'user', content: transcript },
    ];
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.JARVIS_LLM_MODEL || 'gpt-4o-mini',
        messages,
        temperature: 0.4,
        max_tokens: 350,
      }),
      signal: AbortSignal.timeout(45_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message || 'Voice assistant request failed.');
    const reply = String(data.choices?.[0]?.message?.content || '').trim();
    if (!reply) return null;
    this.userConversations.set(userId, [
      ...history,
      { role: 'user', content: transcript },
      { role: 'assistant', content: reply },
    ].slice(-24));
    return reply.slice(0, MAX_SPEECH_CHARS);
  }

  async transcribeUtterance({ pcm, userId, displayName, session }) {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-whisper-'));
    const controller = new AbortController();
    this.transcriptionTasks.set(userId, controller);
    try {
      const audioFile = path.join(tempDir, 'utterance.wav');
      const outputPrefix = path.join(tempDir, 'transcript');
      await fs.writeFile(audioFile, pcmToWav(pcm));
      await execFileAsync(
        process.env.JARVIS_WHISPER_BIN || 'whisper-cli',
        ['-m', path.resolve(process.env.JARVIS_WHISPER_MODEL || path.join(__dirname, '..', 'models', 'ggml-base.en.bin')),
          '-f', audioFile, '-l', 'en', '-nt', '-np', '-otxt', '-of', outputPrefix],
        { timeout: 90_000, maxBuffer: 2 * 1024 * 1024, signal: controller.signal }
      );
      const transcript = (await fs.readFile(`${outputPrefix}.txt`, 'utf8')).trim();
      if (!transcript || !this.listening || session !== this.listenSession || !this.consentedUsers.has(userId)) return;
      await this.transcriptChannel.send({
        content: `**${displayName || userId}:** ${transcript.slice(0, MAX_TRANSCRIPT_CHARS)}`,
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
      await fs.rm(tempDir, { recursive: true, force: true });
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
    let tempDir;
    try {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-piper-'));
      const audioFile = path.join(tempDir, 'speech.wav');
      const python = process.env.JARVIS_PIPER_PYTHON || 'python3';
      const voice = process.env.JARVIS_PIPER_VOICE || 'en_GB-alan-medium';
      const dataDir = path.resolve(process.env.JARVIS_PIPER_DATA_DIR || path.join(__dirname, '..', 'models'));
      await execFileAsync(python, [
        '-m', 'piper_tts', '-m', voice, '--data-dir', dataDir, '-f', audioFile, '--', text,
      ], { timeout: 60_000, maxBuffer: 1024 * 1024 });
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

module.exports = { DiscordVoiceService, pcmToWav, toAnnouncement };
