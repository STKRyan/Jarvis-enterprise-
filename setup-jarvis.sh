#!/usr/bin/env bash
# JARVIS ENTERPRISES 3.0 — non-destructive one-command setup
# Run from repository root: bash ./setup-jarvis.sh
set -Eeuo pipefail
IFS=$'\n\t'
ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="$ROOT/.jarvis-setup-backups/$STAMP"
REPORT="$ROOT/JARVIS_SETUP_REPORT.txt"
MIGRATION="$ROOT/database/migrations/001_jarvis_core.sql"
WARNINGS=()
SUCCESSES=()
log(){ printf '[JARVIS] %s\n' "$*"; }
ok(){ SUCCESSES+=("$*"); log "OK: $*"; }
warn(){ WARNINGS+=("$*"); log "WARNING: $*" >&2; }
fail(){ log "ERROR: $*" >&2; exit 1; }
trap 'code=$?; log "Stopped at line $LINENO (exit $code). No intentional database deletion/reset was performed."; exit "$code"' ERR

[[ -f package.json ]] || fail "Run this script from the repository root (package.json missing)."
command -v node >/dev/null || fail "Node.js is required."
command -v npm >/dev/null || fail "npm is required for package-manager detection."
PROJECT="$(node -p "require('./package.json').name || 'unknown'")"
log "Inspecting $PROJECT; Node $(node --version)."
for f in package.json package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml; do
  if [[ -f "$f" ]]; then mkdir -p "$BACKUP_DIR/$(dirname "$f")"; cp -p "$f" "$BACKUP_DIR/$f"; fi
done
if [[ -f pnpm-lock.yaml ]]; then PM=pnpm; elif [[ -f yarn.lock ]]; then PM=yarn; else PM=npm; fi
log "Package manager: $PM"

for d in src/database src/wallet src/execution src/radar src/market src/safety src/trading src/audit database/migrations; do mkdir -p "$d"; done
ok "Created/verified requested project directories."

if ! node -e "const p=require('./package.json');process.exit(p.dependencies?.pg||p.devDependencies?.pg?0:1)"; then
  case "$PM" in
    pnpm) command -v pnpm >/dev/null || fail "pnpm is required by the existing lockfile."; pnpm add pg ;;
    yarn) command -v yarn >/dev/null || fail "yarn is required by the existing lockfile."; yarn add pg ;;
    npm) npm install --save pg ;;
  esac
fi
ok "PostgreSQL driver is available."

if [[ -f .env.example ]]; then
  mkdir -p "$BACKUP_DIR"
  cp -p .env.example "$BACKUP_DIR/.env.example"
fi
if [[ ! -f .env.example ]]; then
cat > .env.example <<'ENV'
# Placeholder values only. Set actual secrets in Render, never commit them.
DATABASE_URL=
EXECUTION_MODE=paper
AUTONOMOUS_EXECUTION_ENABLED=false
RADAR_ENABLED=true
MARKET_DATA_MAX_AGE_MS=3000
MAX_API_LATENCY_MS=1500
MAX_ORACLE_AGE_SECONDS=120
MAX_ORACLE_DEVIATION_BPS=100
MAX_SLIPPAGE_BPS=50
ENV
else
  for line in 'DATABASE_URL=' 'EXECUTION_MODE=paper' 'AUTONOMOUS_EXECUTION_ENABLED=false' 'RADAR_ENABLED=true' 'MARKET_DATA_MAX_AGE_MS=3000' 'MAX_API_LATENCY_MS=1500' 'MAX_ORACLE_AGE_SECONDS=120' 'MAX_ORACLE_DEVIATION_BPS=100' 'MAX_SLIPPAGE_BPS=50'; do
    key="\${line%%=*}"; grep -qE "^[[:space:]]*$key=" .env.example || printf '%s\n' "$line" >> .env.example
  done
fi
ok "Environment example prepared without copying secrets."

