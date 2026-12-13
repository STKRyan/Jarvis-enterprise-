'use strict';

// Adapter for the existing app: auth and LLM provider are injected rather than guessed.
function registerContextAwareChatRoute({ app, requireAuth, chatService, path = '/api/jarvis/chat' }) {
  if (!app || typeof app.post !== 'function') throw new TypeError('Express app is required');
  if (typeof requireAuth !== 'function') throw new TypeError('Existing authentication middleware is required');
  if (!chatService || typeof chatService.respond !== 'function') throw new TypeError('chatService is required');
  app.post(path, requireAuth, async (req, res, next) => {
    try {
      const result = await chatService.respond(req, {
        message: req.body && req.body.message,
        conversationId: req.body && req.body.conversationId
      });
      res.json(result);
    } catch (error) {
      if (next) return next(error);
      res.status(error.statusCode || 500).json({ error: error.statusCode === 401 ? 'unauthorized' : 'chat_unavailable' });
    }
  });
}

module.exports = { registerContextAwareChatRoute };
