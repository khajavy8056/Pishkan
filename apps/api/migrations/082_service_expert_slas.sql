-- Expert execution SLAs are measured in minutes (not organisation processing days).
-- Existing service estimates provide a complexity proxy: services historically
-- estimated at more days receive a longer expert-work SLA, clamped to 60–200 min.
UPDATE services
   SET estimated_minutes = MIN(200, MAX(60, 60 + (MAX(1, COALESCE(estimated_days, 1)) - 1) * 5)),
       estimated_days = 1,
       urgent_enabled = 1,
       urgent_percent = 30,
       urgent_minutes = ROUND(15 + MIN(140, MAX(0, (MAX(1, COALESCE(estimated_days, 1)) - 1) * 5)) * 15.0 / 140),
       urgent_days = 1,
       urgent_capacity = 5,
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT);

-- Guides seeded with the former multi-day estimate must not contradict the new
-- expert-work SLA. Keep administrator-authored guide text untouched unless it
-- still describes the old generated day-based estimate.
UPDATE services
   SET guide_json = json_set(guide_json, '$.durationNote', 'زمان تقریبی اجرای کارشناسی این خدمت بین یک تا سه ساعت و ۲۰ دقیقهٔ کاری است؛ با انتخاب «انجام فوری» به ۱۵ تا ۳۰ دقیقه کاهش می‌یابد.')
 WHERE guide_json IS NOT NULL
   AND json_valid(guide_json)
   AND json_extract(guide_json, '$.durationNote') LIKE 'زمان تقریبی انجام این خدمت حدود%روز کاری است%';
