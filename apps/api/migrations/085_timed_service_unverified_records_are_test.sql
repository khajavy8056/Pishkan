UPDATE timed_services
SET is_test_data = 1
WHERE verification_status <> 'verified';
