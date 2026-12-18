'use strict';

const WAKE_PREFIX = /^(?:(?:hey|hi|hello|okay|ok)[\s,]+)?jarvis\b[\s,:.!?—-]*/i;

function stripJarvisWakePhrase(value) {
  return String(value || '').trim().replace(WAKE_PREFIX, '').trim();
}

function isJarvisAddressed(value) {
  return WAKE_PREFIX.test(String(value || '').trim());
}

function isProactiveVoiceEnabled(env = process.env) {
  return String(env.JARVIS_VOICE_PROACTIVE || '').toLowerCase() === 'true';
}

function shouldRespondToVoice(value, env = process.env) {
  return isJarvisAddressed(value) || isProactiveVoiceEnabled(env);
}

module.exports = {
  isJarvisAddressed,
  isProactiveVoiceEnabled,
  shouldRespondToVoice,
  stripJarvisWakePhrase,
};
