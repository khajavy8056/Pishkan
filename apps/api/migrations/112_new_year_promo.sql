-- A real, redeemable New Year code — not a picture of one.
--
-- The corner greeting card on the public site shows a discount code. A code a
-- customer can read but the checkout has never heard of is worse than no
-- campaign at all, so the card is driven by this row: the API reads the code,
-- checks that it is currently usable, and only then advertises it. If the office
-- edits or deactivates the row in «کدهای تخفیف», the card follows within a
-- minute — no second place to keep in sync.
--
-- Window: 2026-12-28 → 2027-01-10 (the Gregorian New Year sale). 20% off the
-- office fee, one redemption per customer, 200 redemptions in total.
--
-- Written as `INSERT … SELECT … WHERE NOT EXISTS` rather than `INSERT OR
-- IGNORE`, the same portable shape migrations 033 and 074 use: `INSERT OR
-- IGNORE` is SQLite-only, and this migration has to apply on PostgreSQL too. It
-- also means a row the office already created with this code wins.
INSERT INTO discount_codes (
  id, code, title, type, value, max_discount, min_amount,
  usage_limit, per_customer_limit, used_count,
  service_id, category_id, starts_at, expires_at, is_active, audience,
  created_by, created_at, updated_at
)
SELECT
  'dsc_newyear2027', 'TAK2027', 'تخفیف ۲۰٪ سال نو میلادی', 'percent', 20, NULL, 0,
  200, 1, 0,
  NULL, NULL, '2026-12-28T00:00:00.000Z', '2027-01-10T23:59:59.000Z', 1, 'code',
  NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
 WHERE NOT EXISTS (SELECT 1 FROM discount_codes WHERE code = 'TAK2027');

-- The card is on by default, and it advertises the code above until the office
-- points it at a different one.
INSERT INTO settings (key, value, group_name, is_secret, updated_at)
SELECT 'promo.new_year_card_enabled', 'true', 'broadcasts', 0, CURRENT_TIMESTAMP
 WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'promo.new_year_card_enabled');

INSERT INTO settings (key, value, group_name, is_secret, updated_at)
SELECT 'promo.new_year_code', 'TAK2027', 'broadcasts', 0, CURRENT_TIMESTAMP
 WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'promo.new_year_code');
