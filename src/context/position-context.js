'use strict';

// All account reads are scoped by the authenticated user ID and parameterized.
const CONTEXT_VERSION = 'jarvis-context-v1';

function authenticatedUserId(req) {
  const id = req && req.user && (req.user.id || req.user.sub);
  if (typeof id !== 'string' || !id.trim()) {
    const error = new Error('Authentication required');
    error.statusCode = 401;
    throw error;
  }
  return id;
}

function createPositionContextRepository({ db, marketData, clock = () => new Date() }) {
  if (!db || typeof db.query !== 'function') throw new TypeError('A PostgreSQL-compatible db.query is required');

  async function load(userId) {
    const [positions, strategies, engine, alerts, orders, tradeEvents] = await Promise.all([
      db.query(`
        SELECT t.id AS trade_id, p.id AS position_id, t.market, t.timeframe, t.direction,
          t.status AS trade_status, p.status AS position_status, t.execution_mode,
          t.entry_price, p.average_entry, p.quantity, t.stop_loss, t.take_profit,
          t.invalidation_price, t.strategy_key, t.original_thesis,
          p.mark_price, p.unrealized_pnl, p.opened_at, p.closed_at
        FROM trades t JOIN trade_positions p ON p.trade_id=t.id
        WHERE t.user_id=$1 AND t.status='open' AND p.status='open'
        ORDER BY p.opened_at DESC
      `, [userId]),
      db.query(`SELECT strategy_key,rules,risk_limits,updated_at FROM user_strategy_rules
        WHERE user_id=$1 AND is_active=TRUE ORDER BY updated_at DESC`, [userId]),
      db.query(`SELECT execution_mode,safety_mode,autonomous_execution,last_heartbeat,updated_at
        FROM engine_state WHERE id=1`),
      db.query(`SELECT trade_id,event_key,alert_type,payload,created_at FROM jarvis_position_alerts
        WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`, [userId]),
      db.query(`SELECT o.id,o.trade_id,o.order_type,o.requested_price,o.executed_price,o.quantity,
          o.status,o.max_slippage_bps,o.actual_slippage_bps,o.created_at,o.updated_at
        FROM execution_orders o JOIN trades t ON t.id=o.trade_id
        WHERE t.user_id=$1 AND o.status IN ('created','validated','submitted','partially_filled')
        ORDER BY o.created_at DESC LIMIT 50`, [userId]),
      db.query(`SELECT e.trade_id,e.event_type,e.outcome,e.details,e.created_at
        FROM trade_events e JOIN trades t ON t.id=e.trade_id
        WHERE t.user_id=$1 ORDER BY e.created_at DESC LIMIT 30`, [userId])
    ]);

    const rawPositions = positions.rows || [];
    const markets = [...new Set(rawPositions.map(p => p.market).filter(Boolean))];
    const quotes = marketData && markets.length
      ? await marketData.getQuotes(markets)
      : {};
    const now = clock();
    const enriched = rawPositions.map(p => {
      const quote = quotes && quotes[p.market];
      const price = quote && Number.isFinite(Number(quote.price)) ? Number(quote.price) : null;
      const entry = Number(p.average_entry ?? p.entry_price);
      const qty = Number(p.quantity);
      const pnl = price !== null && Number.isFinite(entry) && Number.isFinite(qty)
        ? (p.direction === 'short' || p.direction === 'down' ? (entry - price) : (price - entry)) * qty
        : (p.unrealized_pnl == null ? null : Number(p.unrealized_pnl));
      const quoteTime = quote && quote.observedAt ? new Date(quote.observedAt) : null;
      const ageMs = quoteTime && Number.isFinite(quoteTime.getTime()) ? Math.max(0, now - quoteTime) : null;
      const stop = Number(p.stop_loss);
      const oneR = Number.isFinite(entry) && Number.isFinite(stop)
        ? (p.direction === 'short' || p.direction === 'down' ? entry - (stop - entry) : entry + (entry - stop))
        : null;
      return {
        ...p,
        entryPrice: Number.isFinite(entry) ? entry : null,
        stopLoss: Number.isFinite(stop) ? stop : null,
        takeProfit: p.take_profit == null ? null : Number(p.take_profit),
        takeProfit1R: oneR,
        averageEntryPrice: Number.isFinite(entry) ? entry : null,
        quantity: Number.isFinite(qty) ? qty : null,
        currentPrice: price,
        unrealizedPnl: pnl,
        unrealizedPnlPercent: price !== null && entry > 0
          ? ((p.direction === 'short' || p.direction === 'down' ? entry - price : price - entry) / entry) * 100
          : null,
        marketDataObservedAt: quoteTime ? quoteTime.toISOString() : null,
        marketDataAgeMs: ageMs,
        marketDataStale: ageMs === null || ageMs > 3000,
        marketDataSource: quote && quote.source ? quote.source : null
      };
    });

    const state = engine.rows && engine.rows[0] ? engine.rows[0] : null;
    return {
      version: CONTEXT_VERSION,
      capturedAt: now.toISOString(),
      userId,
      positions: enriched,
      positionState: state && state.safety_mode !== 'normal' ? 'safety_paused'
        : enriched.length ? 'holding' : 'no_open_position',
      strategies: strategies.rows || [],
      orders: orders.rows || [],
      recentTradeEvents: tradeEvents.rows || [],
      engine: state || { execution_mode: 'unknown', safety_mode: 'unknown', autonomous_execution: false },
      recentAlerts: alerts.rows || [],
      dataQuality: {
        marketQuotesAvailable: markets.length === 0 || Object.keys(quotes || {}).length > 0,
        staleMarkets: enriched.filter(p => p.marketDataStale).map(p => p.market)
      }
    };
  }

  return { load };
}

module.exports = { CONTEXT_VERSION, authenticatedUserId, createPositionContextRepository };
