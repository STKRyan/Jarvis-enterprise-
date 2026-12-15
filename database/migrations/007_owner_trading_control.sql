-- Global owner-controlled live-trading availability.
-- Additive only. This is a feature gate, not an order-execution permission.
CREATE TABLE IF NOT EXISTS jarvis_global_trading_control (
  singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
  master_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  paper_threshold_bypass BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID REFERENCES local_auth_users(id),
  reason TEXT NOT NULL DEFAULT 'initially disabled',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO jarvis_global_trading_control (singleton_id, master_enabled, paper_threshold_bypass, reason)
VALUES (1, FALSE, FALSE, 'initially disabled')
ON CONFLICT (singleton_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS jarvis_global_trading_control_audit (
  id BIGSERIAL PRIMARY KEY,
  singleton_id SMALLINT NOT NULL DEFAULT 1,
  changed_by UUID NOT NULL REFERENCES local_auth_users(id),
  previous_state JSONB NOT NULL,
  new_state JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS jarvis_global_trading_control_audit_created_idx
  ON jarvis_global_trading_control_audit(created_at DESC);
