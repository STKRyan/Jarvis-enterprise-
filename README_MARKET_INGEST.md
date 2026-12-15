# Jarvis historical market ingestion

scripts/market_ingest.py imports public Kalshi and Polymarket historical prediction prices into SQLite, DuckDB, or the Jarvis PostgreSQL database. PostgreSQL mode creates only the two dedicated market-history tables if absent; it does not alter user, subscription, wallet, authentication, or trading tables. It does not place trades or generate calls.

Assets: BTC, ETH, SOL, XRP, ZEC, HYPE, DOGE, BNB, GOLD, SILVER, OIL. Discovery uses whole-word aliases against market titles, descriptions, and tickers. Ambiguous markets are skipped.

## Run

    python scripts/market_ingest.py --db data/jarvis_market_history.sqlite
    pip install duckdb
    python scripts/market_ingest.py --backend duckdb --db data/history.duckdb --assets BTC ETH GOLD
    pip install 'psycopg[binary]>=3.2,<4'
    DATABASE_URL="$DATABASE_URL" python scripts/market_ingest.py --backend postgres --assets BTC ETH GOLD
    python scripts/market_ingest.py --dry-run --assets BTC
    python scripts/market_ingest.py --providers polymarket --assets BTC ETH

Defaults: last 30 days, 60-minute Kalshi candles, 60-minute Polymarket fidelity. Kalshi candle periods are chunked below 5,000 per request. Polymarket CLOB prices-history calls use Gamma market metadata to obtain outcome token IDs and are split into 15-day windows. Public read endpoints need no API keys.

## Storage and safety

Creates market_probability_history and market_ingest_runs only when absent. PostgreSQL mode uses the existing DATABASE_URL and creates only these dedicated tables; never point it at production until a verified backup exists. It never drops or truncates tables. Composite-key inserts are idempotent. PostgreSQL mode is intended for a controlled one-off backfill or a scheduled worker after deployment review. Probabilities are decimal values from 0 to 1; out-of-range values are rejected, not blindly divided by 100. Timestamps are stored as UTC-naive timestamps and must be interpreted as UTC.

Market matching is heuristic: inspect dry-run results and titles before relying on imported data. Historical candles do not reconstruct order-book depth, liquidity, or fills. Use a local database file; do not point this script at production databases.

## Tests

    python -m unittest test/test_market_ingest.py


## Website history panel

The Express app mounts a read-only history API at `/api/market-history/summary` and `/api/market-history/series`. The public dashboard loads `/market-history.js`, which adds a Historical Data panel with asset/provider selection, latest observation summaries, a probability chart, and recent rows. The API reads only the dedicated `market_probability_history` table and does not place orders.

The panel will show an explicit empty/not-imported state until the PostgreSQL importer has populated the tables. Run the importer only after verifying the intended Render database and its backup. Do not assume local SQLite/DuckDB files are visible to the deployed website.
