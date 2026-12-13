-- JARVIS context intelligence; additive only. Existing trades remain readable.
ALTER TABLE IF EXISTS trades ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE IF EXISTS trades ADD COLUMN IF NOT EXISTS strategy_key TEXT;
ALTER TABLE IF EXISTS trades ADD COLUMN IF NOT EXISTS stop_loss NUMERIC(24,10);
ALTER TABLE IF EXISTS trades ADD COLUMN IF NOT EXISTS take_profit NUMERIC(24,10);
ALTER TABLE IF EXISTS trades ADD COLUMN IF NOT EXISTS invalidation_price NUMERIC(24,10);
ALTER TABLE IF EXISTS trades ADD COLUMN IF NOT EXISTS original_thesis JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS trades_user_status_idx ON trades(user_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS user_strategy_rules (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL,
 strategy_key TEXT NOT NULL,
 rules JSONB NOT NULL DEFAULT '{}'::jsonb,
 risk_limits JSONB NOT NULL DEFAULT '{}'::jsonb,
 is_active BOOLEAN NOT NULL DEFAULT TRUE,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(user_id,strategy_key)
);
CREATE INDEX IF NOT EXISTS user_strategy_rules_active_idx ON user_strategy_rules(user_id,is_active);

CREATE TABLE IF NOT EXISTS jarvis_position_alerts (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL,
 trade_id UUID REFERENCES trades(id),
 event_key TEXT NOT NULL,
 alert_type TEXT NOT NULL,
 payload JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(user_id,event_key)
);
CREATE INDEX IF NOT EXISTS jarvis_position_alerts_user_time_idx ON jarvis_position_alerts(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS jarvis_prompt_audit (
 id BIGSERIAL PRIMARY KEY,
 user_id UUID NOT NULL,
 conversation_id TEXT,
 request_id TEXT NOT NULL UNIQUE,
 context_version TEXT NOT NULL,
 context_fingerprint TEXT NOT NULL,
 source_timestamps JSONB NOT NULL DEFAULT '{}'::jsonb,
 recommendation TEXT,
 execution_status TEXT NOT NULL DEFAULT 'analysis_only'
   CHECK(execution_status IN ('analysis_only','pending','partially_filled','filled','rejected','unavailable')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS jarvis_prompt_audit_user_time_idx ON jarvis_prompt_audit(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS jarvis_global_events (
 id BIGSERIAL PRIMARY KEY,
 event_key TEXT NOT NULL UNIQUE,
 event_type TEXT NOT NULL,
 market TEXT,
 payload JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS jarvis_user_event_delivery (
 id BIGSERIAL PRIMARY KEY,
 event_id BIGINT NOT NULL REFERENCES jarvis_global_events(id),
 user_id UUID NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','delivered','acknowledged','failed')),
 attempts INTEGER NOT NULL DEFAULT 0,
 delivered_at TIMESTAMPTZ,
 acknowledged_at TIMESTAMPTZ,
 UNIQUE(event_id,user_id)
);
CREATE INDEX IF NOT EXISTS jarvis_delivery_pending_idx ON jarvis_user_event_delivery(user_id,status,id);
