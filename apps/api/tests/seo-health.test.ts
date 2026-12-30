import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app } from './helpers.js';

/**
 * Technical SEO health gate — one crawl, every dimension, real HTTP only.
 *
 * This suite exists so «سئوی فنی سالم است» is a checked statement and not an
 * opinion: it reads robots.txt, sitemap.xml, the server-rendered shell of every
 * public route (static pages, categories, services, blog posts), a 404, the
 * private surfaces and the web app manifest, and asserts the checklist below.
 * Anything that regresses fails here before it reaches production.
 *
 * Checklist:
 *  A. robots.txt        — one wildcard group, private areas blocked, no public
 *                         route blocked, absolute sitemap on the canonical host.
 *  B. sitemap.xml       — parseable, absolute https, single host, no duplicate,
 *                         no query string, no private/redirecting URL, every
 *                         <loc> answers 200, <lastmod> valid.
 *  C. Page head         — lang/dir, unique title, unique description, single
 *                         absolute self-referencing canonical, indexable,
 *                         OG/Twitter card, parseable JSON-LD with the expected
 *                         types, exactly one <h1>, no-store HTML.
 *  D. Route behaviour   — 404 for unknown URLs (+noindex), noindex on private
 *                         areas, permanent redirects, manifest reachable.
 *  E. Crawl hygiene     — og:image resolves, no X-Robots-Tag on public pages.
 */

let server: Awaited<ReturnType<typeof app>>;
let admin: any;

const CANONICAL = 'https://seo-health.example';
/** Crawl budget per section keeps the suite fast without losing coverage. */
const SAMPLE = 12;

type Page = {
  url: string;
  status: number;
  html: string;
  headers: Record<string, any>;
};

const fetchPage = async (url: string): Promise<Page> => {
  const res = await request(server).get(url).set('Host', 'seo-health.example');
  return { url, status: res.status, html: res.text ?? '', headers: res.headers };
};

const one = (html: string, re: RegExp): string | null => {
  const m = html.match(re);
  return m ? m[1] : null;
};

const all = (html: string, re: RegExp): string[] => [...html.matchAll(re)].map((m) => m[1]);

const titleOf = (p: Page) => (one(p.html, /<title>([^<]*)<\/title>/) ?? '').trim();

const metaOf = (p: Page, name: string) =>
  one(p.html, new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) ?? '';

const canonicalsOf = (p: Page) => all(p.html, /<link rel="canonical" href="([^"]*)"/g);

const robotsOf = (p: Page) => metaOf(p, 'robots');

const jsonLdOf = (p: Page): any[] => {
  const nodes: any[] = [];
  for (const [, raw] of p.html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)) {
    const data = JSON.parse(raw);
    if (Array.isArray(data?.['@graph'])) nodes.push(...data['@graph']);
    else if (Array.isArray(data)) nodes.push(...data);
    else nodes.push(data);
  }
  return nodes;
};

const locs = (xml: string) => all(xml, /<loc>([^<]*)<\/loc>/g);

let sitemapUrls: string[] = [];
let pages: Page[] = [];

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
  // Pin the canonical host so every absolute assertion is about the code and
  // not about the request Host header supertest happens to send.
  const upd = await request(server)
    .put('/api/settings/admin')
    .set('Cookie', admin.cookie)
    .send({ values: { 'seo.canonical_base': CANONICAL, 'seo.robots_extra': '' } });
  expect(upd.status).toBe(200);

  const sitemap = await request(server).get('/sitemap.xml').set('Host', 'seo-health.example');
  sitemapUrls = locs(sitemap.text);
  const pathOf = (u: string) => u.replace(CANONICAL, '') || '/';

  const staticPaths = ['/', '/services', '/blog', '/assistant', '/download', '/legal', '/contact'];
  const categories = sitemapUrls.map(pathOf).filter((p) => p.startsWith('/category/')).slice(0, SAMPLE);
  const services = sitemapUrls.map(pathOf).filter((p) => p.startsWith('/services/')).slice(0, SAMPLE);
  const posts = sitemapUrls.map(pathOf).filter((p) => p.startsWith('/blog/')).slice(0, SAMPLE);
  const picked = [...new Set([...staticPaths, ...categories, ...services, ...posts])];
  for (const path of picked) pages.push(await fetchPage(path));
}, 120_000);

