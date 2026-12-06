-- Enrollment deferrals are account-wide and survive logouts/restarts.
ALTER TABLE users ADD COLUMN mfa_deferrals INTEGER NOT NULL DEFAULT 0;
-- 0 = not yet prompted, 1 = reserved, 2 = explicitly deferred for this session.
ALTER TABLE sessions ADD COLUMN mfa_enrollment_state INTEGER NOT NULL DEFAULT 0;
