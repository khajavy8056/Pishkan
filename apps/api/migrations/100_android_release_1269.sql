-- Publish the signed Android release 1.0.1269 without overwriting an
-- office-selected version. Only the last shipped system default is advanced.
UPDATE settings
   SET value = '1.0.1269',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1266';
