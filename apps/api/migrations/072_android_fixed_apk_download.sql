-- Publish the next signed Android build only when the current value is still
-- the previous release default; keep an office-set latest version untouched.
UPDATE settings
   SET value = '1.0.1253',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.latest_version'
   AND value = '1.0.1252';

-- All customer-facing APK links now point to one server-owned stable path.
UPDATE settings
   SET value = '/downloads/pishkan-android-latest.apk',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'landing.app_android_url';

-- Retire the former per-install/external update target. The app config now
-- returns the fixed server path and this legacy row is not read by the API.
UPDATE settings
   SET value = '',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'app.update_url';
