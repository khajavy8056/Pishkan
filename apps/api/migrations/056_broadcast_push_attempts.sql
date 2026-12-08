-- Request keys guard against accidental repeat sends, even after a crash.
-- This records only administrative metadata, not message text or device tokens.
CREATE TABLE IF NOT EXISTS broadcast_push_attempts (
  request_key TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  result_json TEXT
);
