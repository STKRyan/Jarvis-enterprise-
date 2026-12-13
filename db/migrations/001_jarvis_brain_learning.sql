-- Additive migration only. Existing trading tables and historical records are untouched.
CREATE TABLE IF NOT EXISTS jarvis_brain_weights (
  brain_id TEXT PRIMARY KEY,
  weight DOUBLE PRECISION NOT NULL DEFAULT 1 CHECK (weight >= 0 AND weight <= 2),
  sample_count BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS jarvis_trade_outcomes (
  id BIGSERIAL PRIMARY KEY,
  trade_key TEXT NOT NULL UNIQUE,
  market TEXT NOT NULL,
  timeframe_minutes SMALLINT NOT NULL CHECK (timeframe_minutes IN (5,15)),
  strategy TEXT NOT NULL,
  brain_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('UP','DOWN')),
  entry_price NUMERIC NOT NULL,
  exit_price NUMERIC,
  stop_price NUMERIC,
  target_price NUMERIC,
  confidence NUMERIC NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  realized_pnl NUMERIC,
  settlement TEXT CHECK (settlement IN ('WIN','LOSS','VOID')),
  flipped BOOLEAN NOT NULL DEFAULT FALSE,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((settlement IS NULL AND settled_at IS NULL) OR (settlement IS NOT NULL AND settled_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS jarvis_trade_outcomes_brain_settled_idx ON jarvis_trade_outcomes(brain_id, settled_at DESC) WHERE settlement IS NOT NULL;
CREATE TABLE IF NOT EXISTS jarvis_weight_audit (
  id BIGSERIAL PRIMARY KEY,
  brain_id TEXT NOT NULL,
  old_weight DOUBLE PRECISION NOT NULL,
  new_weight DOUBLE PRECISION NOT NULL,
  sample_window INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
