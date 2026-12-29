-- Which channel can actually reach this phone.
--
-- A row in `customer_devices` used to mean exactly one thing: "Google gave this
-- installation an FCM token". That is only one of the two ways a notice reaches
-- a customer. The app also polls its own notification feed and raises the tray
-- notification itself, and that path keeps working on phones where Google Play
-- services is absent, where the network to Google is filtered, or where Firebase
-- answers SERVICE_NOT_INTERNAL / SERVICE_NOT_AVAILABLE forever.
--
-- Those phones had no row at all — so the server reported «این حساب هیچ گوشی
-- ثبت‌شده‌ای ندارد» (NO_DEVICE) for an account whose app was installed, signed
-- in and receiving every notice through the feed. The operator was then sent to
-- examine the Firebase key while the real cause was the phone.
--
--   transport = 'fcm'   the row holds a real FCM token; a send can go out now
--   transport = 'feed'  the phone is known and gets notices from the feed
--                       (in-app immediately, tray on the next background poll);
--                       nothing can be pushed to it. Its token column carries
--                       'feed:<install id>' so the same install is never stored
--                       twice.
--
-- `install_id` is the app's stable per-installation id. It exists so the feed
-- row can be dropped automatically the moment the same phone finally obtains an
-- FCM token: one physical phone must never count as two devices.
--
-- The default keeps every historical row exactly as it was — 'fcm' is what all
-- of them were.
ALTER TABLE customer_devices ADD COLUMN transport TEXT NOT NULL DEFAULT 'fcm';
ALTER TABLE customer_devices ADD COLUMN install_id TEXT;
CREATE INDEX IF NOT EXISTS idx_customer_devices_user_transport ON customer_devices(user_id, transport);
CREATE INDEX IF NOT EXISTS idx_customer_devices_install ON customer_devices(install_id);
