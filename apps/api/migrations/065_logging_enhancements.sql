-- =============================================================================
-- 065_logging_enhancements.sql
--
-- Logging hardening:
--   - extend system_logs levels to include TRACE/NOTICE/ALERT/EMERGENCY
--   - allow result='partial' for incomplete operations
--   - add indexes used by request/correlation tracing and action review
--
-- Portable: PostgreSQL alters constraints; SQLite rebuilds the table (no FKs).
-- =============================================================================

-- @begin:postgres
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'system_logs'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%level%'
  LOOP
    EXECUTE format('ALTER TABLE system_logs DROP CONSTRAINT %I', c.conname);
  END LOOP;
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'system_logs'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%result%'
  LOOP
    EXECUTE format('ALTER TABLE system_logs DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE system_logs ADD CONSTRAINT system_logs_level_check
  CHECK (level IN ('TRACE','DEBUG','INFO','NOTICE','WARNING','ERROR','CRITICAL','ALERT','EMERGENCY','SECURITY'));
ALTER TABLE system_logs ADD CONSTRAINT system_logs_result_check
  CHECK (result IN ('success','failure','denied','partial'));
-- @end:postgres

-- @begin:sqlite
CREATE TABLE system_logs_new (
  id             TEXT PRIMARY KEY,
  created_at     TEXT NOT NULL,
  level          TEXT NOT NULL CHECK (level IN ('TRACE','DEBUG','INFO','NOTICE','WARNING','ERROR','CRITICAL','ALERT','EMERGENCY','SECURITY')),
  category       TEXT NOT NULL,
  action         TEXT NOT NULL,
  actor_id       TEXT,
  actor_name     TEXT,
  actor_role     TEXT,
  ip             TEXT,
  request_id     TEXT,
  correlation_id TEXT,
  entity_type    TEXT,
  entity_id      TEXT,
  transaction_id TEXT,
  result         TEXT NOT NULL DEFAULT 'success' CHECK (result IN ('success','failure','denied','partial')),
  message        TEXT,
  error_code     TEXT,
  details        TEXT,
  duration_ms    INTEGER,
  source         TEXT NOT NULL DEFAULT 'api'
);
INSERT INTO system_logs_new (
  id, created_at, level, category, action, actor_id, actor_name, actor_role, ip,
  request_id, correlation_id, entity_type, entity_id, transaction_id, result,
  message, error_code, details, duration_ms, source
)
SELECT
  id, created_at, level, category, action, actor_id, actor_name, actor_role, ip,
  request_id, correlation_id, entity_type, entity_id, transaction_id, result,
  message, error_code, details, duration_ms, source
FROM system_logs;
DROP TABLE system_logs;
ALTER TABLE system_logs_new RENAME TO system_logs;
CREATE INDEX IF NOT EXISTS ix_system_logs_created ON system_logs (created_at);
CREATE INDEX IF NOT EXISTS ix_system_logs_level ON system_logs (level, created_at);
CREATE INDEX IF NOT EXISTS ix_system_logs_category ON system_logs (category, created_at);
CREATE INDEX IF NOT EXISTS ix_system_logs_actor ON system_logs (actor_id, created_at);
CREATE INDEX IF NOT EXISTS ix_system_logs_request ON system_logs (request_id);
CREATE INDEX IF NOT EXISTS ix_system_logs_entity ON system_logs (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS ix_system_logs_txn ON system_logs (transaction_id);
-- @end:sqlite

-- Both drivers: trace lookup and action review indexes.
CREATE INDEX IF NOT EXISTS ix_system_logs_correlation ON system_logs (correlation_id);
CREATE INDEX IF NOT EXISTS ix_system_logs_action_created ON system_logs (action, created_at);
CREATE INDEX IF NOT EXISTS ix_system_logs_result_created ON system_logs (result, created_at);
