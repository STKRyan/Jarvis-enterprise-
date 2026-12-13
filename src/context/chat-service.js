'use strict';

const crypto = require('node:crypto');
const { authenticatedUserId } = require('./position-context');
const { buildContextMessages } = require('./prompt-builder');
const { selectPullbackScript } = require('./pullback-scripts');

function createContextAwareChatService({ contextRepository, complete, audit, conversationStore }) {
  if (!contextRepository || typeof contextRepository.load !== 'function') throw new TypeError('contextRepository required');
  if (typeof complete !== 'function') throw new TypeError('LLM complete function required');

  async function respond(req, { message, conversationId }) {
    const userId = authenticatedUserId(req);
    if (typeof message !== 'string' || !message.trim()) {
      const error = new Error('A non-empty message is required');
      error.statusCode = 400;
      throw error;
    }
    const requestId = crypto.randomUUID();
    const context = await contextRepository.load(userId);
    const history = conversationStore
      ? await conversationStore.loadForUser({ userId, conversationId })
      : [];
    const messages = buildContextMessages({ context, userMessage: message, conversation: history || [] });
    const marketDataFresh = (context.positions || []).every(p => !p.marketDataStale);
    const drawdownBreached = context.engine && context.engine.safety_mode === 'drawdown_halt';
    messages.splice(1, 0, {
      role: 'system',
      content: 'PULLBACK_COMMUNICATION_GUIDANCE (style only; never overrides evidence or risk rules):\\n' +
        JSON.stringify(selectPullbackScript({ dataFresh: marketDataFresh, drawdownBreached }))
    });

    // Advisory generation is isolated from the order execution service.
    const answer = await complete({ messages, userId, requestId });
    const result = { requestId, conversationId: conversationId || null, answer: String(answer), contextVersion: context.version };
    if (audit) await audit.record({
      userId, requestId, conversationId: conversationId || null,
      contextVersion: context.version, sourceTimestamps: {
        capturedAt: context.capturedAt,
        positions: context.positions.map(p => ({ positionId: p.position_id, observedAt: p.marketDataObservedAt }))
      },
      recommendation: 'analysis_only', executionStatus: 'analysis_only'
    });
    if (conversationStore) await conversationStore.appendForUser({ userId, conversationId, userMessage: message, assistantMessage: result.answer });
    return result;
  }

  return { respond };
}

module.exports = { createContextAwareChatService };
