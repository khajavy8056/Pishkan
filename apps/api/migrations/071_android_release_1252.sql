-- Advance only the shipped default. Preserve any version the office configured explicitly.
UPDATE settings
   SET value = '1.0.1252',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1251';
