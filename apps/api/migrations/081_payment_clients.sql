-- Persist only a fixed client kind for payment return routing. The callback
-- still verifies with the provider server-side; this column never changes the
-- amount, owner, or financial effect of a payment.
ALTER TABLE payments ADD COLUMN client_platform TEXT NOT NULL DEFAULT 'web';
