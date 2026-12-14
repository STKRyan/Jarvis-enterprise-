'use strict';

const express = require('express');
const crypto = require('node:crypto');

const router = express.Router();
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

function authorized(req) {
  const expected = process.env.VOICE_SERVICE_TOKEN || '';
  const supplied = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!expected || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

// Accept one binary audio payload per request. The request body is buffered
// with a strict 10 MB cap; this endpoint is not a chunked streaming protocol.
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

    // Downstream voice processing must subscribe to this event.
    voiceService.emit('externalAudio', req.body, metadata);

    return res.status(202).json({
      accepted: true,
      bytesReceived: req.body.length,
      processing: 'awaiting-downstream-consumer',
    });
  }
);

module.exports = router;