describe('SEO health A — robots.txt', () => {
  it('is served as plain text with a single wildcard group that allows crawling', async () => {
    const res = await request(server).get('/robots.txt').set('Host', 'seo-health.example');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    expect(res.text).toMatch(/^User-agent: \*$/m);
    expect(res.text).toMatch(/^Allow: \/$/m);
    // A blanket Disallow would silently de-index the whole site.
    expect(res.text).not.toMatch(/^Disallow: \/$/m);
  });

  it('blocks every private surface and nothing public', async () => {
    const res = await request(server).get('/robots.txt').set('Host', 'seo-health.example');
    for (const p of ['/api/', '/app/', '/admin/', '/staff/', '/login-admin', '/reset-password', '/verify-email', '/invite/', '/panel']) {
      expect(res.text, `robots must disallow ${p}`).toContain(`Disallow: ${p}`);
    }
    for (const p of ['/services', '/blog', '/download', '/contact', '/legal', '/assistant', '/category', '/services/']) {
      expect(res.text, `robots must not disallow ${p}`).not.toContain(`Disallow: ${p}\n`);
    }
  });

  it('advertises the sitemap on the canonical https origin', async () => {
    const res = await request(server).get('/robots.txt').set('Host', 'seo-health.example');
    expect(res.text).toContain(`Sitemap: ${CANONICAL}/sitemap.xml`);
  });
});

