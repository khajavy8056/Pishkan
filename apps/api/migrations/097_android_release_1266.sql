-- Publish the signed Android release 1.0.1266 without overwriting an
-- office-selected version. Only the previous system default is advanced.
UPDATE settings
   SET value = '1.0.1266',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1257';
