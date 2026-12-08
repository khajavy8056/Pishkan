-- A push-only queue. The payload is encrypted with the application key and
-- removed when the job finishes or is cancelled. No device tokens are stored.
CREATE TABLE IF NOT EXISTS broadcast_push_jobs (
  request_key TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  payload_cipher TEXT NOT NULL,
  audience TEXT NOT NULL,
  status TEXT NOT NULL,
  total INTEGER NOT NULL,
  web_total INTEGER NOT NULL,
  app_total INTEGER NOT NULL,
  web_paused INTEGER NOT NULL DEFAULT 0,
  app_paused INTEGER NOT NULL DEFAULT 0,
  lock_token TEXT,
  lock_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS broadcast_push_tasks (
  request_key TEXT NOT NULL REFERENCES broadcast_push_jobs(request_key) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  accepted INTEGER NOT NULL DEFAULT 0,
  unconfirmed INTEGER NOT NULL DEFAULT 0,
  without_device INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (request_key, user_id, channel)
);
CREATE INDEX IF NOT EXISTS idx_broadcast_push_jobs_worker ON broadcast_push_jobs (status, updated_at, request_key);
CREATE INDEX IF NOT EXISTS idx_broadcast_push_tasks_worker ON broadcast_push_tasks (request_key, status, channel, user_id);
