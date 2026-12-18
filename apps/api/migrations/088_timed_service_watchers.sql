-- «خبرم کن»: a customer can register interest in a deadline service whose
-- window has closed. The row survives until a future window is configured for
-- that service, at which point the watcher is told the service is live again.
-- last_notified_ends_at records which window the watcher was last told about,
-- so re-saving the same window never re-notifies while a genuinely new window
-- does.
CREATE TABLE IF NOT EXISTS timed_service_watchers (
  id TEXT PRIMARY KEY,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_notified_ends_at TEXT,
  UNIQUE (service_id, customer_id)
);
CREATE INDEX IF NOT EXISTS idx_timed_watchers_service ON timed_service_watchers (service_id);
CREATE INDEX IF NOT EXISTS idx_timed_watchers_customer ON timed_service_watchers (customer_id);
