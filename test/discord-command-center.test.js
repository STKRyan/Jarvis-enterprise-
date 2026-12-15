'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DiscordVoiceService } = require('../services/discordVoiceService');

test('Discord command center status is safe while the bot is offline', () => {
  const service = new DiscordVoiceService();
  assert.deepEqual(service.getVoiceStatus(), {
    connected: false,
    botTag: null,
    voiceState: 'disconnected',
    guildId: null,
    channelId: null,
    listening: false,
    queuedSpeech: 0,
  });
});

test('website speech command refuses to queue audio before Jarvis joins voice', () => {
  const service = new DiscordVoiceService();
  assert.throws(() => service.queueSpeech('Hello'), /must join a voice channel/);
});

test('website leave command is safe and disables automatic rejoin', () => {
  const service = new DiscordVoiceService();
  service.autoJoinEnabled = true;
  assert.equal(service.leaveVoiceChannel(), true);
  assert.equal(service.autoJoinEnabled, false);
  assert.equal(service.activeGuildId, null);
  assert.equal(service.activeChannelId, null);
});

test('website voice listening cannot start before a voice connection exists', async () => {
  const service = new DiscordVoiceService();
  await assert.rejects(
    service.startListeningFromWebsite('12345678901234567', '12345678901234568'),
    /must join a voice channel/
  );
});
