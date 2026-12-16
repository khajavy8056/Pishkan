-- 078: correct the negative-points threshold in the seeded FAQ for
-- `driving-license-penalty-points-inquiry`.
--
-- The 1.0.1256 Book3 release seeded a wrong figure ("24 points → licence
-- suspended"). ماده ۷ قانون رسیدگی به تخلفات رانندگی sets the thresholds at
-- 30 (three-month suspension), then 25 (six months), then 20 (revocation).
-- The seed in `catalog/seo/vehicle-services.ts` is fixed, which covers new
-- installs; `seedCatalog` never rewrites an existing row, so an installation
-- that already seeded 1.0.1256 keeps the old sentence inside `seo_json`
-- until this additive, guarded REPLACE runs.
--
-- Only the exact wrong sentence is replaced, and only on that one service; a
-- manager who edited the FAQ in the panel is left untouched.

UPDATE services
   SET seo_json = REPLACE(
         seo_json,
         'جمع نمرات منفی برابر ۲۴ به ضبط گواهینامه منجر می‌شود.',
         'رسیدن به ۳۰ نمره منفی به ضبط سه‌ماهه گواهینامه، ۲۵ نمره بعدی به ضبط شش‌ماهه و ۲۰ نمره بعدی به ابطال گواهینامه منجر می‌شود.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'driving-license-penalty-points-inquiry'
   AND seo_json LIKE '%جمع نمرات منفی برابر ۲۴ به ضبط گواهینامه منجر می‌شود.%';
