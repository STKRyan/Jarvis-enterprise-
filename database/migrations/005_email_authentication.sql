-- Standalone Jarvis Enterprises local email authentication.
-- Additive only: no existing tables, identities, sessions, or records are modified.
CREATE TABLE IF NOT EXISTS local_auth_users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  account_status TEXT NOT NULL DEFAULT 'pending_verification'
    CHECK (account_status IN ('pending_verification', 'active', 'disabled')),
  credential_version INTEGER NOT NULL DEFAULT 1 CHECK (credential_version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (email_normalized = lower(btrim(email_normalized))),
  CHECK (password_hash IS NULL OR length(password_hash) >= 20)
);

CREATE TABLE IF NOT EXISTS local_auth_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES local_auth_users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  credential_version INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS local_auth_sessions_user_idx ON local_auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS local_auth_sessions_expiry_idx ON local_auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS local_auth_email_verification_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES local_auth_users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS local_auth_verify_user_idx
  ON local_auth_email_verification_tokens(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS local_auth_password_reset_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES local_auth_users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS local_auth_reset_user_idx
  ON local_auth_password_reset_tokens(user_id, created_at DESC);

-- Shared across Render instances; key_hash is a SHA-256 digest, never raw IP/email.
CREATE TABLE IF NOT EXISTS local_auth_rate_limits (
  key_hash CHAR(64) PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts >= 0),
  blocked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS local_auth_rate_limits_updated_idx
  ON local_auth_rate_limits(updated_at);
