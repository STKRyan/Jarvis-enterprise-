# Jarvis 3.0 command-center and learning requirements

This specification extends the nine-brain paper engine. It does not authorize live-money execution.

## Visual command center
- Dark glass terminal with layered animated CSS atmosphere, falling Bitcoin glyphs, whale backdrop, devil/angel accents, fire/ray lighting, and crowned goat centerpiece.
- Demon/bearish calls use red; confirmed bullish Call indicators use green. Never color a prediction as confirmed unless supported by verified inputs.
- Reduced-motion accessibility and responsive desktop/mobile layouts are mandatory.
- UI labels must distinguish simulated/demo values from verified live feed values.

## Assets, thresholds, and portfolio
- Asset filters are user-controlled and cover BTC, ETH, SOL, DOGE, BNB, HYPE, XRP, Gold, Silver, and Oil.
- Major-move alert threshold defaults to USD 100,000 and cannot be configured below USD 100,000. Clarify the monitored metric (portfolio notional, price move, or aggregate flow) in the backend configuration before enabling the alert; do not silently interpret this threshold as a percentage.
- Portfolio tracker must include every supported asset and show position side, timeframe, initial BUY/SELL/HOLD call, confidence, entry, stop, target, unrealized paper P&L, realized P&L, and settlement status.
- Initial call is a distinct immutable record. Subsequent hold/flip decisions are separate timestamped events.

## Notification switchboard and voice
- Individual user-controlled switches for each asset, crypto/commodity category, initial calls, hold changes, scalps, snipes, flips, Demon warnings, major moves, learning events, win chimes, loss alerts, voice interaction, and portfolio changes.
- Provide master mute, per-channel enable/disable, volume control, and a user-initiated sound test.
- Browser audio must be generated only after user interaction and respect mute/volume settings. Winning chimes and visual win effects fire only after verified settlement.
- Voice interaction is opt-in, permission-aware, and never bypasses the paper-only execution boundary.

## Continuous learning and historical integration
- Integrate historical evidence only from authorized GitHub repositories, Render logs/services, connected PostgreSQL records, and available Discord/Crypto Radar exports. Preserve source provenance, timestamps, and import audit records.
- Reconcile duplicate records by stable source identifiers. Never overwrite source history or reset existing performance statistics.
- Maintain independent features, outcomes, sample counts, confidence intervals, and rolling metrics for each brain, market, strategy, and timeframe.
- Process new market events asynchronously with low latency; millisecond-scale evaluation is a performance target only where feed cadence and measured infrastructure support it. Do not promise millisecond end-to-end learning or treat repeated ticks as independent training examples.
- Reweight strategies only from settled, verified outcomes and validated rolling/out-of-sample evaluation. Persist every proposed and accepted weight change with old/new weights, sample window, reason, model version, and timestamp.
- Use a shadow-evaluation period before promoted weights affect paper decisions. Learning may not alter kill switches, loss caps, position limits, stale-data checks, or veto constraints.
- Keep the service continuously running under supervisor/process management with health checks and reconnect handling. Continuous operation does not mean ignoring risk pauses: strategy-level pauses and global kill switch remain mandatory.

## Access control
- The configured owner/admin identity is rneal024@gmail.com.
- Enforce owner/admin access on the server using authenticated sessions and role checks. Never rely on frontend-only visibility rules or an email string supplied by the browser.
- Do not grant administrative access solely because a request body contains the configured email. Verify identity against the account/session provider and audit privileged actions.

## Operational safety and acceptance
- Paper-money only. There is no live execution route in this release.
- Do not describe a feed, prediction, historical import, continuous learner, or deployment as operational until its source is connected and health is verified.
- Tests must cover filters, notification persistence, voice permissions, major-move threshold validation, portfolio event separation, settled-only learning, audit immutability, role authorization, kill switch, and independent 5m/15m state.
