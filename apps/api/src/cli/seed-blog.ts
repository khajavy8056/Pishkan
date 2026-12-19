import { migrate } from '../db/migrate.js';
import { closeDb, one } from '../db/index.js';
import {
  createCategory, createPost, listCategories, slugifyFa, updatePost,
} from '../modules/blog/service.js';
import { SEED_BLOG_CATEGORIES, type SeedArticle } from '../modules/blog/seed-articles/types.js';
import { SEED_ARTICLES } from '../modules/blog/seed-articles/index.js';

/**
 * Seed the 20 researched articles as DRAFTS (never published — publishing
 * requires explicit human approval), after making sure their blog categories
 * exist and a real staff/admin user is available as the author.
 *
 * Idempotent: an article whose slug already exists is skipped.
 * Run: npm run seed:blog --workspace apps/api
 */

const REVIEW = '2026-12-19';

async function ensureAuthor(): Promise<{ id: string; name: string }> {
  const row = await one<{ id: string; full_name: string }>(
    `SELECT id, full_name FROM users WHERE kind = 'admin' AND status = 'active'
      ORDER BY created_at ASC LIMIT 1`,
  ) ?? await one<{ id: string; full_name: string }>(
    `SELECT id, full_name FROM users WHERE kind = 'staff' AND status = 'active'
      ORDER BY created_at ASC LIMIT 1`,
  );
  if (!row) {
    throw new Error('No active admin/staff user found — run `npm run seed` first to create the bootstrap admin.');
  }
  return { id: row.id, name: row.full_name || 'مدیر محتوا' };
}

async function ensureCategories(actor: { id: string; name: string }) {
  const existing = await listCategories();
  const bySlug = new Map(existing.map((c) => [c.slug, c]));
  for (const cat of SEED_BLOG_CATEGORIES) {
    if (bySlug.has(cat.slug)) continue;
    await createCategory({
      title: cat.title, slug: cat.slug, description: cat.description,
      icon: cat.icon, color: cat.color, sortOrder: 0, isActive: true,
    }, actor);
    console.log(`[seed-blog] category created: ${cat.slug}`);
  }
  const fresh = await listCategories();
  return new Map(fresh.map((c) => [c.slug, c.id]));
}

async function verifyCtaSlugs(articles: SeedArticle[]) {
  const missing: string[] = [];
  for (const article of articles) {
    const row = await one<{ slug: string }>(
      'SELECT slug FROM services WHERE slug = ? AND is_published = 1 AND is_custom = 0 AND archived_at IS NULL',
      [article.cta.serviceSlug],
    );
    if (!row) missing.push(`${article.slug} -> ${article.cta.serviceSlug}`);
  }
  if (missing.length) {
    throw new Error(`CTA points at a service that is not published (seed the catalogue first):\n  ${missing.join('\n  ')}`);
  }
}

await migrate({ log: (m) => console.log(`[migrate] ${m}`) });

const author = await ensureAuthor();
const categories = await ensureCategories(author);
await verifyCtaSlugs(SEED_ARTICLES);

  let created = 0;
  let updated = 0;
  let skipped = 0;
for (const article of SEED_ARTICLES) {
  const existing = await one<{ id: string; status: string }>(
    'SELECT id, status FROM blog_posts WHERE slug = ?', [article.slug],
  );

  const categoryId = categories.get(article.categorySlug);
  if (!categoryId) throw new Error(`Category not found after ensure: ${article.categorySlug}`);

  const payload = {
    slug: article.slug,
    title: article.title,
    subtitle: article.subtitle,
    excerpt: article.excerpt,
    content: article.content,
    categoryId,
    tags: article.tags,
    coverUrl: article.coverUrl,
    coverAlt: article.coverAlt,
    status: 'draft' as const,          // drafts only — no public publishing
    seoTitle: article.seoTitle,
    seoDescription: article.seoDescription,
    sources: article.sources,
    reviewDate: article.reviewDate || REVIEW,
    faq: article.faq,
    tips: article.tips,
    cta: article.cta,
    writerNotes: article.writerNotes,
    linkSuggestions: article.linkSuggestions,
  };

  if (existing) {
    // Never touch published/archived posts from the seeder; refresh drafts in
    // place so content-quality passes propagate without duplicating rows.
    if (existing.status !== 'draft') { skipped += 1; continue; }
    await updatePost(
      existing.id, payload,
      { id: author.id, name: author.name },
      { canManage: true, canPublish: false },
    );
    updated += 1;
    console.log(`[seed-blog] draft updated: ${article.slug}`);
    continue;
  }

  const post = await createPost(payload, author, false);
  created += 1;
  console.log(`[seed-blog] draft created: ${post.slug} (${post.readingMinutes} min)`);
}

console.log(`[seed-blog] done. created=${created} updated=${updated} skipped=${skipped} total=${SEED_ARTICLES.length}`);
console.log('[seed-blog] all articles are DRAFTS — review them in the studio, then publish explicitly.');
await closeDb();
