-- Hold timed-service pre-registrations out of staff queues until the service starts.
-- ISO-8601 timestamps are portable across the supported database drivers.
ALTER TABLE requests ADD COLUMN pre_registration_until TEXT;
CREATE INDEX IF NOT EXISTS ix_requests_pre_registration_until
  ON requests (pre_registration_until, status, assigned_to);
