-- Publish the next signed Android build only when the current value is still
-- the previous release default; keep an office-set latest version untouched.
UPDATE settings
   SET value = '1.0.1257',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1256';
