-- @pg-only
-- Upgrade 32-bit INTEGER monetary columns to 64-bit BIGINT in PostgreSQL
-- to prevent overflow above ~2.14B Rials (~214M Tomans).

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND data_type = 'integer'
      AND (
        column_name IN (
          'amount', 'paid_amount', 'total_amount', 'basis_amount',
          'monthly_amount', 'min_amount', 'reward_amount',
          'balance', 'balance_before', 'balance_after'
        )
        OR column_name LIKE '%\_rial' ESCAPE '\'
        OR column_name LIKE '%\_amount' ESCAPE '\'
      )
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE BIGINT', r.table_name, r.column_name);
  END LOOP;
END $$;
