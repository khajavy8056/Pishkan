-- 091: Ship the office Google Tag Manager container (GTM-PFDDXVGR) as the
-- live default. Every installed server already has a row for this key
-- (ensureSettingDefaults seeds the catalogue on boot), so changing the
-- catalogue default alone would never reach production — this fills the
-- slot once. An ID an operator set deliberately is never overwritten:
-- only NULL or empty values are replaced. Idempotent.
UPDATE settings SET value = 'GTM-PFDDXVGR'
 WHERE key = 'seo.gtm_container_id' AND (value IS NULL OR value = '');
