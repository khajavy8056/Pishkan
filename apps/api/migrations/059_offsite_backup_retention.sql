-- Provenance for complete, independently read-back-verified offsite copies.
-- Old transfers are deliberately not inferred or automatically deleted.
CREATE TABLE IF NOT EXISTS backup_offsite_batches (
  id TEXT PRIMARY KEY,
  backup_id TEXT NOT NULL,
  backup_created_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  destinations TEXT NOT NULL,
  status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offsite_batches_status ON backup_offsite_batches (status, backup_created_at);

CREATE TABLE IF NOT EXISTS backup_offsite_parts (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  transfer_id TEXT NOT NULL,
  target TEXT NOT NULL,
  remote_path TEXT NOT NULL,
  size BIGINT NOT NULL,
  checksum TEXT NOT NULL,
  status TEXT NOT NULL,
  FOREIGN KEY (batch_id) REFERENCES backup_offsite_batches(id)
);
CREATE INDEX IF NOT EXISTS idx_offsite_parts_batch ON backup_offsite_parts (batch_id, status);

-- A renewable lease serialises retention across API instances. A stopped
-- process cannot make further progress without reacquiring the lease.
CREATE TABLE IF NOT EXISTS backup_retention_lease (
  name TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
