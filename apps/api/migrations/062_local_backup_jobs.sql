-- Only backups recorded here by this version are eligible for automatic cleanup.
CREATE TABLE IF NOT EXISTS backup_local_managed (
  backup_id TEXT PRIMARY KEY,
  location TEXT NOT NULL,
  filename TEXT NOT NULL,
  checksum TEXT NOT NULL,
  uploads_filename TEXT NOT NULL,
  uploads_checksum TEXT NOT NULL,
  code_filename TEXT,
  code_checksum TEXT,
  state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backup_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL,
  message TEXT NOT NULL,
  error TEXT,
  backup_id TEXT,
  transfer_json TEXT,
  updated_at TEXT NOT NULL
);
