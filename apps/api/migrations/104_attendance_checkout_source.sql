-- The exit half of attendance: *why* someone left and *how* the exit was made.
--
-- An attendance row has always recorded two instants. It could not say that a
-- shift was closed by signing out, that the person left two hours before the
-- shift ended, or why — so the office saw a short day with no explanation and
-- the payroll derived from it was quietly wrong.
--
--   checkout_source    self | early | auto_logout | admin
--   early_exit_reason  the reason the employee picked (or «خروج از حساب»)
--   early_exit_note    the sentence they wrote in the dialog
--
-- All three are nullable: every historical row keeps working, and a normal exit
-- at the end of the shift stores nothing new.
ALTER TABLE attendance ADD COLUMN checkout_source TEXT;
ALTER TABLE attendance ADD COLUMN early_exit_reason TEXT;
ALTER TABLE attendance ADD COLUMN early_exit_note TEXT;