# Never overwrite a migration already present in the repository.
if [[ ! -f "$MIGRATION" ]]; then
cat > "$MIGRATION" <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS schema_migrations(version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

CREATE TABLE IF NOT EXISTS wallets(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL,
 wallet_type TEXT NOT NULL DEFAULT 'internal_paper' CHECK(wallet_type IN ('internal_paper','custodial')),
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z0-9]{2,12}$'),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','frozen','closed')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS wallets_user_idx ON wallets(user_id);
CREATE TABLE IF NOT EXISTS wallet_balances(
 wallet_id UUID NOT NULL REFERENCES wallets(id), currency TEXT NOT NULL,
 available NUMERIC(24,10) NOT NULL DEFAULT 0 CHECK(available>=0),
 reserved NUMERIC(24,10) NOT NULL DEFAULT 0 CHECK(reserved>=0),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(wallet_id,currency)
);
CREATE TABLE IF NOT EXISTS ledger_accounts(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), wallet_id UUID REFERENCES wallets(id),
 account_code TEXT NOT NULL UNIQUE,
 account_type TEXT NOT NULL CHECK(account_type IN ('asset','liability','equity','income','expense')),
 currency TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ledger_transactions(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), reference_id TEXT NOT NULL UNIQUE,
 transaction_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','posted','reversed','failed')),
 metadata JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), posted_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS ledger_entries(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), transaction_id UUID NOT NULL REFERENCES ledger_transactions(id),
 account_id UUID NOT NULL REFERENCES ledger_accounts(id), currency TEXT NOT NULL,
 debit NUMERIC(24,10) NOT NULL DEFAULT 0 CHECK(debit>=0),
 credit NUMERIC(24,10) NOT NULL DEFAULT 0 CHECK(credit>=0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 CHECK((debit>0 AND credit=0) OR (credit>0 AND debit=0))
);
CREATE INDEX IF NOT EXISTS ledger_entries_tx_idx ON ledger_entries(transaction_id);
CREATE OR REPLACE FUNCTION jarvis_check_ledger_balance() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE tx UUID; bad INTEGER;
BEGIN
 tx:=COALESCE(NEW.transaction_id,OLD.transaction_id);
 SELECT COUNT(*) INTO bad FROM (
  SELECT currency FROM ledger_entries WHERE transaction_id=tx GROUP BY currency
  HAVING COUNT(*)<2 OR SUM(debit)<>SUM(credit)
 ) q;
 IF EXISTS(SELECT 1 FROM ledger_transactions WHERE id=tx AND status='posted')
 AND (bad>0 OR (SELECT COUNT(*) FROM ledger_entries WHERE transaction_id=tx)<2)
 THEN RAISE EXCEPTION 'Ledger transaction % is not balanced',tx; END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS ledger_balance_check ON ledger_entries;
CREATE CONSTRAINT TRIGGER ledger_balance_check AFTER INSERT OR UPDATE ON ledger_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION jarvis_check_ledger_balance();
CREATE OR REPLACE FUNCTION jarvis_validate_ledger_posting() RETURNS TRIGGER LANGUAGE plpgsql AS $
DECLARE entry_count INTEGER;
DECLARE unbalanced_count INTEGER;
BEGIN
 IF NEW.status = 'posted' AND OLD.status IS DISTINCT FROM 'posted' THEN
  SELECT COUNT(*) INTO entry_count FROM ledger_entries WHERE transaction_id=NEW.id;
  SELECT COUNT(*) INTO unbalanced_count FROM (
   SELECT currency FROM ledger_entries WHERE transaction_id=NEW.id GROUP BY currency
   HAVING SUM(debit)<>SUM(credit) OR COUNT(*)<2
  ) b;
  IF entry_count<2 OR unbalanced_count>0 THEN
   RAISE EXCEPTION 'Cannot post unbalanced ledger transaction %',NEW.id;
  END IF;
 END IF;
 RETURN NEW;
END $;
DROP TRIGGER IF EXISTS ledger_posting_balance_check ON ledger_transactions;
CREATE TRIGGER ledger_posting_balance_check
BEFORE UPDATE OF status ON ledger_transactions
FOR EACH ROW EXECUTE FUNCTION jarvis_validate_ledger_posting();

CREATE OR REPLACE FUNCTION jarvis_immutable_row() RETURNS TRIGGER LANGUAGE plpgsql AS $
BEGIN RAISE EXCEPTION 'Append-only record: create a compensating/reversal record'; END $$;
DROP TRIGGER IF EXISTS ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER ledger_entries_immutable BEFORE UPDATE OR DELETE ON ledger_entries
FOR EACH ROW EXECUTE FUNCTION jarvis_immutable_row();

