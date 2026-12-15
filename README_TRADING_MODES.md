# Owner-controlled trading modes

This change introduces a fail-closed trading-mode policy foundation. It is not an exchange execution adapter and does not place orders.

## Modes

- `paper`: simulated calls and fills only.
- `shadow`: use live market data to record the orders Jarvis would propose, with simulated fills and P&L. No exchange order is sent.
- `live`: eligible only after owner authentication and explicit approval, verified exchange account and trading permission, configured risk limits, a healthy exchange connection, and an inactive emergency stop.

An owner can request live mode at any time; the system does not impose an arbitrary minimum paper-call count in this policy. If any live prerequisite is missing, the effective mode falls back to `shadow`, never to live execution.

## Critical integration work still required

This policy must be wired into the authenticated owner dashboard and persistent settings, then enforced immediately before every exchange order. A separate Polymarket order adapter, account authorization flow, idempotency, fill reconciliation, loss limits, and emergency-stop endpoint are required before any live execution can be enabled. Kalshi paper trading and market-data ingestion must remain independent from Polymarket order routing.

Do not treat a green UI indicator as permission to trade. Never store exchange secrets in browser code or commit them to the repository. Use the provider's supported secure authorization mechanism and least-privilege credentials.
