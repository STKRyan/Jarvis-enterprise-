# Jarvis 3.0 — THE GOAT HUD

A responsive, single-page HTML market dashboard with a dark HUD aesthetic.

## Included
- Two-by-two desktop panel grid: price chart, Level 2 order book, threat radar, terminal.
- Animated falling Bitcoin-whale background and THE GOAT watermark with angel/devil accents.
- Separate 5-minute and 15-minute signal banners and countdowns.
- Mobile responsive layout.

## Important
This repository currently contains a **front-end demo**. Prices, order-book depth, threat values, and BUY/SELL labels are simulated. It does not connect to an exchange, place trades, or produce verified market calls. Connect authenticated market-data services and a validated signal engine before relying on any live values.

## Run locally
Open `index.html` in a browser. No build step or dependencies are required.

## Free hosting
This is a static site and can be hosted on a free static-site tier. Configure the repository root as the publish directory and leave the build command empty.


## JARVIS 3.0 engine and chart foundation

The `feature/jarvis-3-engine-architecture` branch contains an additive paper-only engine foundation:
- Independent 5m and 15m scheduler loops and locks.
- Eight analytical result modules and an independent veto gate.
- `src/client/TradingChart.jsx`: reusable React Lightweight Charts component with seven-asset selection and 5m/15m chart subscriptions.
- `src/market/stream.js`: same-origin WebSocket relay at `/ws/market?asset=BTC%2FUSDT&timeframe=5m`.
- The chart selector only changes the chart subscription; it does not stop or reconfigure either analysis engine.

### WebSocket feed contract

The browser connects to the same Render host using `ws://` locally or `wss://` behind HTTPS. The server validates the asset and timeframe, then reports that it is waiting for the first validated CoinGecko observation. The CoinGecko REST adapter polls all seven supported assets every 15 seconds and calls `publishCandle({ asset, timeframe, candle })` for both independent chart timeframes.

Candles are sampled-price OHLC buckets derived from CoinGecko's timestamped USD spot-price observations. They are not exchange tick-level candles, and no historical candles are fabricated or backfilled. A stale or invalid response is rejected and the feed status/error is exposed by `/health`.

### Current integration boundary

The existing static HTML dashboard now contains a React mount point for `TradingChart`; Vite bundles the React component to `public/assets/jarvis-chart.js` during `npm run build`. Install dependencies with `npm install`, run `npm run check`, and run `npm run build` before deployment. The dashboard will receive new candles only after a successful CoinGecko poll.


## CoinGecko → Express → WebSocket → React chart

The backend now polls CoinGecko's `/simple/price` REST endpoint for all seven supported assets in one request every 15 seconds. It validates positive prices and source timestamps, rejects observations older than three minutes, and aggregates observed spot prices into separate 5-minute and 15-minute OHLC buckets. These are sampled-price candles, not exchange tick-level OHLC candles; the UI labels the limitation in the health payload.

Express owns the HTTP server and the same-origin WebSocket endpoint. The CoinGecko adapter publishes validated updates through `publishCandle`; the relay broadcasts only to clients subscribed to the matching asset and timeframe. No exchange WebSocket connections or Redis service are introduced. Chart asset/timeframe changes affect only the chart subscription and do not alter the two server-side analysis schedulers.

### Dashboard build and deployment

- Run `npm install` to install the React/Vite build toolchain.
- Run `npm run build` to create `public/assets/jarvis-chart.js`.
- Start with `npm start`; Express serves the dashboard and the bundled React chart.
- Render build command: `npm install && npm run build`.
- Render start command: `npm start`.
- Optional CoinGecko credentials: set `COINGECKO_DEMO_API_KEY` or `COINGECKO_PRO_API_KEY` as a Render environment variable. The public API may work without a key subject to its current rate limits. Never commit API keys.
- Check live adapter state at `/health`, under `priceFeed`. WebSocket status is available under `marketStream`.

