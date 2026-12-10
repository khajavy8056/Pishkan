-- Operator-recorded disbursements to an organization. These are not office
-- expenses or verified bank transfers. Reversals are append-only corrections.
CREATE TABLE IF NOT EXISTS organization_disbursements (
  id TEXT PRIMARY KEY,
  operation_key TEXT NOT NULL UNIQUE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  amount BIGINT NOT NULL CHECK (amount <> 0),
  paid_on TEXT NOT NULL,
  recipient TEXT NOT NULL,
  method TEXT NOT NULL,
  reference TEXT NOT NULL,
  note TEXT,
  reversal_of TEXT UNIQUE REFERENCES organization_disbursements(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_organization_disbursements_date ON organization_disbursements(paid_on);
CREATE INDEX IF NOT EXISTS ix_organization_disbursements_invoice ON organization_disbursements(invoice_id);

-- Prevent accidentally recording the same reference twice for one invoice.
-- A reversal releases its claim, so a corrected replacement can be recorded.
CREATE TABLE IF NOT EXISTS organization_disbursement_claims (
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  method TEXT NOT NULL,
  reference TEXT NOT NULL,
  disbursement_id TEXT NOT NULL UNIQUE REFERENCES organization_disbursements(id),
  PRIMARY KEY (invoice_id, method, reference)
);
CREATE INDEX IF NOT EXISTS ix_payments_report_status_date ON payments(status, created_at);
CREATE INDEX IF NOT EXISTS ix_compensation_payment_report ON compensation_entries(payment_id, kind);
CREATE INDEX IF NOT EXISTS ix_compensation_report_date ON compensation_entries(created_at);
