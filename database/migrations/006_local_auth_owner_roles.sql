-- Additive owner-role metadata for standalone local email accounts.
-- Existing Jarvis and Discord OAuth records remain untouched.
ALTER TABLE local_auth_users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user'
  CHECK (role IN ('user', 'owner'));

CREATE INDEX IF NOT EXISTS local_auth_users_role_idx
  ON local_auth_users(role);
