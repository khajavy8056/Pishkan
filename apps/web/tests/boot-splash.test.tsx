import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The loading screen has two halves that can silently drift apart:
 *
 *  - the markup in index.html, which has to live *outside* #root or React
 *    wipes it on the first paint, and
 *  - the dismissal in lib/boot-splash.ts, which has to actually remove it.
 *
 * Either half failing alone gives the same symptom — a branded screen that
 * never leaves, or one that flashes away before the app is ready — so both are
 * pinned here.
 */
const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

describe('boot splash markup', () => {
  it('sits outside #root so the first React paint cannot replace it', () => {
    const splash = html.indexOf('id="boot-splash"');
    const root = html.indexOf('<div id="root">');
    expect(splash).toBeGreaterThan(-1);
    expect(root).toBeGreaterThan(-1);
    expect(splash).toBeLessThan(root);
    // The splash closes before #root opens: no nesting.
    const splashClose = html.indexOf('</div>', html.indexOf('boot-splash__content'));
    expect(splashClose).toBeLessThan(root);
  });

  it('stays a plain loading screen in the shipped markup, never a campaign claim', () => {
    // Greeting, percent and code are injected by the server only while the code
    // is redeemable (see apps/api new-year-promo tests); the static file must
    // not promise a discount that has expired.
    expect(html).not.toContain('boot-splash--newyear');
    expect(html).not.toContain('boot-splash__code');
    expect(html).toContain('در حال آماده‌سازی صفحه…');
  });

  it('draws the shipped logo file, not an inline stand-in', () => {
    // Two drawings of one mark is how the tab, the header and the preloader came
    // to disagree. The splash must point at the same file as favicon/manifest.
    expect(html).toContain('/images/logo.png');
    expect(html).not.toContain('<svg viewBox="0 0 24 24" width="40" height="40"');
  });

  it('keeps the no-script escape hatch for a reader without the bundle', () => {
    expect(html).toContain('<noscript>');
    expect(html).toContain('href="/services"');
    expect(html).toContain('href="/download"');
  });
});

describe('dismissBootSplash', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    document.body.innerHTML = '<div id="boot-splash"><div class="boot-splash__content"></div></div><div id="root"></div>';
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('fades the splash out and then removes it from the document', async () => {
    const { dismissBootSplash } = await import('../src/lib/boot-splash');
    const splash = document.getElementById('boot-splash')!;

    dismissBootSplash();
    // Still up: the minimum-visible floor has not elapsed.
    expect(splash.classList.contains('is-leaving')).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(splash.classList.contains('is-leaving')).toBe(true);
    // Fading, not gone — the transition needs its moment.
    expect(document.getElementById('boot-splash')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(500);
    expect(document.getElementById('boot-splash')).toBeNull();
  });

  it('is idempotent, so a second "app is ready" cannot restart the timer', async () => {
    const { dismissBootSplash } = await import('../src/lib/boot-splash');
    dismissBootSplash();
    dismissBootSplash();
    await vi.advanceTimersByTimeAsync(1500);
    expect(document.getElementById('boot-splash')).toBeNull();
  });

  it('stays up while a screen is still preparing, then leaves — one loading screen', async () => {
    const { holdBootSplash, markAppReady } = await import('../src/lib/boot-splash');
    const release = holdBootSplash('landing-preloader');

    // Settings arrived, but the landing is still warming the hero.
    markAppReady();
    await vi.advanceTimersByTimeAsync(1500);
    expect(document.getElementById('boot-splash')).not.toBeNull();

    // Done: the same splash fades out, and no second curtain ever appears.
    release();
    await vi.advanceTimersByTimeAsync(1500);
    expect(document.getElementById('boot-splash')).toBeNull();
  });

  it('does nothing when there is no splash to leave', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const { dismissBootSplash } = await import('../src/lib/boot-splash');
    expect(() => dismissBootSplash()).not.toThrow();
  });
});
