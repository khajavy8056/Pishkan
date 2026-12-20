import { one, tx } from '../../db/index.js';
import { safeErrorText } from '../../lib/safe-log.js';
import {
  createCategory, createPost, listCategories, updatePost,
} from './service.js';
import { SEED_BLOG_CATEGORIES, type SeedArticle } from './seed-articles/types.js';
import { SEED_ARTICLES } from './seed-articles/index.js';

/**
 * Blog content seed — the researched starter articles plus their categories.
 *
 * Two entry points share the same idempotent upsert:
 *  - `seedBlogArticles()` — CLI (`npm run seed:blog`): refreshes drafts in
 *    place, never touches published/archived rows. With `publish: true` it
 *    creates/updates articles as published (explicit human approval).
 *  - `seedBlogIfEmpty()` — deployment/API bootstrap: runs ONLY while the table
 *    has zero articles, and publishes the complete starter set. Once anything
 *    exists the office's drafts and edits are never overwritten by a restart.
 *
 * The entire operation is transactional: a failed fresh-install seed leaves
 *    no partial categories/posts, so the next boot/deploy can safely retry.
 * CTA slugs are checked against the live catalogue before any write.
 */

const REVIEW = '2026-12-19';

type Log = (m: string) => void;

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

async function ensureCategories(actor: { id: string; name: string }, log: Log) {
  const existing = await listCategories();
  const bySlug = new Map(existing.map((c) => [c.slug, c]));
  for (const cat of SEED_BLOG_CATEGORIES) {
    if (bySlug.has(cat.slug)) continue;
    await createCategory({
      title: cat.title, slug: cat.slug, description: cat.description,
      icon: cat.icon, color: cat.color, sortOrder: 0, isActive: true,
    }, actor);
    log(`[seed-blog] category prepared: ${cat.slug}`);
  }
  const fresh = await listCategories();
  return new Map(fresh.map((c) => [c.slug, c.id]));
}

async function verifyCtaSlugs(articles: SeedArticle[], log: Log) {
  const missing: string[] = [];
  for (const article of articles) {
    const row = await one<{ slug: string }>(
      'SELECT slug FROM services WHERE slug = ? AND is_published = 1 AND is_custom = 0 AND archived_at IS NULL',
      [article.cta.serviceSlug],
    );
    if (!row) missing.push(`${article.slug} -> ${article.cta.serviceSlug}`);
  }
  if (missing.length) {
    // Service/article slugs are non-sensitive and tell the operator exactly
    // which editorial CTA needs a published catalogue target before retrying.
    log(`[seed-blog] CTA validation missing published services: ${missing.join(', ')}`);
    throw new Error(`CTA points at a service that is not published (seed the catalogue first):\n  ${missing.join('\n  ')}`);
  }
}

export interface SeedBlogOptions {
  /** Create/update articles as published. Off = drafts only. */
  publish?: boolean;
  log?: Log;
}

async function seedBlogArticlesInTransaction(opts: SeedBlogOptions) {
  const publish = opts.publish ?? false;
  const log: Log = opts.log ?? (() => {});
  let stage = 'author lookup';
  try {
    const author = await ensureAuthor();
    stage = 'category preparation';
    const categories = await ensureCategories(author, log);
    stage = 'CTA verification';
    await verifyCtaSlugs(SEED_ARTICLES, log);

    let created = 0;
    let updated = 0;
    let published = 0;
    let skipped = 0;
    for (const article of SEED_ARTICLES) {
      stage = `article ${article.slug}`;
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
        status: (publish ? 'published' : 'draft') as 'published' | 'draft',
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
        // (`publish` lifts a refreshed draft to published — explicit approval only.)
        if (existing.status !== 'draft') { skipped += 1; continue; }
        await updatePost(
          existing.id, payload,
          { id: author.id, name: author.name },
          { canManage: true, canPublish: publish },
        );
        updated += 1;
        if (publish) published += 1;
        log(`[seed-blog] draft updated: ${article.slug}${publish ? ' + published' : ''}`);
        continue;
      }

      const post = await createPost(payload, author, publish);
      created += 1;
      if (publish) published += 1;
      log(`[seed-blog] ${publish ? 'published' : 'draft'} created: ${post.slug} (${post.readingMinutes} min)`);
    }

    log(`[seed-blog] done. created=${created} updated=${updated} published=${published} skipped=${skipped} total=${SEED_ARTICLES.length}`);
    return { created, updated, published, skipped };
  } catch (error) {
    log(`[seed-blog] failed during ${stage}: ${safeErrorText(error)}`);
    throw error;
  }
}

export async function seedBlogArticles(opts: SeedBlogOptions = {}): Promise<{
  created: number; updated: number; published: number; skipped: number;
}> {
  return tx(() => seedBlogArticlesInTransaction(opts));
}

/**
 * Fresh-install bootstrap for deploy/API boot: seed the starter articles
 * (published) only while not a single article exists. Never runs against a
 * blog that the office already has — drafts, edits and unpublish decisions win.
 * The empty check and seed share a transaction, including a complete rollback
 * if the starter content cannot be safely created.
 */
export async function seedBlogIfEmpty(opts: SeedBlogOptions = {}): Promise<boolean> {
  return tx(async () => {
    const row = await one<{ c: number | string }>('SELECT COUNT(*) AS c FROM blog_posts');
    if (Number(row?.c ?? 0) > 0) {
      opts.log?.('[seed-blog] skipped: blog_posts is not empty; existing editorial state preserved');
      return false;
    }
    await seedBlogArticlesInTransaction({ ...opts, publish: true });
    return true;
  });
}