CREATE TABLE IF NOT EXISTS deposits(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), wallet_id UUID NOT NULL REFERENCES wallets(id),
 currency TEXT NOT NULL, amount NUMERIC(24,10) NOT NULL CHECK(amount>0),
 network TEXT, external_reference TEXT UNIQUE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirming','confirmed','rejected','cancelled')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), confirmed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS withdrawals(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), wallet_id UUID NOT NULL REFERENCES wallets(id),
 currency TEXT NOT NULL, amount NUMERIC(24,10) NOT NULL CHECK(amount>0),
 destination_reference TEXT, status TEXT NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','approved','rejected','processing','completed','cancelled')),
 requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), reviewed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS oracle_observations(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), provider TEXT NOT NULL DEFAULT 'chainlink',
 feed_id TEXT NOT NULL, price NUMERIC(24,10) NOT NULL CHECK(price>0), decimals INTEGER,
 round_id NUMERIC(40,0), observed_at TIMESTAMPTZ NOT NULL,
 received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), is_stale BOOLEAN NOT NULL DEFAULT FALSE,
 metadata JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS oracle_feed_time_idx ON oracle_observations(feed_id,observed_at DESC);
CREATE TABLE IF NOT EXISTS market_snapshots(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), market TEXT NOT NULL, timeframe TEXT NOT NULL,
 price NUMERIC(24,10) NOT NULL CHECK(price>0), volume NUMERIC(24,10),
 liquidity JSONB, indicators JSONB NOT NULL DEFAULT '{}', source TEXT NOT NULL,
 observed_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS market_snapshots_idx ON market_snapshots(market,timeframe,observed_at DESC);
CREATE TABLE IF NOT EXISTS trade_signals(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), market TEXT NOT NULL,
 timeframe TEXT NOT NULL CHECK(timeframe IN ('5m','15m')),
 direction TEXT NOT NULL CHECK(direction IN ('long','short','up','down','no_call')),
 confidence NUMERIC(7,4) CHECK(confidence BETWEEN 0 AND 100),
 radar_source TEXT, brain_source TEXT, evidence JSONB NOT NULL DEFAULT '{}',
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS trade_signals_idx ON trade_signals(market,timeframe,created_at DESC);
CREATE TABLE IF NOT EXISTS trades(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), signal_id UUID REFERENCES trade_signals(id),
 market TEXT NOT NULL, timeframe TEXT NOT NULL CHECK(timeframe IN ('5m','15m')),
 direction TEXT NOT NULL, execution_mode TEXT NOT NULL DEFAULT 'paper' CHECK(execution_mode IN ('paper','live')),
 entry_price NUMERIC(24,10), exit_price NUMERIC(24,10), quantity NUMERIC(24,10),
 realized_pnl NUMERIC(24,10), status TEXT NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','open','closed','cancelled','rejected')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS trades_market_idx ON trades(market,timeframe,created_at DESC);
