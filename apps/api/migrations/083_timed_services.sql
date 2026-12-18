CREATE TABLE IF NOT EXISTS timed_services (
  service_id TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  display_title TEXT NOT NULL,
  short_description TEXT NOT NULL DEFAULT '',
  full_description TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100,
  show_web INTEGER NOT NULL DEFAULT 1,
  show_app INTEGER NOT NULL DEFAULT 1,
  show_before_start INTEGER NOT NULL DEFAULT 1,
  show_after_end INTEGER NOT NULL DEFAULT 1,
  image_url TEXT,
  icon_url TEXT,
  action_label TEXT NOT NULL DEFAULT 'ثبت درخواست',
  status_text TEXT NOT NULL DEFAULT '',
  timer_format TEXT NOT NULL DEFAULT 'days_hours_minutes_seconds',
  appearance_json TEXT NOT NULL DEFAULT '{}',
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timed_services_public ON timed_services(enabled, archived_at, priority, display_order);
CREATE INDEX IF NOT EXISTS idx_timed_services_ends ON timed_services(ends_at);
