-- Durable, idempotent strategy outcome ledger. Additive only; never resets existing trade history.
CREATE TABLE IF NOT EXISTS jarvis_trade_outcomes (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL,
  trade_id UUID NOT NULL,
  strategy_key TEXT NOT NULL CHECK (strategy_key IN ('snipe','scalp','flip','hold')),
  outcome TEXT NOT NULL CHECK (outcome IN ('win','loss','void')),
  settlement_id TEXT NOT NULL,
  settlement_source TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL,
  settled_at TIMESTAMPTZ NOT NULL,
  realized_pnl NUMERIC(24,10),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, trade_id),
  UNIQUE (settlement_source, settlement_id)
);
CREATE INDEX IF NOT EXISTS jarvis_trade_outcomes_user_strategy_time_idx
  ON jarvis_trade_outcomes(user_id, strategy_key, settled_at DESC);
CREATE INDEX IF NOT EXISTS jarvis_trade_outcomes_user_time_idx
  ON jarvis_trade_outcomes(user_id, settled_at DESC);

-- Stats are derived from immutable verified outcomes, not volatile process memory.
CREATE OR REPLACE VIEW jarvis_strategy_performance AS
SELECT user_id, strategy_key,
       COUNT(*) FILTER (WHERE outcome IN ('win','loss'))::BIGINT AS closed_trades,
       COUNT(*) FILTER (WHERE outcome='win')::BIGINT AS wins,
       COUNT(*) FILTER (WHERE outcome='loss')::BIGINT AS losses,
       COUNT(*) FILTER (WHERE outcome='void')::BIGINT AS voids,
       CASE WHEN COUNT(*) FILTER (WHERE outcome IN ('win','loss'))=0 THEN NULL
            ELSE ROUND(100.0 * COUNT(*) FILTER (WHERE outcome='win') /
              COUNT(*) FILTER (WHERE outcome IN ('win','loss')), 2) END AS win_rate_percent,
       COALESCE(SUM(realized_pnl),0)::NUMERIC(24,10) AS realized_pnl,
       MAX(settled_at) AS last_settled_at
FROM jarvis_trade_outcomes
GROUP BY user_id, strategy_key;
