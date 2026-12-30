-- Make the published app version the advertised one, whatever older value the
-- office happens to be on.
--
-- Migration 109 and 110 moved `app.latest_version` with a single-row guard
-- (`WHERE value = '<the previous release>'`), which is the right shape for a
-- normal release but assumed the office was always one release behind. Production
-- reported `1.0.1270` instead — older by two releases — so both guards matched
-- nothing and the app kept advertising a build from before the sound fix and
-- before the Pushy transport. The effect was silent and bad: 1.0.1274 was
-- published and downloaded by nobody, because no phone was ever told it exists.
--
-- This version compares instead of matching: bump only when the stored value is
-- numerically *older* than the release published today, so a version the office
-- deliberately chose (a newer one, or a pinned one) is still never overwritten.
UPDATE settings
   SET value = '1.0.1274',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value LIKE '1.0.%'
   AND CAST(SUBSTR(value, 5) AS INTEGER) < 1274;
