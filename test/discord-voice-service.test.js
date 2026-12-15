'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pcmToWav, toAnnouncement, downsample48kStereoTo16kMono } = require('../services/discordVoiceService');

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
  assert.match(btc.message, /BTC 5-minute market scan: UP/);
  assert.equal(gold.priority, 0);
  assert.match(gold.message, /GOLD 15-minute market scan: DOWN/);
});

test('downsamples 48 kHz stereo PCM to 16 kHz mono without changing average amplitude', () => {
  const input = Buffer.alloc(6 * 4);
  const samples = [1000, 1000, 2000, 2000, 3000, 3000, 4000, 4000, 5000, 5000, 6000, 6000];
  samples.forEach((sample, index) => input.writeInt16LE(sample, index * 2));
  const output = downsample48kStereoTo16kMono(input);
  assert.equal(output.length, 4);
  assert.equal(output.readInt16LE(0), 2000);
  assert.equal(output.readInt16LE(2), 5000);
});

test('rejects malformed Discord stereo PCM before transcription', () => {
  assert.throws(() => downsample48kStereoTo16kMono(Buffer.alloc(3)), /stereo PCM/);
});

const { marketScanToSignal } = require('../services/discordVoiceService');

test('market scan only produces Discord signals from explicitly verified feeds', () => {
  const market = { symbol: 'BTC', call: 'BUY', score: 85, price: 65000, source: 'verified' };
  assert.equal(marketScanToSignal({ ...market, source: 'simulation' }, '5m'), null);
  assert.equal(marketScanToSignal({ ...market, source: 'unavailable' }, '5m'), null);
  const signal = marketScanToSignal(market, '5m');
  assert.equal(signal.asset, 'BTC');
  assert.equal(signal.paper_only, true);
  assert.equal(signal.confirmed, true);
  assert.equal(marketScanToSignal(market, '1m'), null);
});