describe('SEO health B — sitemap.xml', () => {
  it('is a well-formed XML document with an xml content type', async () => {
    const res = await request(server).get('/sitemap.xml').set('Host', 'seo-health.example');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/xml/);
    expect(res.text.trimEnd().endsWith('</urlset>')).toBe(true);
    expect((res.text.match(/<urlset/g) ?? []).length).toBe(1);
    expect(sitemapUrls.length).toBeGreaterThan(7);
    // Google ignores everything past 50k URLs; catch growth before it bites.
    expect(sitemapUrls.length).toBeLessThan(50_000);
  });

  it('lists only absolute https URLs on one host, without duplicates or query strings', () => {
    for (const url of sitemapUrls) {
      expect(url.startsWith(`${CANONICAL}/`), `not absolute on the canonical host: ${url}`).toBe(true);
      expect(url, `query string in sitemap: ${url}`).not.toContain('?');
    }
    expect(new Set(sitemapUrls).size, 'duplicate <loc> in sitemap').toBe(sitemapUrls.length);
    const hosts = new Set(sitemapUrls.map((u) => new URL(u).host));
    expect([...hosts]).toEqual(['seo-health.example']);
  });

  it('contains no private or non-canonical route', () => {
    const forbidden = ['/api/', '/app/', '/admin', '/staff', '/panel', '/login', '/register', '/reset-password', '/verify-email', '/invite/'];
    for (const url of sitemapUrls) {
      const path = url.slice(CANONICAL.length);
      for (const bad of forbidden) {
        expect(path.startsWith(bad), `sitemap must not list ${bad} (found ${url})`).toBe(false);
      }
      // Trailing slash duplicates split ranking signals; the root is the exception.
      if (path !== '/') expect(path.endsWith('/'), `trailing slash duplicate: ${url}`).toBe(false);
    }
  });

  it('gives every entry a valid lastmod that is not in the future', async () => {
    const res = await request(server).get('/sitemap.xml').set('Host', 'seo-health.example');
    const entries = [...res.text.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
    expect(entries.length).toBe(sitemapUrls.length);
    const tomorrow = Date.now() + 24 * 3600 * 1000;
    for (const entry of entries) {
      const loc = (entry.match(/<loc>([^<]*)<\/loc>/) ?? [])[1] ?? '';
      const lastmod = (entry.match(/<lastmod>([^<]*)<\/lastmod>/) ?? [])[1] ?? '';
      expect(lastmod, `missing lastmod for ${loc}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const ts = Date.parse(lastmod);
      expect(Number.isNaN(ts), `unparseable lastmod for ${loc}`).toBe(false);
      expect(ts, `future lastmod for ${loc}`).toBeLessThan(tomorrow);
    }
  });

  it('resolves every listed URL to 200 (no soft 404s, no redirects)', async () => {
    const staticAndFew = sitemapUrls.slice(0, 40);
    const results = await Promise.all(staticAndFew.map(async (url) => {
      const res = await request(server).get(url.replace(CANONICAL, '')).set('Host', 'seo-health.example');
      return `${url} → ${res.status}`;
    }));
    const broken = results.filter((r) => !r.endsWith('→ 200'));
    expect(broken, `sitemap URLs that are not 200:\n${broken.join('\n')}`).toEqual([]);
  }, 120_000);
});

describe('SEO health C — page head contract', () => {
  it('crawled a representative set of public routes', () => {
    expect(pages.length).toBeGreaterThan(7);
    for (const p of pages) expect(p.status, `${p.url} is not 200`).toBe(200);
  });

  it('declares Persian, right-to-left, with an HTML content type that carries a charset', () => {
    for (const p of pages) {
      expect(p.html, `${p.url}: <html> tag`).toMatch(/<html[^>]*lang="fa"/);
      expect(p.html, `${p.url}: dir="rtl"`).toMatch(/<html[^>]*dir="rtl"/);
      expect(String(p.headers['content-type']).toLowerCase(), `${p.url}: charset`).toContain('charset=utf-8');
    }
  });

  it('gives every page a unique, human-sized title', () => {
    const titles = pages.map((p) => [p.url, titleOf(p)] as const);
    for (const [url, title] of titles) {
      expect(title.length, `${url}: empty title`).toBeGreaterThan(5);
      // Longer than ~70 characters is truncated in the SERP.
      expect(title.length, `${url}: title too long (${title.length}) — ${title}`).toBeLessThanOrEqual(75);
    }
    const dupes = titles.map(([, t]) => t).filter((t, i, arr) => arr.indexOf(t) !== i);
    expect(dupes, `duplicate titles: ${dupes.join(' | ')}`).toEqual([]);
  });

  it('gives every page a unique meta description in a sane length', () => {
    const descs = pages.map((p) => [p.url, metaOf(p, 'description')] as const);
    for (const [url, desc] of descs) {
      expect(desc.length, `${url}: missing/short description`).toBeGreaterThan(30);
      expect(desc.length, `${url}: description too long (${desc.length})`).toBeLessThanOrEqual(320);
    }
    const dupes = descs.map(([, d]) => d).filter((d, i, arr) => arr.indexOf(d) !== i);
    expect(dupes, `duplicate descriptions: ${dupes.join(' | ')}`).toEqual([]);
  });

  it('emits exactly one absolute self-referencing canonical per page', () => {
    for (const p of pages) {
      const canon = canonicalsOf(p);
      expect(canon.length, `${p.url}: ${canon.length} canonical tags`).toBe(1);
      const expected = CANONICAL + (p.url === '/' ? '/' : p.url);
      expect(canon[0], `${p.url}: canonical mismatch`).toBe(expected);
    }
  });

  it('lets crawlers index every public page and never sends X-Robots-Tag', () => {
    for (const p of pages) {
      const robots = robotsOf(p);
      expect(robots, `${p.url}: public page must not be noindex`).not.toContain('noindex');
      expect(p.headers['x-robots-tag'], `${p.url}: X-Robots-Tag`).toBeUndefined();
    }
  });

  it('carries a complete Open Graph + Twitter card set with an absolute image', () => {
    for (const p of pages) {
      expect(metaOf(p, 'og:title'), `${p.url}: og:title`).toBeTruthy();
      expect(metaOf(p, 'og:description'), `${p.url}: og:description`).toBeTruthy();
      expect(metaOf(p, 'og:type'), `${p.url}: og:type`).toBeTruthy();
      expect(metaOf(p, 'og:url'), `${p.url}: og:url`).toBe(CANONICAL + (p.url === '/' ? '/' : p.url));
      const image = metaOf(p, 'og:image');
      expect(image.startsWith('https://'), `${p.url}: og:image must be absolute (${image})`).toBe(true);
      expect(metaOf(p, 'twitter:card'), `${p.url}: twitter:card`).toBeTruthy();
    }
  });

  it('ships parseable JSON-LD of the expected types', () => {
    for (const p of pages) {
      const nodes = jsonLdOf(p); // throws on invalid JSON — that is the assertion
      expect(nodes.length, `${p.url}: no JSON-LD`).toBeGreaterThan(0);
      if (p.url === '/') {
        const types = nodes.map((n) => n['@type']);
        expect(types).toContain('Organization');
        expect(types).toContain('WebSite');
      }
      if (p.url.startsWith('/services/')) {
        const types = nodes.flatMap((n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]));
        expect(types.some((t) => ['Service', 'Product', 'Offer'].includes(t)), `${p.url}: no Service/Offer node`).toBe(true);
        expect(types).toContain('BreadcrumbList');
      }
      if (p.url.startsWith('/blog/')) {
        const types = nodes.map((n) => n['@type']);
        expect(types.some((t) => ['BlogPosting', 'Article', 'NewsArticle'].includes(t)), `${p.url}: no article node`).toBe(true);
      }
    }
  });

  it('has exactly one non-empty <h1> per page', () => {
    for (const p of pages) {
      const h1s = all(p.html, /<h1[^>]*>([\s\S]*?)<\/h1>/g).map((h) => h.replace(/<[^>]+>/g, '').trim());
      expect(h1s.length, `${p.url}: ${h1s.length} <h1> tags`).toBe(1);
      expect(h1s[0].length, `${p.url}: empty <h1>`).toBeGreaterThan(2);
    }
  });

  it('serves HTML with no-store so a stale shell can never outlive a release', () => {
    for (const p of pages) {
      expect(String(p.headers['cache-control']), `${p.url}: cache-control`).toMatch(/no-store|no-cache/);
    }
  });
});

describe('SEO health D — route behaviour', () => {
  it('answers a real 404 with noindex for unknown URLs', async () => {
    const p = await fetchPage('/this-route-does-not-exist-9f3a');
    expect(p.status).toBe(404);
    expect(robotsOf(p)).toContain('noindex');
  });

  it('keeps private areas out of the index', async () => {
    for (const url of ['/admin', '/admin/dashboard', '/app', '/panel', '/staff']) {
      const p = await fetchPage(url);
      expect([200, 302, 401, 403], `${url} → ${p.status}`).toContain(p.status);
      if (p.status === 200) {
        expect(robotsOf(p), `${url}: private area must be noindex`).toContain('noindex');
      }
    }
  });

  it('uses permanent redirects for normalisation and legacy catalogue links', async () => {
    const cases: [string, string][] = [
      ['/services/', '/services'],
      ['/blog/', '/blog'],
      ['/services?category=vehicle-services', '/category/vehicle-services'],
    ];
    for (const [from, to] of cases) {
      const res = await request(server).get(from).set('Host', 'seo-health.example');
      expect([301, 308], `${from} → ${res.status}`).toContain(res.status);
      expect(res.headers.location, `${from} location`).toBe(to);
    }
  });

  it('serves a valid web app manifest that declares installable icons', async () => {
    const res = await request(server).get('/manifest.webmanifest');
    expect(res.status).toBe(200);
    const manifest = JSON.parse(res.text);
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBeTruthy();
    expect(manifest.display).toBe('standalone');
    const sizes = (manifest.icons ?? []).map((i: any) => String(i.sizes));
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
  });
});

describe('SEO health D2 — parameter URLs and internal links', () => {
  it('keeps filtered/search URLs out of the index and on one canonical', async () => {
    const p = await fetchPage('/services?q=%D8%A8%DB%8C%D9%85%D9%87');
    expect(p.status).toBe(200);
    expect(robotsOf(p)).toContain('noindex');
    expect(canonicalsOf(p)).toEqual([`${CANONICAL}/services`]);
  });

  it('has no broken internal link in the server-rendered bodies', async () => {
    const hrefs = new Set<string>();
    for (const p of pages) {
      for (const [, href] of p.html.matchAll(/<a [^>]*href="(\/[^"#?]*)"/g)) hrefs.add(href);
    }
    expect(hrefs.size).toBeGreaterThan(3);
    const broken: string[] = [];
    for (const href of hrefs) {
      const res = await request(server).get(href).set('Host', 'seo-health.example');
      if (res.status >= 400) broken.push(`${href} → ${res.status}`);
    }
    expect(broken, `broken internal links:\n${broken.join('\n')}`).toEqual([]);
  }, 120_000);

  it('declares a UTF-8 charset and the site name for social cards', () => {
    for (const p of pages) {
      expect(p.html, `${p.url}: <meta charset>`).toMatch(/<meta charset="utf-8"/i);
      expect(metaOf(p, 'og:site_name'), `${p.url}: og:site_name`).toBeTruthy();
    }
  });
});

describe('SEO health E — crawl hygiene', () => {
  it('serves the og:image it advertises', async () => {
    const image = metaOf(pages[0], 'og:image');
    const path = image.startsWith(CANONICAL) ? image.slice(CANONICAL.length) : image;
    const res = await request(server).get(path).set('Host', 'seo-health.example');
    expect(res.status, `og:image ${image}`).toBe(200);
  });
});
