ALTER TABLE users ADD COLUMN mfa_method TEXT NOT NULL DEFAULT 'totp';
ALTER TABLE users ADD COLUMN mfa_generation INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS mfa_sms_challenges (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  mobile TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_mfa_sms_user ON mfa_sms_challenges(user_id, created_at);
