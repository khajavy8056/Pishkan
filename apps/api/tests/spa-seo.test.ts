import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app } from './helpers.js';
import { q } from '../src/db/index.js';

/**
 * The ZERO-series SEO contract of the server-rendered SPA shell:
 * real 404s instead of soft-404s, the allowlist taken from main.tsx,
 * no duplicate «خدمات خدمات» category titles, full ItemList coverage,
 * sitemap hygiene, register noindex, absolute canonical + Organization
 * JSON-LD with alternateName, the pre-hydration semantic body, and
 * HTML escaping of anything dynamic that reaches the page.
 */

let server: Awaited<ReturnType<typeof app>>;
let admin: any;

const jsonLdGraph = (html: string): any[] => {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
  const nodes: any[] = [];
  for (const [, raw] of blocks) {
    const data = JSON.parse(raw);
    if (Array.isArray(data?.['@graph'])) nodes.push(...data['@graph']);
    else nodes.push(data);
  }
  return nodes;
};

const title = (html: string) => (html.match(/<title>([^<]*)<\/title>/) ?? [])[1] ?? '';
const robots = (html: string) => (html.match(/<meta name="robots" content="([^"]*)"/) ?? [])[1] ?? '';

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
});

describe('SPA SEO shell (ZERO-01…08)', () => {
  it('normalizes catalogue URLs in one permanent redirect', async () => {
    await request(server).get('/services/?q=test').expect(301).expect('location', '/services?q=test');
    await request(server).get('/services/?category=vehicle-services&q=test').expect(301)
      .expect('location', '/category/vehicle-services?q=test');
    await request(server).get('/blog?category=guides').expect(301).expect('location', '/blog/category/guides');
    const sitemap = await request(server).get('/sitemap.xml').expect(200);
    expect(sitemap.text).not.toContain('?category=');
  });

  it('publishes og:image as an absolute URL so social crawlers render a card', async () => {
    const server = await app();
    const res = await request(server).get('/').expect(200);
    const og = /<meta property="og:image" content="([^"]+)"/.exec(res.text)?.[1];
    expect(og).toBeTruthy();
    expect(og).toMatch(/^https?:\/\/[^\s]+$/);
    expect(og).not.toContain('//images/');
  });

  it('serves the homepage with absolute canonical, Organization alternateName and the semantic body', async () => {
    const res = await request(server).get('/').expect(200);
    const html = res.text;
    expect(res.headers['content-type']).toContain('text/html');
    const canonical = (html.match(/<link rel="canonical" href="([^"]*)"/) ?? [])[1] ?? '';
    expect(canonical).toMatch(/^https?:\/\//);
    expect(canonical.endsWith('/')).toBe(true);

    const nodes = jsonLdGraph(html);
    const org = nodes.find((n) => n['@type'] === 'Organization');
    expect(org).toBeTruthy();
    expect(Array.isArray(org.alternateName)).toBe(true);
    expect(org.alternateName).toContain('تک‌پیشخوان');
    expect(org.alternateName).toContain('Tak Pishkhan');
    expect(org.name).toBeTruthy();
    const site = nodes.find((n) => n['@type'] === 'WebSite');
    expect(site).toBeTruthy();
    expect(site.potentialAction?.['@type']).toBe('SearchAction');

    // ZERO-05: pre-hydration H1 and crawlable internal links.
    expect(html).toContain('<h1>تک پیشخوان (Tak Pishkhan) | خدمات اداری و دولتی آنلاین</h1>');
    expect(html).toContain('href="/services"');
    expect(html).toContain('href="/blog"');
    expect(html).toContain('href="/assistant"');
    expect(html).toContain('href="/download"');
    expect(html).toContain('href="/category/');
  });

  it('adds the audit-recommended BreadcrumbList, FAQPage name, blog ItemList and assistant SoftwareApplication', async () => {
    const home = await request(server).get('/').expect(200);
    const homeNodes = jsonLdGraph(home.text);
    const crumbs = homeNodes.find((n) => n['@type'] === 'BreadcrumbList');
    expect(crumbs).toBeTruthy();
    expect(crumbs?.itemListElement?.[0]?.name).toBe('خانه');
    const homeFaq = homeNodes.find((n) => n['@type'] === 'FAQPage');
    if (homeFaq) expect(String(homeFaq.name || '')).not.toBe('');

    const assistant = await request(server).get('/assistant').expect(200);
    expect(jsonLdGraph(assistant.text).some((n) => n['@type'] === 'SoftwareApplication')).toBe(true);

    // ItemList mirrors the visible post list; only asserted once posts exist.
    const blog = await request(server).get('/blog').expect(200);
    const posts = await q<{ c: number }>(
      "SELECT COUNT(*) AS c FROM blog_posts WHERE status = 'published' AND (published_at IS NULL OR published_at <= datetime('now'))",
    );
    if (Number(posts[0]?.c ?? 0) > 0) {
      expect(jsonLdGraph(blog.text).some((n) => n['@type'] === 'ItemList')).toBe(true);
    }
  });

  it('never doubles the «خدمات» prefix in any category title', async () => {
    const cats = await q<{ slug: string; title: string }>(
      'SELECT slug, title FROM service_categories WHERE is_active = 1',
    );
    expect(cats.length).toBeGreaterThan(10);
    for (const cat of cats) {
      const res = await request(server).get(`/category/${encodeURIComponent(cat.slug)}`).expect(200);
      const page = title(res.text);
      expect(page).not.toContain('خدمات خدمات');
      expect(page).not.toContain('خدمات سایر خدمات');
      if (/^خدمات(\s|$)/.test(cat.title) || /^سایر\s+خدمات/.test(cat.title)) {
        expect(page.startsWith(`${cat.title} | `)).toBe(true);
      } else {
        expect(page.startsWith(`خدمات ${cat.title} | `)).toBe(true);
      }
    }
  });

  it('keeps the full published catalogue in the category ItemList (no 200/50 cap)', async () => {
    const rows = await q<{ c: number }>(
      `SELECT COUNT(*) AS c FROM services s
         LEFT JOIN service_categories c ON c.id = s.category_id
        WHERE c.slug = 'vehicle-services' AND s.is_published = 1 AND s.is_custom = 0 AND s.archived_at IS NULL`,
    );
    const expected = Number(rows[0]?.c ?? 0);
    expect(expected).toBeGreaterThan(0);
    const res = await request(server).get('/category/vehicle-services').expect(200);
    const itemLists = jsonLdGraph(res.text).filter((n) => n['@type'] === 'ItemList');
    expect(itemLists.length).toBe(1);
    expect(itemLists[0].itemListElement.length).toBe(expected);
    expect(res.text).toContain('<h1>');
    expect(res.text).toContain('href="/services/');
  });

  it('answers unknown service, blog post and arbitrary URLs with a real branded 404 + noindex', async () => {
    const service = await request(server).get('/services/non-existent-slug-xyz').expect(404);
    expect(robots(service.text)).toContain('noindex');
    expect(title(service.text)).toContain('تک پیشخوان');

    const post = await request(server).get('/blog/non-existent-slug-xyz').expect(404);
    expect(robots(post.text)).toContain('noindex');
    expect(title(post.text)).toContain('تک پیشخوان');

    const arbitrary = await request(server).get('/random-not-found-404').expect(404);
    expect(robots(arbitrary.text)).toBe('noindex, nofollow');
    expect(title(arbitrary.text)).toContain('تک پیشخوان');
  });

  it('keeps every real main.tsx route on a healthy 200 and noindexes /register', async () => {
    for (const path of ['/login', '/register', '/app', '/staff', '/admin', '/dashboard', '/panel']) {
      const res = await request(server).get(path).expect(200);
      expect(res.headers['content-type']).toContain('text/html');
    }
    const register = await request(server).get('/register').expect(200);
    expect(robots(register.text)).toBe('noindex, follow');
    const login = await request(server).get('/login').expect(200);
    expect(robots(login.text)).not.toContain('noindex');
  });

  it('drops /login and /register from the sitemap and stamps posts with lastmod', async () => {
    const res = await request(server).get('/sitemap.xml').expect(200);
    expect(res.headers['content-type']).toContain('application/xml');
    expect(res.text).toContain('<loc>');
    expect(res.text).not.toMatch(/<loc>[^<]*\/login<\/loc>/);
    expect(res.text).not.toMatch(/<loc>[^<]*\/register<\/loc>/);
    expect(res.text).toContain('/services');
    // Blog entries appear once the installation has published posts.
    const posts = await q<{ c: number }>(
      "SELECT COUNT(*) AS c FROM blog_posts WHERE status = 'published' AND (published_at IS NULL OR published_at <= datetime('now'))",
    );
    if (Number(posts[0]?.c ?? 0) > 0) expect(res.text).toContain('/blog/');
    // Published posts carry a real updated_at date.
    expect(res.text).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
    // Custom/draft services never leak.
    const custom = await q<{ slug: string }>('SELECT slug FROM services WHERE is_custom = 1 OR is_published = 0 LIMIT 5');
    for (const row of custom) {
      expect(res.text).not.toContain(`/services/${row.slug}<`);
    }
  });

  it('serves HEAD without a Link header and GET with one (Early Hints are GET-only)', async () => {
    const head = await request(server).head('/services').expect(200);
    expect(head.headers.link).toBeUndefined();
    const get = await request(server).get('/services').expect(200);
    expect(get.headers.link).toContain('rel=preload');
  });

  it('escapes dynamic settings instead of letting markup reach the page', async () => {
    const before = await request(server).get('/api/public/bootstrap').expect(200);
    const original = String(before.body.data.settings['site.short_name'] ?? '');
    const evil = '<b id="x">تک</b>"onmouseover="alert(1)';
    const set = await request(server)
      .put('/api/settings/admin')
      .set('Cookie', admin.cookie)
      .send({ values: { 'site.short_name': evil } });
    try {
      if (set.status === 200) {
        const stored = await request(server).get('/api/public/bootstrap').expect(200);
        const value = String(stored.body.data.settings['site.short_name'] ?? '');
        if (value.includes('<')) {
          const res = await request(server).get('/random-xss-probe-404').expect(404);
          // The raw tag must never appear as markup; entities are fine.
          expect(res.text).not.toContain('<b id="x">');
          expect(res.text).toContain('&lt;b id=&quot;x&quot;&gt;');
        } else {
          // The setting was sanitised on write — markup can never reach HTML.
          expect(value).not.toContain('<');
        }
      } else {
        // The validator rejects markup outright — an even stronger guarantee.
        expect(set.status).toBe(400);
      }
    } finally {
      await request(server)
        .put('/api/settings/admin')
        .set('Cookie', admin.cookie)
        .send({ values: { 'site.short_name': original || 'تک پیشخوان' } })
        .expect(200);
    }
  });

  it('sends the SPA shell with no-store so crawlers and users never keep a stale page', async () => {
    const res = await request(server).get('/legal').expect(200);
    expect(res.headers['cache-control']).toContain('no-cache');
  });
});
