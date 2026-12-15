'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pcmToWav, toAnnouncement } = require('../services/discordVoiceService');

function signal(overrides = {}) {
  return {
    id: 'test-signal-1',
    paper_only: true,
    confirmed: true,
    asset: 'BTC',
    timeframe: 5,
    direction: 'UP',
    confidence: 82,
    entry: 65000,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

test('builds a valid 48 kHz stereo PCM WAV header', () => {
  const pcm = Buffer.alloc(48_000 * 2 * 2 / 10);
  const wav = pcmToWav(pcm);
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString(), 'WAVE');
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 48_000);
  assert.equal(wav.readUInt32LE(28), 192_000);
  assert.equal(wav.readUInt32LE(40), pcm.length);
});

test('rejects signals that are not confirmed paper-only signals', () => {
  assert.equal(toAnnouncement(signal({ paper_only: false })), null);
  assert.equal(toAnnouncement(signal({ confirmed: false })), null);
  assert.equal(toAnnouncement(signal({ confidence: 59 })), null);
});

test('rejects stale signals rather than announcing old market information', () => {
  const stale = new Date(Date.now() - 5 * 60_000).toISOString();
  assert.equal(toAnnouncement(signal({ timestamp: stale })), null);
});

test('prioritizes BTC 5m/15m calls and accepts other supported assets', () => {
  const btc = toAnnouncement(signal({ timeframe: 5 }));
  const gold = toAnnouncement(signal({ asset: 'GOLD', timeframe: 15, direction: 'DOWN' }));
  assert.equal(btc.priority, 10);
  assert.match(btc.message, /BTC, 5 minute, UP/);
  assert.equal(gold.priority, 0);
  assert.match(gold.message, /GOLD, 15 minute, DOWN/);
});
