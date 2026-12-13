# Context-aware Jarvis advisory layer

This is an injectable service layer, not an automatic route registration. Wire it to the existing authenticated chat route after confirming the repository's auth middleware and LLM provider. Pass the server-authenticated principal on req.user; never accept a user ID from request JSON.

The repository reads are parameterized and user-scoped. The additive migration 002 adds user ownership to new trade records and strategy/audit/event tables. Existing historical trades retain NULL user_id until ownership is verified and backfilled; they are intentionally not guessed or assigned to users.

Provide a marketData.getQuotes(markets) adapter returning { [market]: { price, observedAt, source } }. Provide an LLM complete adapter and optional user-scoped conversationStore/audit adapters. The service is advisory-only and has no order-execution dependency. Global event persistence is separate from private LLM completion.

Before enabling this against production, map the actual auth principal and existing trade ownership model, add the provider adapter, wire authenticated routes, and run migrations/tests in staging.


## Unified market workspace and risk guard

- `public/dashboard-layout.json` defines the single-page layout contract.
- `public/dashboard.js` renders incoming candle, depth, liquidity, position and risk events and reconnects with sequence replay.
- `src/realtime/market-websocket.js` is an authenticated WebSocket server adapter. It requires the host app to inject its real authentication and market authorization functions plus a WebSocketServer implementation. It is not mounted in `server.js` yet because this repository currently has no user-session authentication provider.
- `src/risk/drawdown-protocol.js` calculates configured drawdown and emits a 50%-of-remaining-position partial-profit signal at 1R.
- `src/risk/trading-gate.js` rejects new trades and calls the injected persistence hook to record a risk halt. The actual order service must call this gate before order validation/submission and must use the returned partial-take signal with its own idempotent execution path.
- `src/context/pullback-scripts.js` supplies calm, evidence-based pullback and drawdown messaging.

The drawdown limit is intentionally not hard-coded. Set a user/account-approved positive `maxDrawdownPercent`; until configured, the gate fails closed and rejects new trades. A 1R partial-profit signal is not itself a fill. Only the order/fill service may confirm execution.

The browser WebSocket client expects an authenticated `/ws/market` endpoint. Until authentication, feed adapters, WebSocket mounting, and the LLM chat route are connected, the dashboard displays waiting/disconnected states instead of fabricating live data.

## Isolated strategy queues and persistent performance

- `public/strategy-queues.js` renders four independent Snipe, Scalp, Flip, and Hold queues. It consumes `strategy.signal` events; a queue accepts only its own strategy key and signal ID.
- The browser never increments win/loss totals from individual outcome events. It accepts `strategy.performance` snapshots only, which must be read from the SQL performance view after the outcome transaction commits.
- `src/risk/execution-tiers.js` maps ATR and direction to strategy-specific stop/target levels. Defaults are Snipe 0.8 ATR stop / 1.5R target, Scalp 1.0 ATR / 1.75R, Flip 1.25 ATR / 2R, and Hold 1.5 ATR / 2.5R. Treat these as paper-mode starting parameters and validate against the actual market, volatility, fees, and account limits before any live use.
- `src/performance/outcome-store.js` writes only verified, settled outcomes. The authenticated route must supply `userId` from the server-side principal, never from browser JSON. The verifier must supply a stable trade ID, settlement ID/source, and verified/settled timestamps. Unique constraints make repeat delivery idempotent.
- `database/migrations/003_strategy_performance.sql` adds an append-only outcome ledger and a SQL view that derives wins, losses, win rate, and realized P&L from persisted records. Do not initialize counters to zero on process startup or overwrite historical outcomes.
- After recording an outcome, the trusted backend should query `getPerformance({ userId: principal.userId })` and publish the returned rows as a private `strategy.performance` event to that same user. Publish `strategy.signal` only to clients authorized for the subscribed market. The existing websocket adapter is still not mounted in `server.js`; auth, settlement verification, DB pool, feed publisher, and private performance delivery must be wired before the dashboard receives live strategy data.
- No production migration, real-money order, or deployment was performed as part of this change. Keep execution in paper mode until staging tests and explicit authorization are complete.


## Guarded execution engine

- `src/execution/jarvis-execution-engine.js` is the CommonJS implementation compatible with this repository's current Node 22 / Express setup (the project does not currently compile TypeScript).
- It maintains separate in-process signal queues, validates both stop-loss and take-profit against the canonical ATR tier mapper, rejects duplicate signal IDs during the process lifetime, and submits only through an explicitly injected paper-order adapter.
- A successful paper-order submission is never recorded as a win. `settleTrade` calls an injected trusted settlement verifier and writes a performance outcome only when verified settlement evidence is returned; the existing PostgreSQL outcome store enforces persistent idempotency.
- The queue itself is in-memory and is not restored after restart. Verified outcomes and performance history are database-backed and survive restarts. If queued signals must survive restarts too, add a separate durable queue table/worker rather than treating process memory as persistent state.
- The engine is not mounted into `server.js` or connected to a live order path. The host must supply authenticated user identity, a durable execution-record adapter, a paper-order adapter, and a trusted external settlement verifier. Live execution remains disabled.


## Seven-market selector, risk profiles, and Radar

- The browser now offers BTC, ETH, SOL, DOGE, BNB, HYPE, and XRP multi-selection, with independent 5m/15m timeframe selection. The WebSocket adapter replaces the prior market subscription set on each selection and filters events by timeframe.
- The Radar workspace renders RSI, TRAMA, price, candles, timeframe, and source timestamp only when the market publisher supplies a `market.radar` event. It shows a stale/no-feed state rather than inventing indicator values. Zoom and pan controls operate on received candle data.
- `src/risk/risk-profile.js` validates Low, Moderate, and High profiles against the authenticated principal, account ownership, configured account risk cap, daily drawdown limit, and open-position cap. It fails closed when account configuration is missing or does not match the principal.
- The execution engine now requires an injected server-side `getRiskProfile({userId, accountId})` provider before paper-order submission. The profile must match the authenticated user/account and explicitly remain in paper mode. It is passed to the paper adapter and recorded with the execution.
- Important integration boundary: this repository still has no authentication/session provider, database-backed account risk-settings adapter, WebSocket server mounted in `server.js`, or market publisher producing `market.radar`. The risk selector will report that a profile was not applied until the authenticated API adapter is connected. Radar will show waiting states until a real publisher supplies values. The UI controls do not create fake data or bypass server-side authorization.
- No production database migration or live-money execution is performed by these additions. The existing production service must not be resumed against an unverified branch or incomplete integration.
