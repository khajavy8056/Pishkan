-- Notification templates and the sound library — one place that decides how an
-- event sounds, how loud it is, and whether it reaches a device at all.
--
-- Before this, the sound of a notice was decided in three unrelated places: the
-- Dart channel table in the app, the Kotlin channel definitions, and the panel's
-- Firebase card. Nothing could answer "what does a payment notice sound like?"
-- without reading three codebases, and an operator could not mute one category
-- without muting the app.
--
-- A template is *metadata plus optional overrides*:
--
--   * `sound`     which bundled sound this category plays (a key from
--                 `notification_sounds`, empty = the office default)
--   * `priority`  queue priority (1 = first). Payment/security outrank chatter
--   * `enabled`   0 stops device delivery for the category while the in-app
--                 notice still appears (an operator mutes a buzz, not a record)
--   * `title`/`body`  optional override; empty keeps the text the code builds,
--                 which already knows the case, the stage and the customer name
--
-- Uniqueness is per (event_key, audience, channel) so the customer app and the
-- staff panel can disagree about the same event — which they legitimately do.
CREATE TABLE IF NOT EXISTS notification_sounds (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  -- 'app' when the file ships inside the Android app, 'web' when it exists in
  -- the panel's assets, 'none' for a silent category.
  platform TEXT NOT NULL DEFAULT 'app',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_notification_sounds_key ON notification_sounds(key);

CREATE TABLE IF NOT EXISTS notification_templates (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL,
  audience TEXT NOT NULL DEFAULT 'any',
  channel TEXT NOT NULL DEFAULT 'push',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  sound TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 5,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_notification_templates_key
  ON notification_templates(event_key, audience, channel);

-- The library the app actually ships (res/raw), plus silence.
INSERT INTO notification_sounds (id, key, label, platform, enabled, created_at) VALUES
  ('snd_warm',   'notify_warm_rise', 'صعود گرم (پیش‌فرض دفتر)', 'app', 1, CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('snd_notice', 'notice_soft',      'اطلاع نرم',                'app', 1, CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('snd_msg',    'message_soft',     'پیام',                     'app', 1, CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('snd_invoice','invoice_soft',     'فاکتور',                   'app', 1, CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('snd_ok',     'action_success',   'تأیید موفق',               'app', 1, CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('snd_err',    'action_error',     'هشدار',                    'app', 1, CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('snd_none',   'silent',           'بی‌صدا',                    'none', 1, CAST(CURRENT_TIMESTAMP AS TEXT))
ON CONFLICT(key) DO NOTHING;

-- Did the engine already fan this notice out to devices?
--
-- `notifyUser` writes the notice and then dispatches it. Those are two statements,
-- and a crash between them would otherwise leave a stored notice nobody was ever
-- told about. The sweeper looks for notices with no jobs and no mark, and
-- re-dispatches them — the outbox pattern without a distributed transaction. The
-- mark is also set when the answer is "no device" or "category muted", so a
-- genuinely undeliverable notice is not retried forever.
ALTER TABLE notifications ADD COLUMN engine_enqueued_at TEXT;

-- Customer-facing categories. Priorities: money and security first, chatter last.
INSERT INTO notification_templates (id, event_key, audience, channel, sound, priority, enabled, created_at, updated_at) VALUES
  ('tpl_c_request_stage',  'request_stage',  'customer', 'push', 'notify_warm_rise', 4, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_request_status', 'request_status', 'customer', 'push', 'notify_warm_rise', 4, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_doc_approved',   'document_approved', 'customer', 'push', 'action_success', 3, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_doc_rejected',   'document_rejected', 'customer', 'push', 'action_error',   2, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_payment',        'payment_status', 'customer', 'push', 'invoice_soft',    2, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_invoice',        'invoice_created','customer', 'push', 'invoice_soft',    3, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_message',        'message',        'customer', 'push', 'message_soft',    5, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_support',        'ticket_message', 'customer', 'push', 'message_soft',    5, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_c_banner',         'customer_banner','customer', 'push', 'notice_soft',     7, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_s_request_new',    'request_created','staff',    'push', 'notify_warm_rise', 2, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_s_assignment',     'request_assigned','staff',   'push', 'notify_warm_rise', 2, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_s_queue_avail',    'queue_available','staff',    'push', 'notify_warm_rise', 3, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_s_queue_overdue',  'queue_overdue',  'staff',    'push', 'action_error',    2, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_s_message',        'customer_message','staff',   'push', 'message_soft',    5, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_s_guard',          'guard_alert',    'staff',    'push', 'action_error',    1, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT)),
  ('tpl_s_handoff',        'handoff_new',    'staff',    'push', 'notify_warm_rise', 3, 1, CAST(CURRENT_TIMESTAMP AS TEXT), CAST(CURRENT_TIMESTAMP AS TEXT))
ON CONFLICT(event_key, audience, channel) DO NOTHING;
