-- Payam-Resan keys are distinct from MeliPayamak numeric pattern IDs.
CREATE TABLE IF NOT EXISTS payam_event_templates (
  event_code TEXT PRIMARY KEY,
  template_key TEXT NOT NULL DEFAULT '',
  pattern_text TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0,
  validation_status TEXT NOT NULL DEFAULT 'incomplete',
  validation_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
