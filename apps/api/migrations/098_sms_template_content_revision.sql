-- Existing provider patterns predate the event-specific SMS copy and variable contracts.
-- Keep them configured for review, but mark them as revision 1 so application code
-- can withhold them until the matching provider-approved text is re-saved.
ALTER TABLE sms_templates ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE payam_event_templates ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1;
