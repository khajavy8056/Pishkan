-- =============================================================================
-- 066_captcha_challenges.sql
--
-- Server-side CAPTCHA challenges (short-lived, single-use).
-- Used for staff login protection and customer risk-based login protection.
-- The answer/verification payload stays server-side; only opaque challenge IDs
-- and render data are exposed to clients.
-- =============================================================================

CREATE TABLE IF NOT EXISTS captcha_challenges (
  id             TEXT PRIMARY KEY,
  provider       TEXT NOT NULL,
  purpose        TEXT NOT NULL,          -- login_staff | login_customer
  audience       TEXT NOT NULL,          -- staff | customer
  context_hash   TEXT,                   -- binds issued challenge to a login context
  answer_payload TEXT,                   -- server-side verification payload (JSON)
  issued_ip      TEXT,
  expires_at     TEXT NOT NULL,
  solved_at      TEXT,
  consumed_at    TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts   INTEGER NOT NULL DEFAULT 4,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_captcha_challenges_expires ON captcha_challenges (expires_at);
CREATE INDEX IF NOT EXISTS ix_captcha_challenges_purpose_ip ON captcha_challenges (purpose, issued_ip, created_at);
