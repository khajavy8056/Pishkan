-- Publish the signed Android release 1.0.1274 — the first build that carries the
-- Pushy transport.
--
-- Like 109, this only moves the last shipped default and never overwrites a
-- version the office selected itself. 1.0.1274 is the build that can register a
-- phone on the alternative network, so on a phone without Google Play services
-- this is the difference between "the notice arrives in minutes" and "it arrives
-- in seconds". The server side alone cannot make that happen.
UPDATE settings
   SET value = '1.0.1274',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1273';
