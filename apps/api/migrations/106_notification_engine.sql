-- The notification engine's durable state: one row per delivery attempt target,
-- plus the device facts the engine (not the app, not the provider) owns.
--
-- Why a queue table at all, when sends were already synchronous: a notice is a
-- fact ("this case moved"), a delivery is a job. The notice is written once,
-- inside the business transaction, and must never be lost because Google was
-- slow, a phone was offline, or the process restarted mid-send. Every row here
-- is one (notification, device, provider) triple with its own lifecycle:
--
--   queued → processing → provider_accepted → (delivery confirmed elsewhere)
--                      ↘ failed (retryable, backoff)  ↘ dead (gave up)
--
-- `provider_accepted` is deliberately *not* "delivered": FCM and APNs accepting
-- a message only means they took it. Delivery and display are confirmed by the
-- device through the existing ack endpoint, which is what `notifications.
-- delivered_at` already records.
--
-- The idempotency key is (notification, device, provider): the sweeper, a retry
-- and a manual "resend" can all fire for the same notice without the customer
-- ever seeing it twice — the unique index turns a duplicate enqueue into a
-- no-op instead of a second tray entry.
CREATE TABLE IF NOT EXISTS notification_jobs (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  -- Registry id of the target device: 'cd:<customer_devices.id>' or
  -- 'wp:<push_subscriptions.id>'. Kept loose on purpose so a device row can be
  -- deleted without destroying the delivery history of what it received.
  device_id TEXT,
  provider TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 5,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TEXT,
  last_error_code TEXT,
  last_error_at TEXT,
  accepted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  idempotency_key TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_notification_jobs_idem ON notification_jobs(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_due ON notification_jobs(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_user ON notification_jobs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_notification ON notification_jobs(notification_id);

-- What the engine knows about a device that the app reports and the provider
-- confirms. Without these columns the server could only count rows: it could
-- not say "this phone revoked the notification permission", "this token was
-- rejected by Google" or "this device signed out" — and it kept pushing to all
-- three forever.
--
--   permission   granted | denied | unknown (what the OS told the app)
--   active       0 once the device is retired (sign-out, dead token, uninstall)
--   revoked_at   when it stopped being a delivery target, kept for the audit
--   token_state  valid | unknown | invalid — 'invalid' only on a provider verdict
ALTER TABLE customer_devices ADD COLUMN permission TEXT;
ALTER TABLE customer_devices ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE customer_devices ADD COLUMN revoked_at TEXT;
ALTER TABLE customer_devices ADD COLUMN token_state TEXT;
ALTER TABLE customer_devices ADD COLUMN last_attempt_at TEXT;
ALTER TABLE customer_devices ADD COLUMN last_error_code TEXT;
CREATE INDEX IF NOT EXISTS idx_customer_devices_active ON customer_devices(user_id, active);
