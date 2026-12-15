-- Additive enterprise wallet/auth/trading safety schema.
-- This migration intentionally creates new tables only. It does not alter or delete
-- existing user, subscription, trading-history, or owner-control records.
-- Apply only after a verified database backup and a reviewed migration window.

CREATE TABLE IF NOT EXISTS jarvis_account_security (
  user_id TEXT PRIMARY KEY,
  pin_hash TEXT NOT NULL,
  totp_secret_ciphertext TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  password_reset_required BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (length(pin_hash) >= 20),
  CHECK (totp_enabled = FALSE OR totp_secret_ciphertext IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS jarvis_wallet_accounts (
  user_id TEXT PRIMARY KEY,
  funding_tier TEXT NOT NULL CHECK (funding_tier IN ('standard', 'premium')),
  settled_balance NUMERIC(20, 8) NOT NULL DEFAULT 0 CHECK (settled_balance >= 0),
  pending_balance NUMERIC(20, 8) NOT NULL DEFAULT 0 CHECK (pending_balance >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jarvis_wallet_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('deposit', 'withdrawal', 'fee', 'adjustment', 'reversal')),
  amount NUMERIC(20, 8) NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'settled', 'failed', 'reversed')),
  provider TEXT NOT NULL,
  provider_reference TEXT NOT NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_reference),
  CHECK (status <> 'settled' OR verified_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS jarvis_wallet_ledger_user_created_idx
  ON jarvis_wallet_ledger(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS jarvis_paper_call_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  call_id TEXT NOT NULL UNIQUE,
  asset TEXT NOT NULL,
  timeframe_minutes INTEGER NOT NULL CHECK (timeframe_minutes IN (5, 15)),
  call_type TEXT NOT NULL CHECK (call_type IN ('initial', 'flip', 'snipe', 'scalp', 'hold')),
  outcome TEXT NOT NULL CHECK (outcome IN ('open', 'win', 'loss', 'void')),
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((outcome = 'open' AND closed_at IS NULL) OR (outcome <> 'open' AND closed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS jarvis_paper_call_user_completed_idx
  ON jarvis_paper_call_ledger(user_id, closed_at)
  WHERE outcome IN ('win', 'loss', 'void');

CREATE TABLE IF NOT EXISTS jarvis_live_trading_authorizations (
  user_id TEXT PRIMARY KEY,
  owner_authorized_by TEXT NOT NULL,
  owner_authorized_at TIMESTAMPTZ NOT NULL,
  live_mode_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  kill_switch_active BOOLEAN NOT NULL DEFAULT TRUE,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (live_mode_enabled = FALSE OR (revoked_at IS NULL AND kill_switch_active = FALSE))
);
