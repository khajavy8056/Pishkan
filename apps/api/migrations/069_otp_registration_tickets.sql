-- Short-lived, single-use proof that a customer owns a phone number for OTP registration.
-- Only the token hash is stored; the bearer token is returned once to the client.
CREATE TABLE IF NOT EXISTS auth_registration_tickets (
  id          TEXT PRIMARY KEY,
  token_hash  TEXT NOT NULL UNIQUE,
  mobile      TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  consumed_at TEXT,
  ip          TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_auth_registration_tickets_mobile
  ON auth_registration_tickets (mobile, expires_at, consumed_at);

-- The legacy implicit-signup and OTP-length settings are intentionally left
-- in the settings table for rollback/history. New code no longer reads the
-- implicit-signup switch; OTP delivery always uses the six-digit UI contract.
