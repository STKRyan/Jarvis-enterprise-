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

Defaults: Kalshi candle history starts at 2020-01-01 and continues through the current date. Polymarket imports each matched outcome token's whole market life with `interval=max` and permanent 3-hour (`10800` second) buckets, then adds a recent 60-day 5-minute series. The Polymarket API documents permanent 3-hour/12-hour history back to 2022-11-18; fine-grain history has shorter retention (at least 60 days for 5-minute data and 7 days for 1-minute data). The importer preserves each point's `resolution_seconds`, including exact settlement ticks, rather than assuming uniform spacing. Repeated per-point Polymarket metadata is compact (outcome, resolution state, slug, and end date) so the 5GB production database is not filled with a duplicate full market JSON object on every observation. Set `--recent-days` to adjust the fine-grain window and `--fidelity` to `1`, `5`, `30`, `180`, or `720` minutes (the supported API bucket tiers). Gamma market metadata supplies each outcome token ID. Lifetime requests use `interval=max`; recent explicit windows are split into 14-day chunks and cursor-paginated. The retired CLOB `/prices-history` route is not used.

## Storage and safety

Creates market_probability_history and market_ingest_runs only when absent. PostgreSQL mode uses the existing DATABASE_URL and creates only these dedicated tables; never point it at production until a verified backup exists. It never drops or truncates tables. Composite-key inserts are idempotent. PostgreSQL mode is intended for a controlled one-off backfill or a scheduled worker after deployment review; confirm the destination database and backup before running it. Use `--expected-database` to abort before schema creation if the connected database name is not the expected target. The default PostgreSQL size guard stops the import at 4.0 GB of database size, leaving headroom on a 5 GB allocation; adjust with `--max-db-size-gb` or set it to `0` only when intentionally disabling the guard. Probabilities are decimal values from 0 to 1; out-of-range values are rejected, not blindly divided by 100. Timestamps are stored as UTC-naive timestamps and must be interpreted as UTC.

Market matching is heuristic: inspect dry-run results and titles before relying on imported data. Historical candles do not reconstruct order-book depth, liquidity, or fills. Do not run a production backfill until the destination database and backup are verified and a controlled execution path is approved.

## Tests

    python -m unittest test/test_market_ingest.py


## Website history panel

The Express app mounts a read-only history API at `/api/market-history/summary` and `/api/market-history/series`. The public dashboard loads `/market-history.js`, which adds a Historical Data panel with asset/provider selection, latest observation summaries, a probability chart, and recent rows. The API reads only the dedicated `market_probability_history` table and does not place orders.

The panel will show an explicit empty/not-imported state until the PostgreSQL importer has populated the tables. Run the importer only after verifying the intended Render database and its backup. Do not assume local SQLite/DuckDB files are visible to the deployed website.
