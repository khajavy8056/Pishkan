-- 083: shorten the default SEO title to the 30–60 character audit range.
--
-- 074 seeded the original 68-character wording ("…، ثبت درخواست و پیگیری
-- پرونده") for installations that never opened the SEO settings; the site
-- audit flags anything over 60 characters (SEO-02). Only that untouched
-- default is rewritten — a title an office typed themselves is kept, exactly
-- like the brand-name migrations. Fresh installs already receive the shorter
-- wording from `definitions.ts`.

UPDATE settings
   SET value = 'تک پیشخوان | خدمات اداری و دولتی آنلاین، پیگیری پرونده',
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE key = 'seo.meta_title'
   AND value = 'تک پیشخوان | خدمات اداری و دولتی آنلاین، ثبت درخواست و پیگیری پرونده';
