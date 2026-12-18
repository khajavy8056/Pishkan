import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from './helpers.js';
import { backfillServiceGuide, backfillServiceSeo, getServiceBySlug } from '../src/modules/catalog/service.js';
import { SEED_SERVICE_SEO } from '../src/modules/catalog/seo/index.js';
import { q, run, one } from '../src/db/index.js';

/**
 * Authored per-service SEO metadata (catalog/seo/) and the boot backfill that
 * gives it to installations seeded before it existed.
 *
 * The service detail page, its server-rendered HTML and the sitemap all read
 * this block, so an empty or stale block means catalogue pages fall back to
 * thin content. These tests pin the three halves: the seed ships it,
 * the backfill repairs untouched legacy rows only once, and the public API
 * returns it.
 */
describe('service SEO metadata', () => {
  it('seeds every catalogue service with an authored block the public API returns', async () => {
    const server = await app();
    const res = await request(server).get('/api/public/services?pageSize=100&page=1');
    expect(res.status).toBe(200);
    const first = res.body.data[0];
    expect(first.seo).toBeTruthy();
    expect(String(first.seo.metaTitle).length).toBeGreaterThan(10);
    expect(String(first.seo.metaDescription).length).toBeGreaterThan(40);
    expect(Array.isArray(first.seo.keywords)).toBe(true);
    expect(first.seo.keywords.length).toBeGreaterThan(0);

    // Every authored slug is present and shaped as the schema expects. The
    // five deadline services joined the catalogue with authored blocks too,
    // so 289 of the 290 services carry SEO (the one holdout is the legacy
    // timed fixture that never had one).
    const authored = Object.values(SEED_SERVICE_SEO);
    expect(authored.length).toBe(289);
    for (const seo of authored) {
      expect(String(seo.metaTitle ?? '').length).toBeGreaterThan(10);
      expect(String(seo.metaDescription ?? '').length).toBeGreaterThan(40);
      expect(Array.isArray(seo.keywords) && seo.keywords.length > 0).toBe(true);
      expect(Array.isArray(seo.faq) && seo.faq.length > 0).toBe(true);
    }
  });

  it('serves the authored meta through the service detail endpoint', async () => {
    const server = await app();
    const detail = await request(server).get('/api/public/services/insurance-history').expect(200);
    const seo = detail.body.data.seo;
    expect(seo.metaTitle).toBeTruthy();
    expect(seo.h1Title).toBeTruthy();
    expect(seo.robotsIndex).toBe(true);
    expect(seo.faq.length).toBeGreaterThan(0);
    expect(String(seo.aiSummary ?? '').length).toBeGreaterThan(20);
  });

  it('rebuilds search_text from the authored keywords so they are findable', async () => {
    const server = await app();
    const keywords = SEED_SERVICE_SEO['insurance-history']?.keywords ?? [];
    expect(keywords.length).toBeGreaterThan(0);
    const term = String(keywords[0]);
    const res = await request(server).get(`/api/public/search?q=${encodeURIComponent(term)}`).expect(200);
    expect(res.body.data.length).toBeGreaterThan(0);
  });

  it('backfills legacy empty rows once and leaves admin edits alone', async () => {
    await app();
    // Recreate the legacy state: empty SEO blocks and no marker.
    await run("UPDATE services SET seo_json = '{}' WHERE slug = ?", ['insurance-history']);
    await run("UPDATE services SET seo_json = ? WHERE slug = ?", [
      JSON.stringify({ metaTitle: 'عنوان دلخواه مدیر' }),
      'fuel-card-registration',
    ]);
    await run("DELETE FROM settings WHERE key = 'internal.service_seo_v1'");

    const changed = await backfillServiceSeo();
    expect(changed).toBeGreaterThan(0);

    const repaired = await getServiceBySlug('insurance-history');
    expect(repaired?.seo.metaTitle).toBeTruthy();
    expect(repaired?.seo.faq.length).toBeGreaterThan(0);

    const edited = await getServiceBySlug('fuel-card-registration');
    expect(edited?.seo.metaTitle).toBe('عنوان دلخواه مدیر');
    expect(edited?.seo.keywords).toEqual([]);

    // Marker makes it a one-time repair, not work on every boot.
    expect(await backfillServiceSeo()).toBe(0);
    const marker = await one<{ value: string }>("SELECT value FROM settings WHERE key = 'internal.service_seo_v1'");
    expect(marker?.value).toBe('true');
  });

  it('backfills the derived service guide only where the column is still empty', async () => {
    await app();
    // A legacy row: empty guide. An edited row: the manager's own words.
    await run("UPDATE services SET guide_json = '{}' WHERE slug = ?", ['insurance-history']);
    await run('UPDATE services SET guide_json = ? WHERE slug = ?', [
      JSON.stringify({ intro: 'راهنمای دلخواه مدیر' }),
      'fuel-card-registration',
    ]);
    await run("DELETE FROM settings WHERE key = 'internal.service_guide_v1'");

    expect(await backfillServiceGuide()).toBeGreaterThan(0);

    const repaired = await getServiceBySlug('insurance-history');
    expect(repaired?.guide.intro).toContain('بیمه');
    expect(repaired?.guide.prepare.length).toBeGreaterThan(0);
    expect(repaired?.guide.steps.length).toBeGreaterThan(0);

    const edited = await getServiceBySlug('fuel-card-registration');
    expect(edited?.guide.intro).toBe('راهنمای دلخواه مدیر');
    expect(edited?.guide.steps).toEqual([]);

    // One-shot: the marker stops it from running again on the next boot.
    expect(await backfillServiceGuide()).toBe(0);
    const marker = await one<{ value: string }>("SELECT value FROM settings WHERE key = 'internal.service_guide_v1'");
    expect(marker?.value).toBe('true');
  });

  it('excludes noindex services from the sitemap', async () => {
    const server = await app();
    await run('UPDATE services SET seo_json = ? WHERE slug = ?', [
      JSON.stringify({ robotsIndex: false }),
      'insurance-history',
    ]);
    const sitemap = await request(server).get('/sitemap.xml').expect(200);
    expect(sitemap.text).not.toContain('/services/insurance-history');
    const rows = await q<{ slug: string }>('SELECT slug FROM services WHERE slug = ?', ['passport-renewal']);
    if (rows.length) expect(sitemap.text).toContain('/services/passport-renewal');
  });
});
