-- Internal key continuity marker for portable encrypted exports. Legacy rows
-- remain NULL because the key at the time of their snapshot cannot be proven.
ALTER TABLE backups ADD COLUMN encryption_key_fingerprint TEXT;
