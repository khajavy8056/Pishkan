-- Explicit, durable promotional broadcasts; one recipient is attempted at most once.
ALTER TABLE users ADD COLUMN sms_marketing_opt_out INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS ix_users_sms_marketing ON users(kind, sms_marketing_opt_out);
CREATE TABLE IF NOT EXISTS sms_campaigns (
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  message TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL,
  total INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  lock_token TEXT,
  lock_until TEXT,
  pause_reason TEXT
);
CREATE INDEX IF NOT EXISTS ix_sms_campaign_status ON sms_campaigns(status, created_at);
CREATE TABLE IF NOT EXISTS sms_campaign_recipients (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES sms_campaigns(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mobile TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_message_id TEXT,
  error TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(campaign_id, mobile)
);
CREATE INDEX IF NOT EXISTS ix_sms_campaign_recipients_status ON sms_campaign_recipients(campaign_id, status, id);
