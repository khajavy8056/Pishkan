-- A service opts in explicitly; existing services remain disabled until
-- their external workflow has been reviewed and approved by the office.
ALTER TABLE services ADD COLUMN requires_verification_code INTEGER NOT NULL DEFAULT 0;

-- Customer-entered third-party verification codes are kept only in this
-- isolated table, encrypted at rest, with a short expiry. Never put code values
-- in request form data, events, audit records, notifications or regular logs.
CREATE TABLE request_verification_codes (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES users(id),
  requested_status TEXT NOT NULL,
  stage_index INTEGER NOT NULL,
  stage_title TEXT NOT NULL,
  assigned_to_at_request TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested', 'submitted', 'used', 'invalidated', 'expired', 'cancelled')),
  encrypted_code TEXT,
  requested_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  submitted_at TEXT,
  consented_at TEXT,
  completed_at TEXT,
  completion_reason TEXT
);
CREATE INDEX ix_request_verification_codes_latest
  ON request_verification_codes (request_id, requested_at);
CREATE UNIQUE INDEX ix_request_verification_codes_one_active
  ON request_verification_codes (request_id)
  WHERE status IN ('requested', 'submitted');
