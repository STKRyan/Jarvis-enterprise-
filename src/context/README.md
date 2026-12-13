# Context-aware Jarvis advisory layer

This is an injectable service layer, not an automatic route registration. Wire it to the existing authenticated chat route after confirming the repository's auth middleware and LLM provider. Pass the server-authenticated principal on req.user; never accept a user ID from request JSON.

The repository reads are parameterized and user-scoped. The additive migration 002 adds user ownership to new trade records and strategy/audit/event tables. Existing historical trades retain NULL user_id until ownership is verified and backfilled; they are intentionally not guessed or assigned to users.

Provide a marketData.getQuotes(markets) adapter returning { [market]: { price, observedAt, source } }. Provide an LLM complete adapter and optional user-scoped conversationStore/audit adapters. The service is advisory-only and has no order-execution dependency. Global event persistence is separate from private LLM completion.

Before enabling this against production, map the actual auth principal and existing trade ownership model, add the provider adapter, wire authenticated routes, and run migrations/tests in staging.
