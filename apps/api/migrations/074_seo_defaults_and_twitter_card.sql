-- 074: give existing installations the authored SEO defaults.
--
-- Changing a default in `definitions.ts` only affects a fresh install:
-- `ensureSettingDefaults` inserts missing keys and leaves every existing row
-- untouched. The SEO keys were added with an empty default, so an office that
-- has never opened «تنظیمات سامانه ← سئو» ships pages with no title, no meta
-- description, no keywords and no social preview image — exactly the defaults
-- the landing/SEO work now supplies.
--
-- Every statement is guarded: a row the office has filled in keeps its value,
-- and re-running this by hand cannot overwrite a deliberate choice. The empty
-- string (or missing row) is the only state replaced.

UPDATE settings
   SET value = 'تک پیشخوان | خدمات اداری و دولتی آنلاین، ثبت درخواست و پیگیری پرونده',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'seo.meta_title'
   AND (value IS NULL OR TRIM(value) = '');

UPDATE settings
   SET value = 'خدمات دفتر پیشخوان دولت به‌صورت آنلاین: ثبت درخواست خدمات اداری و دولتی، بارگذاری مدارک، پیگیری شفاف پرونده و پرداخت آنلاین؛ سریع، ساده و مطمئن.',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'seo.meta_description'
   AND (value IS NULL OR TRIM(value) = '');

UPDATE settings
   SET value = 'خدمات آنلاین، دفتر پیشخوان دولت، خدمات دولتی، ثبت درخواست، پیگیری پرونده، پرداخت آنلاین، خدمات اداری',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'seo.meta_keywords'
   AND (value IS NULL OR TRIM(value) = '');

UPDATE settings
   SET value = '/images/og-cover.jpg',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'seo.og_image_url'
   AND (value IS NULL OR TRIM(value) = '');

-- New key: the social card type. Inserted only when some installation exists,
-- matching how 033 adds settings; a fresh database gets it from the seed.
INSERT INTO settings (key, value, group_name, is_secret, updated_at)
SELECT 'seo.twitter_card', 'summary_large_image', 'seo', 0, CURRENT_TIMESTAMP
 WHERE EXISTS (SELECT 1 FROM settings)
   AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'seo.twitter_card');
