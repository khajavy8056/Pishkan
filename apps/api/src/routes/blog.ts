import { one, tx } from '../db/index.js';
import { Router } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import { asyncRoute, rateLimit, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import { created, ok } from '../http/respond.js';
import { param } from '../http/params.js';
import { hasPermission } from '../lib/permissions.js';
import { getFile, resolveStoragePath } from '../modules/media/service.js';
import {
  blogStats, createCategory, createComment, createPost, decideComment, deleteCategory, deleteComment,
  deletePost, getAdminPost, getPreviewPost, getPublicPost, listAdminComments, listAdminPosts, listCategories,
  listPublicPosts, listSubscribers, mediaReferencedByBlog, popularPosts, setSubscriberActive,
  sanitizeBlogHtml, slugifyFa, sitemapPosts, subscribe, updateCategory, updatePost,
} from '../modules/blog/service.js';

/**
 * Blog HTTP surface.
 *
 *  - `publicBlogRouter` (/api/public/blog): published articles, categories,
 *    popular list, moderated comment submission, newsletter signup and the
 *    public media gateway for uploaded cover/inline images.
 *  - `blogRouter` (/api/blog): the WordPress-like studio. Every route is
 *    gated by a `blog.*` permission, so the section belongs to the super
 *    admin, the seeded content-manager role, or any role the admin grants
 *    these permissions to (a percentage employee included).
 *  - `blogSeoRouter`: /sitemap.xml + /robots.txt at the site root.
 */

const pageParams = (req: any) => ({
  page: Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1),
  pageSize: Math.min(100, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '20'), 10) || 20)),
});

const actorOf = (req: any) => ({ id: req.auth!.user.id, name: req.auth!.user.fullName });
const canManage = (req: any) => hasPermission(req.auth!.permissions, 'blog.manage');
const canPublish = (req: any) => hasPermission(req.auth!.permissions, 'blog.publish');

/* ------------------------------------------------------------------ public */

export const publicBlogRouter = Router();

publicBlogRouter.get('/categories', asyncRoute(async (_req, res) => {
  ok(res, await listCategories({ publicOnly: true }));
}));

