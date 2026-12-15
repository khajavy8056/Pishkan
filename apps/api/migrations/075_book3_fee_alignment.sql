-- 075: align nine existing service fees with the official Book3 price list.
--
-- `docs/service-import/Book3.csv` repeated nine services that already existed
-- with different (higher, current) fees. The seed is the source of truth for a
-- fresh install, but `seedCatalog` never overwrites a row it finds, so an
-- office that installed before this release would keep the old sample fees.
-- Each statement only touches a row still holding the previous default: an
-- office that deliberately priced a service keeps its number untouched.

UPDATE services SET base_fee = 2500000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'business-license-issue' AND base_fee = 1500000;

UPDATE services SET base_fee = 2500000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'business-license-renewal' AND base_fee = 800000;

UPDATE services SET base_fee = 4200000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'vehicle-transfer-tax' AND base_fee = 250000;

UPDATE services SET base_fee = 698000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'traffic-fines-payment' AND base_fee = 150000;

UPDATE services SET base_fee = 659000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'highway-toll-payment' AND base_fee = 150000;

UPDATE services SET base_fee = 659000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'traffic-plan-debt-inquiry' AND base_fee = 150000;

UPDATE services SET base_fee = 1396000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'plate-history-inquiry' AND base_fee = 200000;

UPDATE services SET base_fee = 3500000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'unemployment-insurance' AND base_fee = 600000;

UPDATE services SET base_fee = 4200000, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'annual-vehicle-toll' AND base_fee = 150000;
