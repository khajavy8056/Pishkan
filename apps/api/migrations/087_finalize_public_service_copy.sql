-- The public catalogue copy is final: no "sample / pending approval" wording
-- anywhere on the site. Only values that still hold the old default text are
-- rewritten, so any deliberate operator customisation is preserved.
UPDATE settings
SET value = 'فهرست خدمات را ببینید، شرایط و مدارک هر خدمت را بررسی کنید و درخواست خود را آنلاین ثبت کنید.',
    updated_at = '2026-12-18T17:45:00.000Z'
WHERE key = 'services.catalog_notice'
  AND value = 'هزینه‌ها و شرایط نمایش‌داده‌شده نمونه هستند و هزینه نهایی پس از بررسی مدارک اعلام می‌شود.';

-- Costs and conditions are final; drop the sample-review marker everywhere.
UPDATE services SET needs_review = 0 WHERE needs_review = 1;

UPDATE services
SET contact_notice = NULL,
    updated_at = '2026-12-18T17:45:00.000Z'
WHERE contact_notice = 'هزینه و زمان نمایش‌داده‌شده نمونه است و پس از بررسی مدارک تأیید می‌شود.';

UPDATE services SET guide_json = replace(
  guide_json,
  'هزینهٔ نمایش‌داده‌شده حق‌الزحمهٔ دفتر است و پس از بررسی مدارک نهایی می‌شود.',
  'هزینهٔ اعلام‌شده حق‌الزحمهٔ دفتر است.')
WHERE guide_json LIKE '%پس از بررسی مدارک نهایی می‌شود%';

UPDATE services SET guide_json = replace(
  guide_json,
  'هزینهٔ این خدمت توافقی است و پس از بررسی مدارک توسط کارشناس اعلام می‌شود.',
  'هزینهٔ این خدمت توافقی است و پیش از شروع کار توسط کارشناس اعلام می‌شود.')
WHERE guide_json LIKE '%پس از بررسی مدارک توسط کارشناس اعلام می‌شود%';
