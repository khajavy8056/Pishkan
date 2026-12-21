-- 099: store the primary search phrase separately from related tags.
-- Related keyword phrases remain in `tags`; the primary phrase feeds the
-- editor, page metadata and Article structured data.
ALTER TABLE blog_posts ADD COLUMN main_keyword TEXT;
