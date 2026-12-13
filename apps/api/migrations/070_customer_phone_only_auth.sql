-- Customer authentication is phone-only: one mobile-number flow with OTP
-- handles both returning customers and new registrations.
UPDATE settings SET value = 'true' WHERE key = 'auth.customer_otp_enabled';
UPDATE settings SET value = 'false' WHERE key = 'auth.customer_password_enabled';
UPDATE settings SET value = 'false' WHERE key = 'auth.customer_combined_required';
UPDATE settings SET value = 'false' WHERE key = 'auth.allow_customer_password_reset';