publicBlogRouter.get('/posts', asyncRoute(async (req, res) => {
  const { page, pageSize } = pageParams(req);
  const result = await listPublicPosts({
    categorySlug: typeof req.query.category === 'string' ? req.query.category : undefined,
    tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
    q: typeof req.query.q === 'string' ? req.query.q : undefined,
    sort: req.query.sort === 'popular' ? 'popular' : 'new',
    page, pageSize,
  });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

publicBlogRouter.get('/popular', asyncRoute(async (req, res) => {
  ok(res, await popularPosts(Number.parseInt(String(req.query.limit ?? '5'), 10) || 5));
}));

publicBlogRouter.get('/posts/:slug', asyncRoute(async (req, res) => {
  ok(res, await getPublicPost(param(req, 'slug')));
}));

publicBlogRouter.post(
  '/posts/:slug/comments',
  rateLimit({ windowMs: 60_000, max: 6, message: 'تعداد نظرات در یک دقیقه زیاد است؛ کمی صبر کنید.' }),
  asyncRoute(async (req, res) => {
    const body = z.object({
      name: z.string().trim().max(80).optional(),
      email: z.string().trim().email().max(160).optional().or(z.literal('')),
      body: z.string().trim().min(3).max(4000),
      parentId: z.string().max(80).optional(),
    }).parse(req.body);
    const user = req.auth?.user ? { id: req.auth.user.id, fullName: req.auth.user.fullName } : null;
    created(res, await createComment(param(req, 'slug'), { ...body, email: body.email || undefined }, user));
  }),
);

publicBlogRouter.post(
  '/subscribe',
  rateLimit({ windowMs: 60_000, max: 10, message: 'درخواست زیاد است؛ کمی صبر کنید.' }),
  asyncRoute(async (req, res) => {
    const body = z.object({ email: z.string().trim().email().max(160) }).parse(req.body);
    created(res, await subscribe(body.email));
  }),
);

/**
 * Public gateway for uploaded blog media. Stored files are private by
 * default in this system; a file becomes reachable here only once a blog
 * post references it (cover or inline image), mirroring public WP media.
 */
publicBlogRouter.get('/media/:fileId', asyncRoute(async (req, res) => {
  const fileId = param(req, 'fileId');
  const file = await getFile(fileId);
  if (!file) throw notFound('فایل یافت نشد.');
  if (!file.is_public && !(await mediaReferencedByBlog(fileId))) throw forbidden('این فایل عمومی نیست.');
  if (!/^image\//.test(file.mime ?? '')) throw forbidden('فقط تصویر از این درگاه منتشر می‌شود.');
  const absolute = resolveStoragePath(file.storage_key);
  if (!fs.existsSync(absolute)) throw notFound('فایل روی سرور موجود نیست.');
  res.setHeader('content-type', file.mime || 'application/octet-stream');
  res.setHeader('cache-control', 'public, max-age=86400');
  res.setHeader('x-content-type-options', 'nosniff');
  if (file.sha256) res.setHeader('etag', `"${String(file.sha256).slice(0, 32)}-blog"`);
  fs.createReadStream(absolute).on('error', () => { if (!res.headersSent) res.status(500).end(); }).pipe(res);
}));

/* ------------------------------------------------------------------ studio */

export const blogRouter = Router();
blogRouter.use(requireAuth);

const postSchema = z.object({
  title: z.string().trim().min(3).max(300),
  subtitle: z.string().trim().max(400).nullable().optional(),
  slug: z.string().trim().max(160).optional(),
  excerpt: z.string().trim().max(600).nullable().optional(),
  content: z.string().max(400_000).default(''),
  categoryId: z.string().max(80).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  mainKeyword: z.string().trim().max(160).nullable().optional(),
  coverUrl: z.string().trim().max(1000).nullable().optional(),
  coverAlt: z.string().trim().max(200).nullable().optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  publishedAt: z.string().max(40).nullable().optional(),
  seoTitle: z.string().trim().max(300).nullable().optional(),
  seoDescription: z.string().trim().max(400).nullable().optional(),
  canonicalUrl: z.string().trim().max(1000).nullable().optional(),
  noindex: z.boolean().optional(),
  allowComments: z.boolean().optional(),
  featured: z.boolean().optional(),
  // content model (094): public structured sections
  sources: z.array(z.object({
    title: z.string().trim().min(1).max(300),
    url: z.string().trim().min(1).max(1000),
  })).max(30).optional(),
  reviewDate: z.string().trim().max(40).nullable().optional(),
  faq: z.array(z.object({
    q: z.string().trim().min(2).max(400),
    a: z.string().trim().min(2).max(4000),
  })).max(20).optional(),
  tips: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
  cta: z.object({
    serviceSlug: z.string().trim().min(1).max(160),
    title: z.string().trim().min(2).max(200),
    body: z.string().trim().max(600),
    buttonText: z.string().trim().min(1).max(80),
  }).nullable().optional(),
  // content model (094): PRIVATE — admin surface only, never rendered publicly
  writerNotes: z.string().max(20_000).nullable().optional(),
  linkSuggestions: z.array(z.object({
    proposedTitle: z.string().trim().min(1).max(300),
    mainKeyword: z.string().trim().max(160).nullable().optional(),
    anchorText: z.string().trim().min(1).max(200),
    location: z.string().trim().max(300).nullable().optional(),
    reason: z.string().trim().max(600).nullable().optional(),
    priority: z.enum(['high', 'medium', 'low']).optional(),
    status: z.enum(['suggested', 'planned', 'produced', 'linked']).optional(),
  })).max(100).optional(),
});

blogRouter.get('/stats', requirePermission('blog.view'), asyncRoute(async (req, res) => {
  ok(res, await blogStats(req.auth!.user.id, canManage(req)));
}));

blogRouter.get('/posts', requirePermission('blog.view'), asyncRoute(async (req, res) => {
  const { page, pageSize } = pageParams(req);
  const result = await listAdminPosts({
    viewerId: req.auth!.user.id, canManage: canManage(req),
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    q: typeof req.query.q === 'string' ? req.query.q : undefined,
    categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
    page, pageSize,
  });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

blogRouter.post('/posts', requirePermission('blog.create'), asyncRoute(async (req, res) => {
  const body = postSchema.parse(req.body);
  if (body.status === 'published' && !canPublish(req)) throw forbidden('برای انتشار مطلب مجوز «انتشار» لازم است.');
  created(res, await createPost(body as any, actorOf(req), canPublish(req)));
}));

const importSchema = z.object({
  preview: z.boolean(),
  posts: z.array(postSchema.omit({ status: true, publishedAt: true, canonicalUrl: true }).extend({
    slug: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1).max(400_000),
    coverUrl: z.string().regex(/^\/api\/public\/blog\/media\/[a-zA-Z0-9_-]+$/).optional(),
  }).strict()).min(1).max(20),
}).strict();

blogRouter.post('/draft-import', requirePermission('blog.create'),
  rateLimit({ windowMs: 60_000, max: 20 }), asyncRoute(async (req, res) => {
    const { posts, preview } = importSchema.parse(req.body);
    const result = await tx(async () => {
      const seen = new Set<string>();
      const prepared = [];
      for (const post of posts) {
        const slug = slugifyFa(post.slug);
        if (slug !== post.slug || seen.has(slug) || await one('SELECT id FROM blog_posts WHERE slug = ?', [slug])) {
          throw badRequest(`پیوند یکتا نامعتبر یا تکراری است: ${post.slug}`);
        }
        seen.add(slug);
        if (post.categoryId && !await one('SELECT id FROM blog_categories WHERE id = ?', [post.categoryId])) {
          throw badRequest(`دسته‌بندی مقاله معتبر نیست: ${post.title}`);
        }
        if (post.coverUrl) {
          const cover = await getFile(post.coverUrl.split('/').pop()!);
          if (!cover || cover.owner_id !== req.auth!.user.id || !/^image\/(jpeg|png|webp)$/.test(cover.mime ?? '')) {
            throw badRequest(`تصویر کاور معتبر نیست: ${post.title}`);
          }
        }
        const content = sanitizeBlogHtml(post.content);
        if (!content.trim()) throw badRequest(`متن مقاله خالی است: ${post.title}`);
        prepared.push({ ...post, slug, content });
      }
      if (preview) return prepared;
      const drafts = [];
      for (const post of prepared) {
        const draft = await createPost({ ...post, status: 'draft' }, actorOf(req), false);
        if (draft.slug !== post.slug) throw badRequest(`پیوند یکتا هم‌زمان ثبت شد: ${post.slug}`);
        drafts.push(draft);
      }
      return drafts;
    });
    ok(res, result);
  }));

blogRouter.get('/posts/:id', requirePermission('blog.view'), asyncRoute(async (req, res) => {
  ok(res, await getAdminPost(param(req, 'id'), req.auth!.user.id, canManage(req)));
}));

// Draft/archived preview: same payload shape as the public article endpoint
// so `/blog/<slug>?preview=1` renders the real page. Requires blog.view and
// passes the author scope; never increments the views counter.
blogRouter.get('/posts/:slug/preview', requirePermission('blog.view'), asyncRoute(async (req, res) => {
  ok(res, await getPreviewPost(param(req, 'slug'), req.auth!.user.id, canManage(req)));
}));

blogRouter.patch('/posts/:id', requirePermission('blog.edit'), asyncRoute(async (req, res) => {
  const body = postSchema.parse(req.body);
  ok(res, await updatePost(param(req, 'id'), body as any, actorOf(req), { canManage: canManage(req), canPublish: canPublish(req) }));
}));

blogRouter.delete('/posts/:id', requirePermission('blog.delete'), asyncRoute(async (req, res) => {
  ok(res, await deletePost(param(req, 'id'), actorOf(req), canManage(req)));
}));

blogRouter.post('/posts/:id/publish', requirePermission('blog.publish'), asyncRoute(async (req, res) => {
  const post = await getAdminPost(param(req, 'id'), req.auth!.user.id, canManage(req));
  ok(res, await updatePost(post.id, { ...post, status: 'published' } as any, actorOf(req), { canManage: canManage(req), canPublish: true }));
}));

blogRouter.post('/posts/:id/unpublish', requirePermission('blog.publish'), asyncRoute(async (req, res) => {
  const post = await getAdminPost(param(req, 'id'), req.auth!.user.id, canManage(req));
  ok(res, await updatePost(post.id, { ...post, status: 'draft' } as any, actorOf(req), { canManage: canManage(req), canPublish: true }));
}));

/* categories */

const categorySchema = z.object({
  title: z.string().trim().min(2).max(120),
  slug: z.string().trim().max(140).optional(),
  description: z.string().trim().max(600).optional(),
  icon: z.string().trim().max(60).optional(),
  color: z.string().trim().max(30).optional(),
  sortOrder: z.number().int().min(-1000).max(1000).optional(),
  isActive: z.boolean().optional(),
});

blogRouter.get('/categories', requirePermission('blog.view'), asyncRoute(async (_req, res) => {
  ok(res, await listCategories());
}));

blogRouter.post('/categories', requirePermission('blog.categories'), asyncRoute(async (req, res) => {
  created(res, await createCategory(categorySchema.parse(req.body), actorOf(req)));
}));

blogRouter.patch('/categories/:id', requirePermission('blog.categories'), asyncRoute(async (req, res) => {
  ok(res, await updateCategory(param(req, 'id'), categorySchema.parse(req.body), actorOf(req)));
}));

blogRouter.delete('/categories/:id', requirePermission('blog.categories'), asyncRoute(async (req, res) => {
  ok(res, await deleteCategory(param(req, 'id'), actorOf(req)));
}));

/* comments */

blogRouter.get('/comments', requirePermission('blog.comments'), asyncRoute(async (req, res) => {
  const { page, pageSize } = pageParams(req);
  const result = await listAdminComments({
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    postId: typeof req.query.postId === 'string' ? req.query.postId : undefined,
    page, pageSize,
  });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

blogRouter.post('/comments/:id/decision', requirePermission('blog.comments'), asyncRoute(async (req, res) => {
  const body = z.object({ status: z.enum(['approved', 'rejected', 'spam', 'pending']) }).parse(req.body);
  ok(res, await decideComment(param(req, 'id'), body.status, actorOf(req)));
}));

blogRouter.delete('/comments/:id', requirePermission('blog.comments'), asyncRoute(async (req, res) => {
  ok(res, await deleteComment(param(req, 'id'), actorOf(req)));
}));

/* subscribers */

blogRouter.get('/subscribers', requirePermission('blog.manage'), asyncRoute(async (req, res) => {
  const { page, pageSize } = pageParams(req);
  const result = await listSubscribers({ page, pageSize });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

blogRouter.patch('/subscribers/:id', requirePermission('blog.manage'), asyncRoute(async (req, res) => {
  const body = z.object({ isActive: z.boolean() }).parse(req.body);
  ok(res, await setSubscriberActive(param(req, 'id'), body.isActive));
}));

/* --------------------------------------------------------------------- seo */

const xmlEscape = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

export const blogSeoRouter = Router();

/** Canonical base from settings (SEO), falling back to the request origin. */
async function seoBase(req: any): Promise<string> {
  const { getString } = await import('../modules/settings/service.js');
  const configured = (await getString('seo.canonical_base').catch(() => '')).trim().replace(/\/+$/, '');
  if (configured) return configured;
  return `${req.protocol}://${req.get('host') ?? ''}`;
}

blogSeoRouter.get('/sitemap.xml', asyncRoute(async (req, res) => {
  const base = await seoBase(req);
  // ZERO-08B: entry/auth pages (/login, /register) are not indexable landing
  // pages and must never appear in the sitemap.
  const staticPaths = ['/', '/services', '/blog', '/assistant', '/download', '/legal', '/contact'];
  const posts = await sitemapPosts();
  // Published, non-custom services are public catalogue pages and belong in
  // the sitemap; private customer/staff/admin areas never do. The category
  // URL parameter takes the category slug (the same value the catalogue page
  // filters by), which lives on `service_categories`, not on the service row.
  const { q } = await import('../db/index.js');
  const services = await q<{ slug: string; updated_at: string; category_slug?: string | null; seo_json?: string | null }>(
    `SELECT s.slug, s.updated_at, c.slug AS category_slug, s.seo_json
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
      WHERE s.is_published = 1 AND s.is_custom = 0 AND s.archived_at IS NULL
      ORDER BY s.updated_at DESC LIMIT 1000`,
  ).catch(() => [] as { slug: string; updated_at: string; category_slug?: string | null; seo_json?: string | null }[]);
  const indexableServices = services.filter((s) => {
    try {
      const seo = s.seo_json ? JSON.parse(String(s.seo_json)) : {};
      if (seo?.robotsIndex === false || seo?.noindex === true) return false;
    } catch { /* ignore malformed seo_json */ }
    return true;
  });
  const serviceCategories = [...new Set(indexableServices.map((s) => String(s.category_slug || '').trim()).filter(Boolean))];
  const blogCategories = await q<{ slug: string; updated_at?: string | null }>(
    "SELECT slug, updated_at FROM blog_categories WHERE is_active = 1 ORDER BY sort_order ASC, title ASC LIMIT 200",
  ).catch(() => [] as { slug: string; updated_at?: string | null }[]);
  // <lastmod> must be the date the page's *content* last changed — Google
  // ignores sitemaps whose lastmod is obviously stale or fabricated, and a
  // missing lastmod costs the crawl-priority signal entirely. Aggregated pages
  // (/ is the homepage, /services lists everything) inherit the newest child,
  // a category page inherits the newest service it lists, and a blog category
  // uses its own updated_at. Everything stays derived from real rows.
  const day = (value: unknown) => {
    const raw = String(value ?? '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
  };
  const newest = (...values: unknown[]) => values.map(day).filter(Boolean).sort().pop() ?? '';
  const siteUpdated = newest(
    indexableServices.reduce((acc, s) => (day(s.updated_at) > day(acc) ? s.updated_at : acc), ''),
    posts.reduce((acc, p) => (day(p.updated_at) > day(acc) ? p.updated_at : acc), ''),
    blogCategories.reduce((acc, c) => (day(c.updated_at) > day(acc) ? String(c.updated_at) : acc), ''),
  );
  const categoryUpdated = (slug: string) => newest(
    ...indexableServices.filter((s) => String(s.category_slug || '') === slug).map((s) => s.updated_at),
  );
  const entry = (path: string, lastmod: string) =>
    `  <url><loc>${xmlEscape(`${base}${path}`)}</loc>${lastmod ? `<lastmod>${xmlEscape(lastmod)}</lastmod>` : ''}</url>`;
  const urls = [
    ...staticPaths.map((p) => entry(p, siteUpdated)),
    ...serviceCategories.map((c) => entry(`/category/${encodeURIComponent(c)}`, categoryUpdated(c))),
    ...indexableServices.map((s) => entry(`/services/${encodeURIComponent(s.slug)}`, day(s.updated_at))),
    ...blogCategories.map((c) => entry(`/blog/category/${encodeURIComponent(c.slug)}`, newest(c.updated_at, siteUpdated))),
    ...posts.map((p) => entry(`/blog/${encodeURIComponent(p.slug)}`, day(p.updated_at))),
  ];
  res.setHeader('content-type', 'application/xml; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=3600');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
}));

blogSeoRouter.get('/robots.txt', asyncRoute(async (req, res) => {
  const base = await seoBase(req);
  const { getString } = await import('../modules/settings/service.js');
  const extra = (await getString('seo.robots_extra').catch(() => '')).trim();
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=3600');
  // Private surfaces are always disallowed; the admin may only ADD lines.
  // Auth/entry/token routes are also blocked from indexing (security + no SEO value).
  res.send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /app/\nDisallow: /admin/\nDisallow: /staff/\nDisallow: /login-admin\nDisallow: /reset-password\nDisallow: /verify-email\nDisallow: /invite/\nDisallow: /panel\n${extra ? `\n${extra}\n` : ''}\nSitemap: ${base}/sitemap.xml\n`);
}));
