# Enterprise upgrade implementation notes

This branch is a non-production, fail-closed foundation for the Jarvis Enterprises upgrade.

## What this change adds

- `services/tradingSafety.js`: pure eligibility validation for the $1,500 Standard and $6,000 Premium settled-balance thresholds, 100 completed paper calls, verified identity/PIN/provider funding, explicit owner authorization, explicit live-mode activation, and kill-switch state. It fails closed and never places orders.
- `modelPaperFill()`: a paper-only fill estimator using a contemporaneous bid/ask quote, configurable slippage, and fee rate. It marks its output `modelOnly: true`; it is not an exchange fill.
- `database/migrations/004_enterprise_wallet_and_trading_safety.sql`: additive tables for PIN/2FA metadata, wallet balances and provider-referenced ledger entries, completed paper calls, and owner live-mode authorization. Existing tables and historical rows are untouched.
- `public/jarvis-enterprise-upgrade.js`: accessible arcade signal animations, reduced-motion support, and a serialized Web Audio playback queue with a user-adjustable playback rate. The existing synthesized MP3 playback falls back to the original HTMLAudio path if Web Audio is unavailable.
- `test/trading-safety.test.js`: fail-closed threshold and paper-fill tests.

## Important current repository limitations

The current app is a Node/Express website with in-memory browser-assistant sessions. The README describes the market dashboard as a front-end demo; its displayed market values and calls are simulated, and the existing analysis package only analyzes caller-supplied candles. The current package does not include a PostgreSQL client, a durable user-authentication implementation, a payment-provider deposit-verification webhook, or an authenticated exchange execution adapter.

For that reason this branch deliberately does **not**:
- invent account balances or claim that a deposit has settled;
- accept/store raw passwords, plaintext PINs, or unencrypted TOTP secrets;
- claim 100 verified completed paper calls without a durable source of truth;
- connect a real-money exchange router or enable live execution;
- label simulated market values as live;
- replace Discord voice or the existing assistant routes.

The migration is not run automatically. Before applying it, take and verify a database backup, inspect the target schema, and have the migration reviewed. The application still needs a selected durable identity provider/auth implementation, password hashing and PIN-verification flows, encrypted TOTP secret management, a verified payment-provider webhook, database transaction/reconciliation logic, and a real authenticated market-data source before wallet gates can be considered production-ready.

## Paper/live parity boundary

Signal generation can eventually be shared, but actual exchange fills cannot be guaranteed to match a paper model. Live execution has venue-specific latency, queue position, partial fills, rejections, fees, and market impact. The paper estimator is explicitly an estimate. Any future live adapter must independently validate account authorization and risk limits at order time, and fail closed to paper mode when any prerequisite or feed health check fails.

## Validation and deployment

Run:

```sh
npm test
```

Review the migration and UI on a staging environment first. This branch is intended for a draft pull request; it is not merged into `main`, the database migration is not applied, and no Render deployment is triggered. Real-money routing remains disabled.
