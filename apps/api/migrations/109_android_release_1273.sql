-- Publish the signed Android release 1.0.1273 without overwriting an
-- office-selected version: only the last shipped default moves.
--
-- 1.0.1273 is the build that reads the per-category sound the office chooses in
-- «مرکز مدیریت اعلان‌ها». Android fixes a notification channel's sound when the
-- channel is created, so this release is what makes a changed sound audible on a
-- phone; the server side alone cannot.
UPDATE settings
   SET value = '1.0.1273',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1272';
