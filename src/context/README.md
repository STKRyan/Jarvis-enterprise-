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