'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isJarvisAddressed,
  isProactiveVoiceEnabled,
  shouldRespondToVoice,
  stripJarvisWakePhrase,
} = require('../services/voiceConversationPolicy');

test('recognizes direct Jarvis wake phrases', () => {
  for (const phrase of ['Jarvis, what is BTC doing?', 'Hey Jarvis!', 'Okay Jarvis can you check ETH?', 'Hi Jarvis', 'Hey, Jarvis, can you check BTC?']) {
    assert.equal(isJarvisAddressed(phrase), true, phrase);
  }
});

test('does not treat ordinary conversation as a direct address', () => {
  assert.equal(isJarvisAddressed('BTC looks strong right now'), false);
  assert.equal(isJarvisAddressed('I asked Jarvis about this yesterday'), false);
});

test('removes the wake phrase before sending the prompt to the assistant', () => {
  assert.equal(stripJarvisWakePhrase('Hey Jarvis, check the BTC 5m setup'), 'check the BTC 5m setup');
  assert.equal(stripJarvisWakePhrase('Jarvis?'), '');
});

test('proactive voice is disabled unless explicitly enabled', () => {
  assert.equal(isProactiveVoiceEnabled({}), false);
  assert.equal(isProactiveVoiceEnabled({ JARVIS_VOICE_PROACTIVE: 'false' }), false);
  assert.equal(isProactiveVoiceEnabled({ JARVIS_VOICE_PROACTIVE: 'true' }), true);
  assert.equal(shouldRespondToVoice('BTC looks strong', {}), false);
  assert.equal(shouldRespondToVoice('BTC looks strong', { JARVIS_VOICE_PROACTIVE: 'true' }), true);
});
