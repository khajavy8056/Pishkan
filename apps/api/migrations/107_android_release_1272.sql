-- Publish the signed Android release 1.0.1272 (the notification fix) without
-- overwriting an office-selected version: only the last shipped default moves.
--
-- Why this matters more than usual: the fix for «گوشی ثبت نمی‌شود» lives in the
-- app, not the server. A phone that never updates keeps the old registration
-- behaviour, so the version advertised here is what actually delivers the fix to
-- customers who already have the app installed.
UPDATE settings
   SET value = '1.0.1272',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1269';
