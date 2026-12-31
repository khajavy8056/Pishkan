import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { one, q, run } from '../src/db/index.js';
import { newYearOffer, resetNewYearOfferCache } from '../src/modules/promo/new-year.js';
import { CAMPAIGN_DAYS, NEW_YEAR_BANNER_ID, ensureNewYearCampaign } from '../src/modules/promo/new-year-campaign.js';
import { updateSettings } from '../src/modules/settings/service.js';

/**
 * «۷ روز» and «بنر برداشته بشه، کد منقضی بشه» are promises about time, so they
 * are checked against the clock here: the campaign clamps its own window, the
 * banner inherits exactly that window (and therefore disappears on its own), and
 * the announcement goes out once — not once per boot.
 */

const CODE = 'TAK2027';
const DAY = 86_400_000;

let server: Awaited<ReturnType<typeof app>>;
let admin: any;

const banner = () => one<any>('SELECT * FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);
const codeRow = () => one<{ id: string; starts_at: string | null; expires_at: string | null; is_active: number }>(
  'SELECT id, starts_at, expires_at, is_active FROM discount_codes WHERE code = ?',
  [CODE],
);

async function setWindow(offsetStart: number, offsetEnd: number) {
  const row = await codeRow();
  const res = await request(server).patch(`/api/discount-codes/${row!.id}`).set('Cookie', admin.cookie).send({
    startsAt: new Date(Date.now() + offsetStart).toISOString(),
    expiresAt: new Date(Date.now() + offsetEnd).toISOString(),
    isActive: true,
  });
  expect(res.status).toBe(200);
  resetNewYearOfferCache();
}

describe('New Year campaign (seven days, one banner, one announcement)', () => {
  beforeAll(async () => {
    server = await app();
    admin = await adminSession();
    // A customer must exist for the fan-out assertion below.
    await customerSession();
    await run('DELETE FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);
  });

  beforeEach(async () => {
    await updateSettings(
      { 'promo.new_year_card_enabled': true, 'promo.new_year_code': CODE, 'app.banners_enabled': true },
      { id: 'system', name: 'test-bootstrap' },
      { confirmCritical: true },
    );
    resetNewYearOfferCache();
  });

  it('clamps the offer to seven days instead of the long window it was seeded with', async () => {
    await setWindow(-DAY, 30 * DAY);
    await run('DELETE FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);

    const report = await ensureNewYearCampaign({ announce: false });
    expect(report.reason).toBe('ok');
    expect(report.window?.shortened).toBe(true);

    const row = await codeRow();
    const remaining = Date.parse(row!.expires_at!) - Date.now();
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(CAMPAIGN_DAYS * DAY + 60_000);
  });

  it('schedules the app banner for exactly the code’s window, so both end together', async () => {
    await setWindow(-DAY, 30 * DAY);
    await run('DELETE FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);
    await ensureNewYearCampaign({ announce: false });

    const row = await codeRow();
    const created = await banner();
    expect(created).toBeTruthy();
    expect(created.status).toBe('published');
    expect(created.starts_at).toBe(row!.starts_at);
    expect(created.expires_at).toBe(row!.expires_at);
    expect(created.destination_url).toBe('/app/services');
    // A designed slide, not a sentence on a gradient: the artwork carries the
    // campaign and the card keeps two short lines — greeting and code — because
    // that is all that stays legible on a 186 dp card.
    expect(created.image_url).toBe('/images/banners/newyear-2027.webp');
    expect(created.accent_color).toBe('#0b3aa0');
    expect(created.title).toBe('سال نو مبارک');
    expect(created.subtitle).toContain(CODE);
    expect(created.subtitle.length).toBeLessThan(40);
  });

  it('opens the rail — above the office’s own slides, whoever was first before', async () => {
    await setWindow(-DAY, 30 * DAY);
    await run('DELETE FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);
    // Two ordinary slides, one of them at the current minimum.
    await run('DELETE FROM app_banners WHERE id LIKE ?', ['tst_order_%']);
    for (const [id, order] of [['tst_order_a', 0], ['tst_order_b', 5]] as const) {
      await run(
        `INSERT INTO app_banners (id, kind, title, sort_order, destination_kind, status, created_at, updated_at)
         VALUES (?, 'general', 'slide', ?, 'none', 'published', ?, ?)`,
        [id, order, new Date().toISOString(), new Date().toISOString()],
      );
    }

    await ensureNewYearCampaign({ announce: false });
    const first = await banner();
    expect(Number(first.sort_order)).toBeLessThan(0);

    // Read the rail the way the app does.
    const rail = await q<any>(
      `SELECT id FROM app_banners
        WHERE status = 'published'
          AND (starts_at IS NULL OR starts_at <= ?)
          AND (expires_at IS NULL OR expires_at > ?)
        ORDER BY sort_order ASC, created_at ASC`,
      [new Date().toISOString(), new Date().toISOString()],
    );
    expect(rail[0].id).toBe(NEW_YEAR_BANNER_ID);

    // A restart must not walk the campaign one rung lower every time.
    await ensureNewYearCampaign({ announce: false });
    expect((await banner()).sort_order).toBe(first.sort_order);

    await run('DELETE FROM app_banners WHERE id LIKE ?', ['tst_order_%']);
  });

  it('is idempotent: a second boot adds nothing and moves no date', async () => {
    await setWindow(-DAY, 30 * DAY);
    await run('DELETE FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);
    await ensureNewYearCampaign({ announce: false });
    const first = await codeRow();
    const firstBanner = await banner();

    const again = await ensureNewYearCampaign({ announce: false });
    const second = await codeRow();
    const count = await one<{ c: number }>('SELECT COUNT(*) AS c FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);

    expect(again.reason).toBe('ok');
    expect(again.window?.shortened).toBe(false);
    expect(again.banner).toBe('exists');
    expect(second!.expires_at).toBe(first!.expires_at);
    expect((await banner()).created_at).toBe(firstBanner.created_at);
    expect(Number(count!.c)).toBe(1);
  });

  it('announces once — and only while the code is actually usable', async () => {
    await setWindow(-DAY, 30 * DAY);
    await run('DELETE FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);
    const customer = await one<{ id: string }>("SELECT id FROM users WHERE kind = 'customer' ORDER BY id LIMIT 1");
    await run('DELETE FROM notifications WHERE user_id = ?', [customer!.id]);

    const first = await ensureNewYearCampaign();
    expect(first.announced).toBeGreaterThan(0);
    const stamp = (await banner()).notified_at;
    expect(stamp).toBeTruthy();
    const inbox = await q<{ title: string; link: string }>('SELECT title, link FROM notifications WHERE user_id = ?', [customer!.id]);
    expect(inbox.length).toBe(1);
    expect(inbox[0].title).toContain('سال نو');
    expect(inbox[0].link).toBe('/app/banners');

    // Second boot: no second notice.
    const again = await ensureNewYearCampaign();
    expect(again.announced ?? 0).toBe(0);
    expect((await q('SELECT id FROM notifications WHERE user_id = ?', [customer!.id])).length).toBe(1);
  });

  it('does nothing at all once the code is switched off', async () => {
    await setWindow(-DAY, 30 * DAY);
    const row = await codeRow();
    await request(server).patch(`/api/discount-codes/${row!.id}`).set('Cookie', admin.cookie).send({ isActive: false });
    resetNewYearOfferCache();
    await run('DELETE FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);

    const report = await ensureNewYearCampaign();
    expect(report.applied).toBe(false);
    expect(report.reason).toBe('inactive');
    expect(await banner()).toBeNull();
    expect(await newYearOffer({ fresh: true })).toMatchObject({ active: false, reason: 'inactive' });
  });
});