CREATE TABLE IF NOT EXISTS trade_positions(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), trade_id UUID NOT NULL REFERENCES trades(id),
 quantity NUMERIC(24,10) NOT NULL, average_entry NUMERIC(24,10) NOT NULL,
 mark_price NUMERIC(24,10), unrealized_pnl NUMERIC(24,10),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS trade_events(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), trade_id UUID NOT NULL REFERENCES trades(id),
 event_type TEXT NOT NULL, outcome TEXT, details JSONB NOT NULL DEFAULT '{}',
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS execution_orders(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), trade_id UUID REFERENCES trades(id),
 idempotency_key TEXT NOT NULL UNIQUE, order_type TEXT NOT NULL,
 requested_price NUMERIC(24,10), executed_price NUMERIC(24,10), quantity NUMERIC(24,10),
 max_slippage_bps INTEGER NOT NULL CHECK(max_slippage_bps BETWEEN 0 AND 10000),
 actual_slippage_bps NUMERIC(12,4), latency_ms INTEGER,
 status TEXT NOT NULL CHECK(status IN ('created','validated','submitted','partially_filled','filled','rejected','cancelled','failed')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS execution_fills(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES execution_orders(id),
 fill_price NUMERIC(24,10) NOT NULL CHECK(fill_price>0),
 fill_quantity NUMERIC(24,10) NOT NULL CHECK(fill_quantity>0),
 simulated BOOLEAN NOT NULL DEFAULT TRUE, filled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS execution_fills_order_idx ON execution_fills(order_id,filled_at);
CREATE TABLE IF NOT EXISTS safety_events(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), event_type TEXT NOT NULL,
 severity TEXT NOT NULL CHECK(severity IN ('info','warning','critical')),
 reason TEXT NOT NULL, execution_paused BOOLEAN NOT NULL DEFAULT TRUE,
 metadata JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS engine_state(
 id INTEGER PRIMARY KEY CHECK(id=1),
 execution_mode TEXT NOT NULL DEFAULT 'paper' CHECK(execution_mode IN ('paper','live')),
 safety_mode TEXT NOT NULL DEFAULT 'normal' CHECK(safety_mode IN ('normal','paused','manual')),
 radar_enabled BOOLEAN NOT NULL DEFAULT TRUE,
 autonomous_execution BOOLEAN NOT NULL DEFAULT FALSE,
 last_heartbeat TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO engine_state(id,execution_mode,safety_mode,radar_enabled,autonomous_execution)
VALUES(1,'paper','normal',TRUE,FALSE) ON CONFLICT(id) DO NOTHING;
CREATE TABLE IF NOT EXISTS execution_audit(
 id BIGSERIAL PRIMARY KEY, event_type TEXT NOT NULL, entity_type TEXT NOT NULL,
 entity_id TEXT, correlation_id TEXT, details JSONB NOT NULL DEFAULT '{}',
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS execution_audit_entity_idx ON execution_audit(entity_type,entity_id,created_at DESC);
DROP TRIGGER IF EXISTS execution_audit_immutable ON execution_audit;
CREATE TRIGGER execution_audit_immutable BEFORE UPDATE OR DELETE ON execution_audit
FOR EACH ROW EXECUTE FUNCTION jarvis_immutable_row();
SQL
  ok "Created additive, rerunnable PostgreSQL migration."
else
  ok "Existing migration preserved; not overwritten."
fi

# Add fail-closed TypeScript contracts only when those paths do not already exist.
write_new() { local f="$1"; if [[ ! -e "$f" ]]; then mkdir -p "$(dirname "$f")"; cat > "$f"; ok "Created $f"; else log "Preserving $f"; fi; }
write_new src/safety/types.ts <<'TS'
export interface HealthSnapshot {
  marketDataAgeMs: number; apiLatencyMs: number; oracleAgeSeconds: number;
  oracleDeviationBps: number; exchangeConnected: boolean;
}
export interface SafetyLimits {
  maxMarketDataAgeMs: number; maxApiLatencyMs: number;
  maxOracleAgeSeconds: number; maxOracleDeviationBps: number;
}
export type SafetyDecision = { allowed: true; mode: "paper" } |
  { allowed: false; mode: "paused"; reasons: string[] };

// Fail-closed paper gate. It cannot authorize live execution.
export function evaluatePaperSafety(h: HealthSnapshot, l: SafetyLimits): SafetyDecision {
  const reasons: string[] = [];
  if (!Number.isFinite(h.marketDataAgeMs) || h.marketDataAgeMs > l.maxMarketDataAgeMs) reasons.push("stale_market_data");
  if (!Number.isFinite(h.apiLatencyMs) || h.apiLatencyMs > l.maxApiLatencyMs) reasons.push("api_latency");
  if (!Number.isFinite(h.oracleAgeSeconds) || h.oracleAgeSeconds > l.maxOracleAgeSeconds) reasons.push("stale_oracle");
  if (!Number.isFinite(h.oracleDeviationBps) || Math.abs(h.oracleDeviationBps) > l.maxOracleDeviationBps) reasons.push("oracle_deviation");
  if (!h.exchangeConnected) reasons.push("exchange_disconnected");
  return reasons.length ? { allowed: false, mode: "paused", reasons } : { allowed: true, mode: "paper" };
}
TS
write_new src/execution/slippage.ts <<'TS'
export function withinSlippageCap(referencePrice: number, proposedPrice: number, maxBps: number): boolean {
  if (![referencePrice, proposedPrice, maxBps].every(Number.isFinite) || referencePrice <= 0 || proposedPrice <= 0 || maxBps < 0) return false;
  return Math.abs(proposedPrice - referencePrice) / referencePrice * 10_000 <= maxBps;
}
TS
write_new src/radar/types.ts <<'TS'
export interface RadarSignal {
  signalId: string; market: string; timeframe: "5m" | "15m";
  direction: "long" | "short" | "up" | "down" | "no_call";
  confidence: number; observedAt: string; evidence: Record<string, unknown>;
}
// Radar signals are inputs to validation and never bypass safety checks.
TS
write_new src/trading/timeframes.ts <<'TS'
export const TRADING_TIMEFRAMES = ["5m", "15m"] as const;
export type TradingTimeframe = (typeof TRADING_TIMEFRAMES)[number];
TS
write_new src/database/README.md <<'MD'
PostgreSQL migrations are stored in database/migrations. Run setup-jarvis.sh
after configuring DATABASE_URL. Existing records are not reset.
MD

# Do not rewrite or launch the existing Express server.
if [[ -f server.js ]]; then node --check server.js && ok "Existing server.js syntax check passed."; else warn "server.js missing; Express validation skipped."; fi
if node -e "require.resolve('express')" >/dev/null 2>&1; then ok "Express resolves."; else warn "Express is not currently resolvable."; fi
if grep -RIl --exclude-dir=node_modules --exclude-dir=.git -E 'discord.js|DISCORD_TOKEN|discord.com/api/webhooks' src server.js 2>/dev/null | grep -q .; then
  ok "Discord references detected; files left untouched."
else
  warn "No Discord bot source found in this website repository; the separate bot repository was not changed."
fi

# Database changes happen only when explicitly supplied by the operator.
if [[ -n "\${DATABASE_URL:-}" ]]; then
  node <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000, statement_timeout: 30000 });
  try {
    await c.connect();
    await c.query("SELECT pg_advisory_lock(731904221)");
    await c.query("CREATE TABLE IF NOT EXISTS schema_migrations(version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    const dir = "database/migrations";
    const migrations = fs.readdirSync(dir).filter(f => /^\\d+_[a-z0-9_-]+\\.sql$/i.test(f)).sort();
    for (const file of migrations) {
      const version = path.basename(file, ".sql");
      const exists = await c.query("SELECT 1 FROM schema_migrations WHERE version=$1", [version]);
      if (exists.rowCount) { console.log("Migration already recorded; skipped:", version); continue; }
      await c.query("BEGIN");
      try {
        await c.query(fs.readFileSync(path.join(dir, file), "utf8"));
        await c.query("INSERT INTO schema_migrations(version) VALUES($1) ON CONFLICT DO NOTHING", [version]);
        await c.query("COMMIT");
        console.log("Migration applied:", version);
      } catch (e) { await c.query("ROLLBACK"); throw e; }
    }
    await c.query("SELECT pg_advisory_unlock(731904221)");
  } finally { await c.end().catch(()=>{}); }
})().catch(e => { console.error("Database setup failed:", e.message); process.exit(1); });
NODE
  ok "Database connection/migration step completed."
else
  warn "DATABASE_URL is unset; database migration was not run. Set it in Render or the shell and rerun."
fi

if [[ -f tsconfig.json ]]; then
  if node -e "const p=require('./package.json');process.exit(p.devDependencies?.typescript||p.dependencies?.typescript?0:1)"; then
    case "$PM" in pnpm) pnpm exec tsc --noEmit;; yarn) yarn tsc --noEmit;; npm) npx --no-install tsc --noEmit;; esac
    ok "TypeScript check passed."
  else warn "tsconfig exists but TypeScript is not declared; compile check skipped."; fi
else
  warn "No tsconfig.json found. Current repository is JavaScript/Express; TypeScript compilation is not applicable."
fi

{
 echo "JARVIS ENTERPRISES 3.0 SETUP REPORT"
 echo "UTC: $STAMP"; echo "Project: $PROJECT"; echo "Package manager: $PM"
 echo "Execution mode: paper"; echo "Live execution: disabled"; echo "Real deposits/withdrawals: not initialized"
 echo; echo "SUCCESSES:"; if (("\${#SUCCESSES[@]}"==0)); then echo "- None"; else printf -- '- %s\n' "\${SUCCESSES[@]}"; fi
 echo; echo "WARNINGS:"; if (("\${#WARNINGS[@]}"==0)); then echo "- None"; else printf -- '- %s\n' "\${WARNINGS[@]}"; fi
 echo; echo "Backups: $BACKUP_DIR"; echo "No existing production records were intentionally deleted or reset."
} > "$REPORT"
log "Setup finished. Review $REPORT before deployment."
