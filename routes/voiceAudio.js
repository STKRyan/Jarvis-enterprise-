'use strict';

const express = require('express');
const crypto = require('node:crypto');

const router = express.Router();
const MAX_AUDIO_BYTES = 48_000 * 2 * 2 * 15; // 15 seconds, 48 kHz, 16-bit stereo PCM

function authorized(req) {
  const expected = process.env.VOICE_SERVICE_TOKEN || '';
  const supplied = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!expected || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

// Audio contract: raw signed 16-bit little-endian PCM, 48 kHz, stereo.
// The existing Whisper path wraps these PCM samples in a WAV file and
// submits them through the same bounded transcription queue as Discord audio.
router.post(
  '/api/voice/audio',
  express.raw({
    type: 'application/octet-stream',
    limit: MAX_AUDIO_BYTES,
  }),
  (req, res) => {
    if (!authorized(req)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (req.get('x-audio-format') !== 'pcm_s16le_48000_stereo') {
      return res.status(415).json({
        error: 'Unsupported audio format. Send pcm_s16le_48000_stereo.',
      });
    }

    const userId = String(req.get('x-discord-user-id') || '');
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Send a non-empty binary PCM audio body.' });
    }

    const voiceService = req.app.locals.discordVoice;
    if (!voiceService || typeof voiceService.enqueueExternalPcm !== 'function') {
      return res.status(503).json({ error: 'Whisper transcription service is unavailable.' });
    }

    const result = voiceService.enqueueExternalPcm(userId, req.body);
    if (!result.accepted) {
      const status = result.reason === 'speaker_consent_required' ? 403
        : result.reason === 'transcription_queue_full' ? 429
        : result.reason === 'transcription_not_active' ? 409
        : 400;
      return res.status(status).json({ error: result.reason });
    }

    return res.status(202).json({
      accepted: true,
      bytesReceived: req.body.length,
      transcription: 'queued',
    });
  }
);

module.exports = router;
