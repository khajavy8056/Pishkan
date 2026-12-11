-- 067: per-service SEO metadata (admin-managed) for public service pages.
-- Stored as JSON so advanced fields can evolve without further schema churn.
-- Read by public service pages, server HTML meta injection, and sitemap logic.

ALTER TABLE services ADD COLUMN seo_json TEXT NOT NULL DEFAULT '{}';
