-- Restore the office container for installations moved to the 092 default.
-- Preserve an explicitly cleared setting and all other custom containers.
UPDATE settings SET value = 'GTM-PFDDXVGR'
 WHERE key = 'seo.gtm_container_id' AND value = 'GTM-TB9GLZGS';
