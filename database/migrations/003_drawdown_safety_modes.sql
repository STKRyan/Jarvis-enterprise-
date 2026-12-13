-- Permit explicit risk halts while preserving fail-closed safety states.
ALTER TABLE engine_state DROP CONSTRAINT IF EXISTS engine_state_safety_mode_check;
ALTER TABLE engine_state ADD CONSTRAINT engine_state_safety_mode_check
  CHECK (safety_mode IN ('normal','paused','manual','drawdown_halt','risk_config_missing'));

CREATE INDEX IF NOT EXISTS jarvis_global_events_created_idx
  ON jarvis_global_events(created_at DESC);
CREATE INDEX IF NOT EXISTS jarvis_delivery_event_status_idx
  ON jarvis_user_event_delivery(event_id,status);
