# Jarvis historical market ingestion

scripts/market_ingest.py imports public Kalshi and Polymarket historical prediction prices into a local SQLite or optional DuckDB file. It does not place trades, generate calls, or write to Jarvis account tables.

Assets: BTC, ETH, SOL, XRP, ZEC, HYPE, DOGE, BNB, GOLD, SILVER, OIL. Discovery uses whole-word aliases against market titles, descriptions, and tickers. Ambiguous markets are skipped.

## Run

    python scripts/market_ingest.py --db data/jarvis_market_history.sqlite
    pip install duckdb
    python scripts/market_ingest.py --backend duckdb --db data/history.duckdb --assets BTC ETH GOLD
    python scripts/market_ingest.py --dry-run --assets BTC
    python scripts/market_ingest.py --providers polymarket --assets BTC ETH

Defaults: last 30 days, 60-minute Kalshi candles, 60-minute Polymarket fidelity. Kalshi candle periods are chunked below 5,000 per request. Polymarket CLOB prices-history calls use Gamma market metadata to obtain outcome token IDs and are split into 15-day windows. Public read endpoints need no API keys.

## Storage and safety

Creates market_probability_history and market_ingest_runs only when absent. It never drops or truncates tables. Composite-key inserts are idempotent. Probabilities are decimal values from 0 to 1; out-of-range values are rejected, not blindly divided by 100. Timestamps are stored as UTC-naive timestamps and must be interpreted as UTC.

Market matching is heuristic: inspect dry-run results and titles before relying on imported data. Historical candles do not reconstruct order-book depth, liquidity, or fills. Use a local database file; do not point this script at production databases.

## Tests

    python -m unittest test/test_market_ingest.py
