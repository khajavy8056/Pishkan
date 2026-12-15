-- ============================================================================
-- 077_assistant_conversations.sql
--
-- Short-lived conversation memory for the smart assistant.
--
-- Follow-up buttons (e.g. «برای من ثبت کن» or «هزینه‌اش چقدر است؟») carry no
-- service name in the text the customer sends. The assistant needs to know
-- what the conversation was about a moment ago: the focused service slug, the
-- last user messages and a rolling transcript. This table stores that per
-- conversation key (customer id, device id or a client-held conversation id).
--
-- Additive only: one JSON `state` column, no foreign key, no data migration.
-- Rows older than a few days are harmless and can be swept at any time.
-- ============================================================================

CREATE TABLE IF NOT EXISTS assistant_conversations (
  id               TEXT PRIMARY KEY,
  conversation_key TEXT NOT NULL UNIQUE,
  state            TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_conversations_updated ON assistant_conversations(updated_at);
