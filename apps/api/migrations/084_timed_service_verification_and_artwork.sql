ALTER TABLE timed_services ADD COLUMN web_image_url TEXT;
ALTER TABLE timed_services ADD COLUMN app_image_url TEXT;
ALTER TABLE timed_services ADD COLUMN app_3d_image_url TEXT;
ALTER TABLE timed_services ADD COLUMN source_url TEXT;
ALTER TABLE timed_services ADD COLUMN source_title TEXT NOT NULL DEFAULT '';
ALTER TABLE timed_services ADD COLUMN verified_at TEXT;
ALTER TABLE timed_services ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unverified';
ALTER TABLE timed_services ADD COLUMN is_test_data INTEGER NOT NULL DEFAULT 0;
