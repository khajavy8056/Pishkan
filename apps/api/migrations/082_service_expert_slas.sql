-- Expert execution SLAs are measured in minutes (not organisation processing days).
-- Existing service estimates provide a complexity proxy: services historically
-- estimated at more days receive a longer expert-work SLA, clamped to 60–200 min.
-- Use CASE expressions rather than scalar MIN/MAX so this migration runs on both
-- SQLite and PostgreSQL (where MIN/MAX are aggregate functions).
UPDATE services
   SET estimated_minutes = CASE
         WHEN COALESCE(estimated_days, 1) <= 1 THEN 60
         WHEN 60 + (COALESCE(estimated_days, 1) - 1) * 5 >= 200 THEN 200
         ELSE 60 + (COALESCE(estimated_days, 1) - 1) * 5
       END,
       estimated_days = 1,
       urgent_enabled = 1,
       urgent_percent = 30,
       urgent_minutes = CASE
         WHEN COALESCE(estimated_days, 1) <= 1 THEN 15
         WHEN (COALESCE(estimated_days, 1) - 1) * 5 >= 140 THEN 30
         ELSE ROUND(15 + (COALESCE(estimated_days, 1) - 1) * 5 * 15.0 / 140)
       END,
       urgent_days = 1,
       urgent_capacity = 5,
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT);

-- Guides seeded with the former multi-day estimate must not contradict the new
-- expert-work SLA. Keep administrator-authored guide text untouched unless it
-- still describes the old generated day-based estimate.
-- @begin:sqlite
UPDATE services
   SET guide_json = json_set(guide_json, '$.durationNote', 'زمان تقریبی اجرای کارشناسی این خدمت بین یک تا سه ساعت و ۲۰ دقیقهٔ کاری است؛ با انتخاب «انجام فوری» به ۱۵ تا ۳۰ دقیقه کاهش می‌یابد.')
 WHERE guide_json IS NOT NULL
   AND json_valid(guide_json)
   AND json_extract(guide_json, '$.durationNote') LIKE 'زمان تقریبی انجام این خدمت حدود%روز کاری است%';
-- @end:sqlite
-- @begin:postgres
WITH parsed_guides AS MATERIALIZED (
  SELECT slug,
         CASE WHEN pg_input_is_valid(guide_json, 'jsonb') THEN guide_json::jsonb END AS guide
    FROM services
   WHERE guide_json IS NOT NULL
)
UPDATE services AS service
   SET guide_json = jsonb_set(parsed_guides.guide, '{durationNote}', to_jsonb('زمان تقریبی اجرای کارشناسی این خدمت بین یک تا سه ساعت و ۲۰ دقیقهٔ کاری است؛ با انتخاب «انجام فوری» به ۱۵ تا ۳۰ دقیقه کاهش می‌یابد.'::text))::text
  FROM parsed_guides
 WHERE service.slug = parsed_guides.slug
   AND parsed_guides.guide IS NOT NULL
   AND parsed_guides.guide->>'durationNote' LIKE 'زمان تقریبی انجام این خدمت حدود%روز کاری است%';
-- @end:postgres
