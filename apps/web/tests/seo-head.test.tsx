/**
 * Head/SEO contract for the SPA shell and the `useSeo` hook.
 *
 * The server now injects a per-route JSON-LD graph into the shell before the
 * bundle boots; mounting a second copy from the client would duplicate every
 * entity for crawlers. And index.html carries static social/robots tags so a
 * plain copy of the file is complete on its own — the server renderer strips
 * them when it personalises a page, which is asserted here against the file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { clampSeoTitle, useSeo } from '../src/lib/seo';

function Seo({ input }: { input: Parameters<typeof useSeo>[0] }) {
  useSeo(input);
  return null;
}

afterEach(() => {
  document.head.querySelectorAll('script[type="application/ld+json"], [data-seo-managed]').forEach((el) => el.remove());
});

describe('client-side title budget', () => {
  // Googlebot renders the SPA, so the title this hook writes is the one that can
  // reach the SERP — it must obey the same 70-character rule the server shell
  // applies, or a long catalogue title is truncated mid-phrase anyway.
  it('drops the brand suffix before cutting a long page title', () => {
    const long = 'بیمه رایگان زنان روستایی و عشایر (مادران سه فرزند و بیشتر)';
    expect(clampSeoTitle(`${long} | خدمات تک پیشخوان`)).toBe(long);
  });

  it('leaves a title that already fits untouched', () => {
    expect(clampSeoTitle('دانلود اپلیکیشن تک پیشخوان')).toBe('دانلود اپلیکیشن تک پیشخوان');
  });

  it('hard-truncates when even the page part is too long', () => {
    const huge = 'خ'.repeat(200);
    const out = clampSeoTitle(huge);
    expect(out.length).toBeLessThanOrEqual(70);
    expect(out.endsWith('…')).toBe(true);
  });

  it('sets the clamped value as document.title', () => {
    const long = 'بیمه رایگان زنان روستایی و عشایر (مادران سه فرزند و بیشتر)';
    render(<Seo input={{ title: `${long} | خدمات تک پیشخوان` }} />);
    expect(document.title).toBe(long);
  });
});

describe('index.html social tags', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

  it('ships a complete Open Graph / Twitter card for crawlers that hit the plain file', () => {
    expect(html).toContain('property="og:title"');
    expect(html).toContain('property="og:description"');
    expect(html).toContain('property="og:image" content="/images/og-cover.jpg"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('name="keywords"');
    expect(html).toContain('name="robots"');
    // The preview image the tags point at exists in the shipped public dir.
    expect(fs.existsSync(path.resolve(__dirname, '../public/images/og-cover.jpg'))).toBe(true);
  });

  it('links directly to crawlable square favicon assets, including the conventional ICO path', () => {
    expect(html).toContain('href="/favicon.ico"');
    expect(html).toContain('href="/icons/icon-64.png"');
    expect(html).toContain('href="/favicon.svg"');
    expect(html).toContain('href="/icons/icon-192.png"');
    for (const asset of ['favicon.ico', 'icons/icon-64.png', 'icons/icon-192.png', 'favicon.svg']) {
      expect(fs.existsSync(path.resolve(__dirname, `../public/${asset}`))).toBe(true);
    }
  });

  it('provides crawlable public entry links in the no-JavaScript shell', () => {
    expect(html).toContain('<noscript>');
    for (const path of ['/services', '/download', '/login', '/register', '/blog', '/assistant']) {
      expect(html).toContain(`href="${path}"`);
    }
  });

  it('has a default description long enough to matter and a branded title', () => {
    const desc = html.match(/<meta name="description" content="([^"]+)"/)?.[1] ?? '';
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1] ?? '';
    expect(desc.length).toBeGreaterThan(80);
    expect(title).toContain('تک پیشخوان');
  });
});

describe('useSeo jsonLd dedupe', () => {
  const graph = { '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage', name: 'خانه' }] };

  it('reuses an identical server-rendered block instead of appending a second one', () => {
    const serverEl = document.createElement('script');
    serverEl.type = 'application/ld+json';
    serverEl.textContent = JSON.stringify(graph);
    document.head.appendChild(serverEl);

    const { unmount } = render(<Seo input={{ title: 'خانه', jsonLd: graph }} />);
    const blocks = document.head.querySelectorAll('script[type="application/ld+json"]');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toBe(serverEl);
    unmount();
    // The server block survives unmount untouched.
    expect(document.head.querySelectorAll('script[type="application/ld+json"]')).toHaveLength(1);
  });

  it('swaps a server block for a different payload and restores it on unmount', () => {
    const serverEl = document.createElement('script');
    serverEl.type = 'application/ld+json';
    serverEl.textContent = JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'Organization' }] });
    document.head.appendChild(serverEl);

    const { unmount } = render(<Seo input={{ title: 'خدمت', jsonLd: graph }} />);
    const blocks = document.head.querySelectorAll('script[type="application/ld+json"]');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).not.toBe(serverEl);
    expect(blocks[0].textContent).toContain('WebPage');
    unmount();
    const restored = document.head.querySelectorAll('script[type="application/ld+json"]');
    expect(restored).toHaveLength(1);
    expect(restored[0]).toBe(serverEl);
  });

  it('honours an explicit twitter card type over the image default', () => {
    const { unmount } = render(<Seo input={{
      title: 'خدمت',
      image: 'https://office.example/img.jpg',
      twitterCard: 'summary',
    }} />);
    const card = document.head.querySelector('meta[name="twitter:card"]') as HTMLMetaElement | null;
    expect(card?.content).toBe('summary');
    unmount();
  });
});
