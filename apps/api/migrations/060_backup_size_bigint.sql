-- @pg-only
-- Real backup archives may exceed the 2 GiB limit of PostgreSQL INTEGER.
ALTER TABLE backups ALTER COLUMN size TYPE BIGINT;
ALTER TABLE backups ALTER COLUMN uploads_size TYPE BIGINT;
ALTER TABLE backup_transfers ALTER COLUMN size TYPE BIGINT;
