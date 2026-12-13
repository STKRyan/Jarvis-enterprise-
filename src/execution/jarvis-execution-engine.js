'use strict';

const { mapExecutionTier, STRATEGY_RISK } = require('../risk/execution-tiers');

const STRATEGIES = Object.freeze(['snipe', 'scalp', 'flip', 'hold']);

class JarvisExecutionEngine {
  constructor({
    outcomeStore,
    submitPaperOrder,
    persistExecution,
    verifySettlement,
    getRiskProfile,
    maxQueueSize = 100,
    priceTolerance = 1e-6
  } = {}) {
    if (!outcomeStore || typeof outcomeStore.recordVerifiedOutcome !== 'function' ||
        typeof outcomeStore.getPerformance !== 'function') {
      throw new TypeError('persistent outcomeStore is required');
    }
    if (typeof submitPaperOrder !== 'function') throw new TypeError('submitPaperOrder adapter is required');
    if (typeof persistExecution !== 'function') throw new TypeError('persistExecution adapter is required');
    if (typeof verifySettlement !== 'function') throw new TypeError('verifySettlement adapter is required');
    if (!Number.isInteger(maxQueueSize) || maxQueueSize < 1) throw new TypeError('maxQueueSize must be positive');
    if (!Number.isFinite(priceTolerance) || priceTolerance < 0) throw new TypeError('priceTolerance must be non-negative');

    this.outcomeStore = outcomeStore;
    this.submitPaperOrder = submitPaperOrder;
    this.persistExecution = persistExecution;
    this.verifySettlement = verifySettlement;
    this.getRiskProfile = typeof getRiskProfile === 'function' ? getRiskProfile : null;
    this.maxQueueSize = maxQueueSize;
    this.priceTolerance = priceTolerance;
    this.queues = Object.fromEntries(STRATEGIES.map(key => [key, []]));
    this.knownSignalIds = new Set();
    this.inFlight = new Set();
  }

  enqueueSignal(signal) {
    if (!signal || !STRATEGIES.includes(signal.type)) return false;
    if (typeof signal.id !== 'string' || !signal.id.trim() || this.knownSignalIds.has(signal.id)) return false;
    const queue = this.queues[signal.type];
    if (queue.length >= this.maxQueueSize) return false;

    let mapped;
    try {
      mapped = mapExecutionTier({
        strategy: signal.type,
        side: signal.direction,
        entryPrice: signal.entry,
        atr: signal.atr
      });
    } catch (_) {
      return false;
    }

    if (!this.near(signal.stop, mapped.stopLoss) || !this.near(signal.target, mapped.takeProfit)) return false;
    if (signal.expiresAt && (!Number.isFinite(Date.parse(signal.expiresAt)) || Date.parse(signal.expiresAt) <= Date.now())) return false;

    const normalized = Object.freeze({
      ...signal,
      entry: mapped.entryPrice,
      stop: mapped.stopLoss,
      target: mapped.takeProfit,
      riskTier: mapped.riskTier,
      stopAtr: mapped.stopAtr,
      targetR: mapped.targetR,
      mode: 'paper',
      queuedAt: new Date().toISOString(),
      priority: Number.isFinite(signal.priority) ? signal.priority : 0
    });
    queue.push(normalized);
    queue.sort((a, b) => b.priority - a.priority || Date.parse(a.queuedAt) - Date.parse(b.queuedAt));
    this.knownSignalIds.add(signal.id);
    return true;
  }

  async executeNext(type, { userId, accountId } = {}) {
    if (!STRATEGIES.includes(type)) throw new TypeError('Unknown strategy queue');
    if (!userId || !accountId) throw new TypeError('authenticated userId and accountId are required');
    const signal = this.queues[type].shift();
    if (!signal) return { status: 'empty' };
    if (this.inFlight.has(signal.id)) return { status: 'already_processing', signalId: signal.id };
    this.inFlight.add(signal.id);

    try {
      if (!this.getRiskProfile) {
        this.queues[type].unshift(signal);
        return { status: 'risk_profile_unavailable', signalId: signal.id };
      }
      const riskProfile = await this.getRiskProfile({ userId, accountId });
      if (!riskProfile || riskProfile.userId !== userId || riskProfile.accountId !== accountId ||
          riskProfile.mode !== 'paper' || !Number.isFinite(riskProfile.maxRiskPercent) ||
          !Number.isFinite(riskProfile.maxDailyDrawdownPercent) || !Number.isInteger(riskProfile.maxOpenPositions)) {
        this.queues[type].unshift(signal);
        return { status: 'risk_profile_invalid', signalId: signal.id };
      }
      const execution = await this.submitPaperOrder({
        userId, accountId, signal, riskProfile, mode: 'paper',
        risk: { stop: signal.stop, target: signal.target, stopAtr: signal.stopAtr, targetR: signal.targetR }
      });
      if (!execution || !execution.tradeId || !execution.orderId) {
        throw new Error('Paper order adapter must return stable tradeId and orderId');
      }
      await this.persistExecution({
        userId, tradeId: execution.tradeId, orderId: execution.orderId,
        signalId: signal.id, strategy: type, direction: signal.direction,
        entry: signal.entry, stop: signal.stop, target: signal.target,
        status: execution.status || 'submitted', riskLevel: riskProfile.level, riskProfile, mode: 'paper'
      });
      return { status: 'submitted', signalId: signal.id, tradeId: execution.tradeId, orderId: execution.orderId };
    } catch (error) {
      return { status: 'execution_error', signalId: signal.id, error: error.message };
    } finally {
      this.inFlight.delete(signal.id);
    }
  }

  async settleTrade({ userId, tradeId, strategy, settlementReference }) {
    if (!userId || !tradeId || !STRATEGIES.includes(strategy)) throw new TypeError('authenticated user, tradeId, and valid strategy are required');
    if (!settlementReference) throw new TypeError('settlementReference is required');

    // This adapter must independently verify the external settlement. Never trust a browser-supplied win/loss.
    const verified = await this.verifySettlement({ userId, tradeId, strategy, settlementReference });
    if (!verified || verified.verified !== true ||
        !['win', 'loss', 'void'].includes(verified.outcome) ||
        !verified.settlementId || !verified.settlementSource ||
        !verified.verifiedAt || !verified.settledAt) {
      return { status: 'unverified', persisted: false };
    }

    const result = await this.outcomeStore.recordVerifiedOutcome({
      userId, tradeId, strategy, outcome: verified.outcome,
      settlementId: verified.settlementId,
      settlementSource: verified.settlementSource,
      verifiedAt: verified.verifiedAt,
      settledAt: verified.settledAt,
      realizedPnl: verified.realizedPnl,
      metadata: verified.metadata,
      verified: true
    });
    return { status: result.inserted ? 'recorded' : 'already_recorded', persisted: true, outcome: result.outcome };
  }

  async getPerformance(userId) {
    if (!userId) throw new TypeError('authenticated userId is required');
    return this.outcomeStore.getPerformance({ userId });
  }

  near(actual, expected) {
    const value = Number(actual);
    return Number.isFinite(value) && Math.abs(value - expected) <= Math.max(this.priceTolerance, Math.abs(expected) * this.priceTolerance);
  }
}

module.exports = { JarvisExecutionEngine, STRATEGIES, STRATEGY_RISK };
