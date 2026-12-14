'use strict';

const express = require('express');
const crypto = require('node:crypto');

const router = express.Router();
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

function authorized(req) {
  const expected = process.env.VOICE_SERVICE_TOKEN || '';
  const supplied = String(req.get('authorization') || '').replace(/^Bearer\\s+/i, '');
  if (!expected || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

// Accept one binary audio payload per request. Supported content types include
// audio/* and application/octet-stream. The payload is handed to the voice
// service as an "externalAudio" event for a downstream decoder/processor.
router.post(
  '/api/voice/audio',
  express.raw({
    type: ['application/octet-stream', 'audio/*'],
    limit: MAX_AUDIO_BYTES,
  }),
  (req, res) => {
    if (!authorized(req)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Send a non-empty binary audio body.' });
    }

    const voiceService = req.app.locals.discordVoice;
    if (!voiceService || typeof voiceService.emit !== 'function') {
      return res.status(503).json({ error: 'Voice service is unavailable.' });
    }

    const metadata = {
      contentType: req.get('content-type') || 'application/octet-stream',
      bytes: req.body.length,
      receivedAt: new Date().toISOString(),
    };

    // Consumers can subscribe to this event and pass the Buffer into the
    // appropriate decoder. No codec/sample-rate assumptions are made here.
    voiceService.emit('externalAudio', req.body, metadata);

    return res.status(202).json({
      accepted: true,
      bytesReceived: req.body.length,
      processing: 'queued-for-downstream-consumer',
    });
  }
);

module.exports = router;
