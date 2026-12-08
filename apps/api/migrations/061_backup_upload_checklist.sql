-- Live-source checklist counts, separate from archive checksum verification.
-- NULL means the backup predates this checklist or is database-only.
ALTER TABLE backups ADD COLUMN uploads_compared INTEGER;
ALTER TABLE backups ADD COLUMN uploads_changed INTEGER;
