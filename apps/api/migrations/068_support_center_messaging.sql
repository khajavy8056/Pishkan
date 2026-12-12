-- =======================================================================
-- 068_support_center_messaging.sql — support center queue, guest chat, messenger links
-- Additive: extends existing threads/messages without breaking existing flows.
-- =======================================================================

-- Anonymous guest users (for public chat without login). Kept as real user rows
-- so existing threads.customer_id FK remains valid.
ALTER TABLE users ADD COLUMN is_anonymous INTEGER NOT NULL DEFAULT 0;

-- Extend threads for support queue + omnichannel metadata.
ALTER TABLE threads ADD COLUMN queue_state TEXT NOT NULL DEFAULT 'new'; -- new | in_progress | waiting_customer | closed
ALTER TABLE threads ADD COLUMN accepted_by TEXT REFERENCES users(id);
ALTER TABLE threads ADD COLUMN accepted_at TEXT;
ALTER TABLE threads ADD COLUMN channel TEXT NOT NULL DEFAULT 'web'; -- web | app | telegram | bale | rubika
ALTER TABLE threads ADD COLUMN visitor_name TEXT;
ALTER TABLE threads ADD COLUMN visitor_phone TEXT;
ALTER TABLE threads ADD COLUMN guest_session_id TEXT;
ALTER TABLE threads ADD COLUMN last_staff_message_at TEXT;

-- Backfill queue_state from existing status/assignment.
UPDATE threads SET queue_state = CASE
  WHEN status = 'closed' THEN 'closed'
  WHEN assigned_to IS NOT NULL THEN 'in_progress'
  ELSE 'new'
END WHERE queue_state = 'new';

-- Extend messages with sender identity snapshot (for external/staff replies)
-- and external source mapping.
ALTER TABLE messages ADD COLUMN sender_name_snapshot TEXT;
ALTER TABLE messages ADD COLUMN sender_avatar_file_id TEXT;
ALTER TABLE messages ADD COLUMN sender_job_title TEXT;
ALTER TABLE messages ADD COLUMN external_source TEXT; -- web|app|telegram|bale|rubika|system
ALTER TABLE messages ADD COLUMN external_message_id TEXT;

CREATE INDEX IF NOT EXISTS ix_threads_queue ON threads (queue_state, last_message_at);
CREATE INDEX IF NOT EXISTS ix_threads_assigned_state ON threads (assigned_to, queue_state);

-- Guest chat sessions (public, no login).
CREATE TABLE IF NOT EXISTS guest_chat_sessions (
  id           TEXT PRIMARY KEY,
  token_hash   TEXT NOT NULL UNIQUE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id    TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  visitor_name TEXT,
  visitor_phone TEXT,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TEXT NOT NULL,
  last_seen_at TEXT,
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT
);
CREATE INDEX IF NOT EXISTS ix_guest_chat_thread ON guest_chat_sessions (thread_id);
CREATE INDEX IF NOT EXISTS ix_guest_chat_user ON guest_chat_sessions (user_id);

-- Employee messenger account links (Telegram/Bale/Rubika).
CREATE TABLE IF NOT EXISTS messenger_accounts (
  id                    TEXT PRIMARY KEY,
  provider              TEXT NOT NULL, -- telegram | bale | rubika
  user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  external_chat_id      TEXT,
  external_username     TEXT,
  status                TEXT NOT NULL DEFAULT 'pending', -- pending | connected | disconnected | error
  verification_code_hash TEXT,
  verification_expires_at TEXT,
  linked_at             TEXT,
  disconnected_at       TEXT,
  last_seen_at          TEXT,
  meta_json             TEXT NOT NULL DEFAULT '{}',
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_messenger_accounts_user ON messenger_accounts (user_id, provider);
CREATE INDEX IF NOT EXISTS ix_messenger_accounts_provider_chat ON messenger_accounts (provider, external_chat_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_messenger_accounts_connected ON messenger_accounts (provider, external_chat_id) WHERE external_chat_id IS NOT NULL AND status = 'connected';

-- Mapping between internal thread and messenger-side message/chat.
CREATE TABLE IF NOT EXISTS messenger_thread_targets (
  id              TEXT PRIMARY KEY,
  provider        TEXT NOT NULL,
  thread_id       TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  target_chat_id  TEXT NOT NULL, -- staff member's chat id
  staff_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_notified_message_id TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_messenger_thread_targets_thread ON messenger_thread_targets (thread_id, provider);
CREATE INDEX IF NOT EXISTS ix_messenger_thread_targets_staff ON messenger_thread_targets (staff_user_id, provider);

-- Inbound webhook dedupe.
CREATE TABLE IF NOT EXISTS messenger_inbound_events (
  id          TEXT PRIMARY KEY,
  provider    TEXT NOT NULL,
  dedupe_key  TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'received', -- received | processed | ignored | failed
  error       TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_messenger_inbound_dedupe ON messenger_inbound_events (provider, dedupe_key);

-- Outbound message delivery queue (DB-first, async retry).
CREATE TABLE IF NOT EXISTS messenger_outbox (
  id           TEXT PRIMARY KEY,
  provider     TEXT NOT NULL,
  account_id   TEXT REFERENCES messenger_accounts(id) ON DELETE SET NULL,
  thread_id    TEXT REFERENCES threads(id) ON DELETE CASCADE,
  message_id   TEXT REFERENCES messages(id) ON DELETE CASCADE,
  chat_id      TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | sending | sent | failed | dead
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  last_error   TEXT,
  next_attempt_at TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  sent_at      TEXT
);
CREATE INDEX IF NOT EXISTS ix_messenger_outbox_status ON messenger_outbox (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS ix_messenger_outbox_thread ON messenger_outbox (thread_id);
