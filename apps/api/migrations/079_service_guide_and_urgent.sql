-- 079: per-service customer guide + urgency defaults for the 91 Book3 services.
--
-- 1) `guide_json` sits parallel to `seo_json`: an authored, customer-facing
--    guide (intro, eligibility, preparation, steps, tips, warnings, duration
--    note) shown on the service page, in the app, in the staff case panel and
--    exported through the full-services workbook.
-- 2) The 91 services added in 1.0.1256 were seeded without an urgency policy,
--    so «انجام فوری» never appeared for them. Each statement below only
--    touches a row that still holds the untouched seeded defaults (disabled,
--    zero percent/capacity, one-day/1440-minute placeholder); an office that
--    has configured urgency itself keeps its numbers.
--    Rule: percent = clamp(round(days × 14.4), 20, 35); urgent duration =
--    half the normal duration in whole days (12 hours for same-day service);
--    urgent capacity 5.

ALTER TABLE services ADD COLUMN guide_json TEXT NOT NULL DEFAULT '{}';

UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'worker-complaint' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'labor-award-objection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'labor-identity-verification' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'labor-notice-registration' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-connection-registration' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-name-change' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-meter-replacement' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-debt-settlement' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'wastewater-connection-registration' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-address-correction' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-meter-test' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-leak-report' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-meter-splitting' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-records-inquiry' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-mobile-registration' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-meter-reading' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-bill-payment' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-connection-collection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-details-change' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-meter-relocation' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-bill-duplicate' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'water-bill-receive' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'setad-token-purchase' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'setad-documents-download' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'setad-bid-participation' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'municipal-fees-payment' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'municipal-permit-renewal' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'municipal-permit-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'isaar-relative-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'isaar-card-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'isaar-sheba-registration' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'isaar-livelihood-aid' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'isaar-tek-loan-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 10080, urgent_days = 7, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'heritage-approval-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'heritage-feasibility-study' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 10080, urgent_days = 7, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'heritage-license-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'heritage-license-amendment' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'heritage-license-changes' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'heritage-license-renewal' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-bill-records' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-payment-list' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-reading-settlement' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-name-change' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-phone-correction' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-bill-amount-correction' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-meter-test' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-bill-dispute' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-address-postal-correction' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-disconnection-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-consumption-type-change' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-regulator-relocation' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-reconnection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-bill-calculation-details' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-meter-replacement' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-equipment-collection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-capacity-piping-change' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'gas-meter-splitting' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-meter-details-correction' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-owner-tenant-settlement' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-connection-activation' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-reissuance' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-permanent-collection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-consumption-records' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-payment-records' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-tariff-change' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-self-declaration' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-midterm-bill' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 7200, urgent_days = 5, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-connection-establishment' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-meter-request' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-connection-splitting' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-connection-merging' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-temporary-to-permanent' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-ownership-change' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-meter-test-replacement' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-temporary-collection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-connection-service-correction' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-permanent-connection-collection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 2880, urgent_days = 2, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-reinstallation' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-temporary-disconnection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-reconnection' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-subscriber-info-correction' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'electricity-connection-invoice' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'car-inspection-certificate' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'driving-license-validation' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'odd-plates-list-certificate' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'vehicle-card-document-followup' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'driving-license-penalty-points-inquiry' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 20, urgent_minutes = 720, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'driving-license-status-inquiry' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'tax-consultant-registration' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 29, urgent_minutes = 1440, urgent_days = 1, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'tax-debt-inquiry' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
UPDATE services SET urgent_enabled = 1, urgent_percent = 35, urgent_minutes = 4320, urgent_days = 3, urgent_capacity = 5, updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'business-license-amendment' AND urgent_enabled = 0 AND urgent_percent = 0 AND urgent_capacity = 0 AND urgent_days = 1 AND urgent_minutes = 1440;
