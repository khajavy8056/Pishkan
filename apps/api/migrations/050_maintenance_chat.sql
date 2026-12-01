-- 050: anonymous chat from the maintenance holding page.
--
-- While the site is behind the maintenance gate, visitors cannot log in, so the
-- office left them with no way to ask for help. This is a deliberately tiny,
-- dependency-free channel: the holding page talks to these two tables, staff
-- answer from the support area (with their usual bypass code during
-- maintenance), and nobody needs a user account to start a conversation.
--
-- The customer side is addressed by an unguessable token, not by login.
-- Phone/name are optional and are only used to call the visitor back; they are
-- never shown to anyone but the office.

CREATE TABLE IF NOT EXISTS maintenance_chats (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  name TEXT,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'open',          -- open | closed
  staff_unread INTEGER NOT NULL DEFAULT 1,      -- set to 0 when staff opens the thread
  created_at TEXT NOT NULL,
  last_message_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_maintenance_chats_token ON maintenance_chats (token);
CREATE INDEX IF NOT EXISTS ix_maintenance_chats_status ON maintenance_chats (status, last_message_at);

CREATE TABLE IF NOT EXISTS maintenance_chat_messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES maintenance_chats(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('customer', 'staff')),
  sender_name TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_maintenance_chat_messages_chat ON maintenance_chat_messages (chat_id, created_at);
