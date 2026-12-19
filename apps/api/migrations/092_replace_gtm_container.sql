-- 092: Move the shipped GTM container to GTM-TB9GLZGS (the office's current
-- container). Only an empty slot or the PREVIOUS shipped default
-- (GTM-PFDDXVGR, set by 091) is replaced — an ID an operator typed by hand
-- is never overwritten. Idempotent.
UPDATE settings SET value = 'GTM-TB9GLZGS'
 WHERE key = 'seo.gtm_container_id'
   AND (value IS NULL OR value = '' OR value = 'GTM-PFDDXVGR');