The first candle appears after the first successful CoinGecko poll. There is no fabricated historical backfill. A provider error or stale response leaves the chart without new candles and is exposed through `/health`; it is not represented as a live feed.


## Prioritized event and confidence overlay

- `src/trading/engine.js` now returns an individual confidence/direction/weight score for each analytical brain, plus a separate consensus confidence and veto result.
- Engine evaluations can emit `WHALE_VOLUME_SPIKE`, `LIQUIDITY_SWEEP`, `WHALE_CASCADE`, `RUG_PULL_WARNING`, and low-priority paper-signal events.
- A whale-volume event means unusually high candle volume only; it does **not** prove whale attribution. Whale cascade and rug-pull warnings require explicit flags from a trusted upstream detector and are not inferred from CoinGecko spot prices.
- `src/events/eventBus.js` provides an asynchronous bounded priority queue. CRITICAL events are dispatched before HIGH, NORMAL, and LOW events, with short duplicate suppression.
- The Express WebSocket server exposes `/ws/events` for the UI event overlay. The existing `/ws/market` candle channel remains separate.
- The React overlay includes per-market visual and voice preferences (stored in that browser), event-specific motion, a critical red rug-pull warning, and per-brain confidence bars. Voice alerts are off by default and require the user to enable them.
- Priority-aware voice handling prevents a lower-priority alert from interrupting a higher-priority alert.

### Important event-data boundaries

The CoinGecko REST adapter supplies sampled USD spot-price observations only. It does not provide the order book, exchange-level trade flow, or verified whale wallet activity used to prove whale cascades or rug pulls. The current scheduler still waits for a validated OHLCV market-data adapter, so unattended autonomous scans and paper entries/exits are not active merely because the UI event overlay is connected. Event detections occur when the engine receives a valid evaluation request or a future validated scheduler adapter supplies candles/context.

The displayed confidence scores are heuristic outputs from the current generic brain rules; they are not trained or statistically calibrated probabilities. King's proprietary five-candle rules remain unimplemented until their exact definitions are provided.

### Paper ledger and money movement

The current trade-record API is a paper-trade journal with a per-entry amount limit. It is not an internal matching engine, bank account, deposit/withdrawal system, or settlement oracle. No real deposits, betting, custody, or withdrawals are implemented. Any future live-money ledger or oracle settlement design requires separate legal, security, reconciliation, and provider verification before implementation.


## Paper order panel, position tracker, and custody policy display
- The dashboard now provides manual paper orders with market/timeframe/side selection, $1/$5/$10 paper sizing, editable entry price, quick take-profit presets, and stop-loss presets.
- The JARVIS autonomous toggle is visibly locked until a validated OHLCV market-data adapter is connected and the independent 5m/15m schedulers can safely evaluate live market candles.
- Open paper positions are available from `GET /api/paper/trades?outcome=OPEN`; the dashboard calculates indicative unrealized PnL from the latest CoinGecko USD spot observation. This is a paper notional estimate, not an exchange fill or realized PnL.
- The Jarvis feed listens to the existing `/ws/events` stream and displays analysis, risk and paper-signal events as they arrive.
- The custody panel documents the requested policy proposal: a deposit cap in the $100–$200 range, manual withdrawal hold review above $500, isolated internal ledgers, and decentralized oracle validation before any future balance update.
- Custody remains deliberately unimplemented: no deposits, withdrawals, user cash balances, real-money bets, or Chainlink integration exist. The displayed policy is not an active funds-control mechanism.

### Paper order boundaries
- Paper orders are capped at $10 per entry by the existing API. They are stored in the separate JARVIS paper-trade table/memory store.
- The current position tracker is read-only after order creation; it does not auto-close positions or execute stops/targets. Target and stop values are recorded as paper reference levels only.
- CoinGecko spot prices are used only for indicative display calculations. They are not used to settle or update any cash balance.