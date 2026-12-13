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

The browser connects to the same Render host using `ws://` locally or `wss://` behind HTTPS. The server validates the asset and timeframe and initially reports `WAITING_FOR_MARKET_DATA_ADAPTER`. It deliberately does not fabricate candles.

A validated upstream market-data adapter must call `publishCandle({ asset, timeframe, candle })` from `src/market/stream.js` with:
`candle = { timestamp, open, high, low, close }`.
Timestamp may be Unix milliseconds or seconds. The adapter must normalize OHLC values, deduplicate updates, and only publish completed/valid market observations. No upstream provider is configured in this repository yet.

### Current integration boundary

The repository's deployed page remains the existing static HTML dashboard; it does not yet contain a React/Vite application entry point mounting `TradingChart`. The component is committed as reusable source, not yet rendered in the deployed UI. Install dependencies with `npm install`; run `npm run check` for the configured Node syntax checks. Real-time chart candles will remain unavailable until a genuine data adapter is configured.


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
