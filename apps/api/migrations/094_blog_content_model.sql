-- 094: blog content model — the professional article standard.
-- Adds to blog_posts:
--   writer_notes   private, admin-only writer notes (never public HTML)
--   sources        JSON array of {title,url} shown as «منابع» with fact-check
--   review_date    fact-check date (ر استی‌آزمایی) shown with the sources
--   faq            JSON array of {q,a} — rendered as the FAQ accordion
--   tips           JSON array of strings — the «نکات مهم» box
--   cta_*          call-to-action bound to a REAL published service slug
-- and a new table blog_link_suggestions for the private
-- «یادداشت‌های نویسنده و پیشنهادهای لینک‌سازی آینده» workflow.
-- JSON columns default to '[]' so existing rows keep working untouched.

ALTER TABLE blog_posts ADD COLUMN writer_notes TEXT;
ALTER TABLE blog_posts ADD COLUMN sources TEXT NOT NULL DEFAULT '[]';
ALTER TABLE blog_posts ADD COLUMN review_date TEXT;
ALTER TABLE blog_posts ADD COLUMN faq TEXT NOT NULL DEFAULT '[]';
ALTER TABLE blog_posts ADD COLUMN tips TEXT NOT NULL DEFAULT '[]';
ALTER TABLE blog_posts ADD COLUMN cta_service_slug TEXT;
ALTER TABLE blog_posts ADD COLUMN cta_title TEXT;
ALTER TABLE blog_posts ADD COLUMN cta_body TEXT;
ALTER TABLE blog_posts ADD COLUMN cta_button_text TEXT;

CREATE TABLE IF NOT EXISTS blog_link_suggestions (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  proposed_title TEXT NOT NULL,      -- proposed future article title
  main_keyword TEXT,                 -- its main keyword
  anchor_text TEXT NOT NULL,         -- exact anchor phrase to place here
  location TEXT,                     -- precise location inside THIS article
  reason TEXT,                       -- relevance / why the link helps
  priority TEXT NOT NULL DEFAULT 'medium',   -- high | medium | low
  status TEXT NOT NULL DEFAULT 'suggested',  -- suggested | planned | produced | linked
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_blog_link_suggestions_post ON blog_link_suggestions(post_id);
