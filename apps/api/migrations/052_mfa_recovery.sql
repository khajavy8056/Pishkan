-- Recovery proofs are bound to the account and both verified contact addresses.
CREATE TABLE IF NOT EXISTS mfa_recoveries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  password_hash_snapshot TEXT NOT NULL,
  mfa_secret_snapshot TEXT,
  mfa_method_snapshot TEXT NOT NULL,
  mfa_generation_snapshot INTEGER NOT NULL,
  mobile TEXT NOT NULL,
  email TEXT NOT NULL,
  sms_hash TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_mfa_recovery_user ON mfa_recoveries(user_id, created_at);
CREATE INDEX IF NOT EXISTS ix_mfa_recovery_status ON mfa_recoveries(status, expires_at);
