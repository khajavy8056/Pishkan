import { useEffect } from 'react';

/**
 * Per-page SEO head manager for the SPA: sets the document title, meta
 * description, canonical link, Open Graph / Twitter cards, robots directive
 * and an optional JSON-LD block, and restores the previous values when the
 * page unmounts. Pair it with the server-generated /sitemap.xml so crawlers
 * can discover every published article.
 */
/**
 * Google truncates a SERP title at roughly 600px (~65–70 Persian characters),
 * so a longer one loses its tail anyway — and a title cut mid-phrase reads as
 * spam. The server renderer applies exactly this rule (`fitTitle` / `clampTitle`
 * in `apps/api/src/http/app.ts`); the SPA must apply it too, because a
 * JavaScript-rendering crawler sees the title this hook writes, not the one the
 * shell shipped. Keep the two in sync.
 */
export const SEO_TITLE_MAX = 70;

export function clampSeoTitle(title: string): string {
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= SEO_TITLE_MAX) return clean;
  // A "… | برند" suffix is the least valuable part: drop it before cutting words.
  const segments = clean.split(' | ');
  if (segments.length > 1) {
    const brandless = segments.slice(0, -1).join(' | ');
    if (brandless.length <= SEO_TITLE_MAX) return brandless;
  }
  return `${clean.slice(0, SEO_TITLE_MAX - 1).trimEnd()}…`;
}

export interface SeoInput {
  title: string;
  description?: string;
  keywords?: string;
  canonical?: string;
  image?: string;
  type?: 'website' | 'article';
  noindex?: boolean;
  robots?: string;
  ogTitle?: string;
  ogDescription?: string;
  siteName?: string;
  twitterCard?: 'summary' | 'summary_large_image';
  jsonLd?: Record<string, unknown> | null;
}

function upsertMeta(selector: string, attrs: Record<string, string>, content: string | undefined, created: Element[]) {
  let el = document.head.querySelector(selector) as HTMLMetaElement | null;
  if (!content) {
    if (el && el.dataset.seoManaged) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('meta');
    Object.entries(attrs).forEach(([k, v]) => el!.setAttribute(k, v));
    el.dataset.seoManaged = '1';
    document.head.appendChild(el);
    created.push(el);
  }
  el.setAttribute('content', content);
}

export function useSeo(input: SeoInput | null) {
  const serialized = input ? JSON.stringify(input) : '';
  useEffect(() => {
    if (!serialized) return undefined;
    const seo: SeoInput = JSON.parse(serialized);
    document.documentElement.dataset.seoTitle = '1';
    const previousTitle = document.title;
    document.title = clampSeoTitle(seo.title);

    const created: Element[] = [];
    const restore: (() => void)[] = [];

    const managedMeta = (selector: string, attrs: Record<string, string>, content?: string) => {
      const existing = document.head.querySelector(selector) as HTMLMetaElement | null;
      const previous = existing?.getAttribute('content') ?? null;
      upsertMeta(selector, attrs, content, created);
      restore.push(() => {
        const current = document.head.querySelector(selector) as HTMLMetaElement | null;
        if (!current) return;
        if (previous === null && current.dataset.seoManaged) current.remove();
        else if (previous !== null) current.setAttribute('content', previous);
      });
    };

    const absolute = (url?: string) => {
      if (!url) return undefined;
      try { return new URL(url, window.location.origin).toString(); } catch { return undefined; }
    };
    const canonical = absolute(seo.canonical) ?? window.location.href.split('#')[0];
    const image = absolute(seo.image);

    const ogTitle = seo.ogTitle || seo.title;
    const ogDescription = seo.ogDescription || seo.description;
    const robots = seo.robots || (seo.noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1');
    managedMeta('meta[name="description"]', { name: 'description' }, seo.description);
    managedMeta('meta[name="keywords"]', { name: 'keywords' }, seo.keywords);
    managedMeta('meta[name="robots"]', { name: 'robots' }, robots);
    managedMeta('meta[property="og:title"]', { property: 'og:title' }, ogTitle);
    managedMeta('meta[property="og:description"]', { property: 'og:description' }, ogDescription);
    managedMeta('meta[property="og:type"]', { property: 'og:type' }, seo.type ?? 'website');
    managedMeta('meta[property="og:locale"]', { property: 'og:locale' }, 'fa_IR');
    managedMeta('meta[property="og:site_name"]', { property: 'og:site_name' }, seo.siteName);
    managedMeta('meta[property="og:url"]', { property: 'og:url' }, canonical);
    managedMeta('meta[property="og:image"]', { property: 'og:image' }, image);
    managedMeta('meta[name="twitter:card"]', { name: 'twitter:card' }, seo.twitterCard || (image ? 'summary_large_image' : 'summary'));
    managedMeta('meta[name="twitter:title"]', { name: 'twitter:title' }, ogTitle);
    managedMeta('meta[name="twitter:description"]', { name: 'twitter:description' }, ogDescription);
    managedMeta('meta[name="twitter:image"]', { name: 'twitter:image' }, image);

    let canonicalEl = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    const previousCanonical = canonicalEl?.getAttribute('href') ?? null;
    if (!canonicalEl) {
      canonicalEl = document.createElement('link');
      canonicalEl.setAttribute('rel', 'canonical');
      canonicalEl.dataset.seoManaged = '1';
      document.head.appendChild(canonicalEl);
      created.push(canonicalEl);
    }
    canonicalEl.setAttribute('href', canonical);

    // Server-rendered pages ship their own JSON-LD graph in the shell, built
    // from the same live settings the SPA reads. Mounting a second copy would
    // duplicate every entity for crawlers, so identical payloads reuse the
    // server block as-is and a different one is swapped out while this page
    // is mounted, then restored on unmount.
    const previousJsonLd: { node: Node; nextSibling: Node | null }[] = [];
    let jsonLdEl: HTMLScriptElement | null = null;
    if (seo.jsonLd) {
      const payload = JSON.stringify(seo.jsonLd);
      const existing = Array.from(document.head.querySelectorAll('script[type="application/ld+json"]')) as HTMLScriptElement[];
      const identical = existing.some((el) => (el.textContent ?? '').trim() === payload);
      if (!identical) {
        for (const el of existing) {
          if (el.dataset.seoManaged) continue;
          previousJsonLd.push({ node: el, nextSibling: el.nextSibling });
          el.remove();
        }
        jsonLdEl = document.createElement('script');
        jsonLdEl.type = 'application/ld+json';
        jsonLdEl.dataset.seoManaged = '1';
        jsonLdEl.textContent = payload;
        document.head.appendChild(jsonLdEl);
      }
    }

    return () => {
      document.title = previousTitle;
      restore.forEach((fn) => fn());
      if (canonicalEl) {
        if (previousCanonical === null && canonicalEl.dataset.seoManaged) canonicalEl.remove();
        else if (previousCanonical !== null) canonicalEl.setAttribute('href', previousCanonical);
      }
      jsonLdEl?.remove();
      for (const { node, nextSibling } of previousJsonLd) {
        if (nextSibling && nextSibling.parentNode === document.head) document.head.insertBefore(node, nextSibling);
        else document.head.appendChild(node);
      }
    };
  }, [serialized]);
}
