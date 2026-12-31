import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { newYearOffer, resetNewYearOfferCache } from '../src/modules/promo/new-year.js';
import { updateSettings } from '../src/modules/settings/service.js';

/**
 * The New Year corner card promises a 20% discount. This suite is the reason
 * that promise is checkable: it proves the shipped migration puts a *real* row
 * in `discount_codes`, and that the public endpoint only says `active` while
 * that row would be accepted by the checkout — the exact same conditions, in
 * the same order, as `previewDiscount`.
 *
 * Nothing here depends on the wall clock: the campaign window is edited to
 * "open right now" before each assertion, so the suite keeps passing after the
 * real campaign has ended (when the card is supposed to disappear anyway).
 */

let server: Awaited<ReturnType<typeof app>>;
let admin: any;
let customer: any;
let service: { id: string };

const CODE = 'TAK2027';
const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

async function codeRow() {
  return one<{ id: string; code: string; type: string; value: number; is_active: number; starts_at: string | null; expires_at: string | null }>(
    'SELECT id, code, type, value, is_active, starts_at, expires_at FROM discount_codes WHERE code = ?',
    [CODE],
  );
}

/** Open the campaign window around "now", so the assertions are clock-proof. */
async function openWindow(extra: Record<string, unknown> = {}) {
  const row = await codeRow();
  expect(row).toBeTruthy();
  const res = await request(server).patch(`/api/discount-codes/${row!.id}`).set('Cookie', admin.cookie).send({
    startsAt: iso(-DAY), expiresAt: iso(10 * DAY), isActive: true, usageLimit: 200, ...extra,
  });
  expect(res.status).toBe(200);
  await run('UPDATE discount_codes SET used_count = 0 WHERE code = ?', [CODE]);
  resetNewYearOfferCache();
}

const offer = async () => {
  resetNewYearOfferCache();
  return newYearOffer({ fresh: true });
};

const publicOffer = () => request(server).get('/api/public/new-year');

describe('New Year greeting card offer', () => {
  beforeAll(async () => {
    server = await app();
    admin = await adminSession();
    customer = await customerSession();
    service = (await one<{ id: string }>(
      'SELECT id FROM services WHERE is_published = 1 AND base_fee > 0 ORDER BY sort_order LIMIT 1',
    )) ?? (await one<{ id: string }>('SELECT id FROM services ORDER BY sort_order LIMIT 1'))!;
    expect(service?.id).toBeTruthy();
  });

  beforeEach(async () => {
    await updateSettings(
      { 'promo.new_year_card_enabled': true, 'promo.new_year_code': CODE },
      { id: 'system', name: 'test-bootstrap' },
      { confirmCritical: true },
    );
    resetNewYearOfferCache();
  });

  afterAll(async () => {
    // Leave the shared fixture database pointing at the shipped campaign, so a
    // later file sees the migration's intent rather than this suite's probes.
    await updateSettings(
      { 'promo.new_year_card_enabled': true, 'promo.new_year_code': CODE },
      { id: 'system', name: 'test-bootstrap' },
      { confirmCritical: true },
    );
    resetNewYearOfferCache();
  });

  it('ships a real 20% code in the migration instead of a hard-coded percentage', async () => {
    const row = await codeRow();
    expect(row).toBeTruthy();
    expect(row!.type).toBe('percent');
    expect(Number(row!.value)).toBe(20);

    const setting = await one<{ value: string }>("SELECT value FROM settings WHERE key = 'promo.new_year_code'");
    expect(setting?.value).toBe(CODE);
    const enabled = await one<{ value: string }>("SELECT value FROM settings WHERE key = 'promo.new_year_card_enabled'");
    expect(enabled?.value).toBe('true');
  });

  it('advertises the code only while the checkout would accept it', async () => {
    await openWindow();

    const body = (await publicOffer()).body.data;
    expect(body).toMatchObject({ enabled: true, active: true, code: CODE, percent: 20, reason: 'active' });

    // …and the advertised code really is redeemable: the customer preview the
    // checkout uses answers 200 with a 20% reduction.
    const preview = await request(server)
      .post('/api/discount-codes/preview')
      .set('Cookie', customer.cookie)
      .send({ code: body.code, serviceId: service.id });
    expect(preview.status).toBe(200);
    expect(preview.body.data.amount).toBeGreaterThan(0);
    expect(preview.body.data.value).toBe(20);
  });

  it('stops advertising an expired code (no out-of-season greeting)', async () => {
    await openWindow({ startsAt: iso(-10 * DAY), expiresAt: iso(-DAY) });

    const body = (await publicOffer()).body.data;
    expect(body).toMatchObject({ enabled: true, active: false, reason: 'expired' });

    const preview = await request(server)
      .post('/api/discount-codes/preview')
      .set('Cookie', customer.cookie)
      .send({ code: CODE, serviceId: service.id });
    expect(preview.status).toBe(400);
  });

  it('keeps a scheduled code readable for the preview, but not active', async () => {
    await openWindow({ startsAt: iso(DAY), expiresAt: iso(10 * DAY) });

    const body = (await publicOffer()).body.data;
    expect(body).toMatchObject({ enabled: true, active: false, code: CODE, percent: 20, reason: 'scheduled' });
  });

  it('stops advertising once every redemption is gone', async () => {
    await openWindow({ usageLimit: 2 });
    await run('UPDATE discount_codes SET used_count = 2 WHERE code = ?', [CODE]);

    const body = (await publicOffer()).body.data;
    expect(body).toMatchObject({ active: false, reason: 'exhausted' });
  });

  it('follows the office switch and the row state without a second place to edit', async () => {
    await openWindow();
    expect((await offer()).active).toBe(true);

    const row = await codeRow();
    await request(server).patch(`/api/discount-codes/${row!.id}`).set('Cookie', admin.cookie).send({ isActive: false });
    expect(await offer()).toMatchObject({ enabled: true, active: false, reason: 'inactive' });

    await updateSettings(
      { 'promo.new_year_card_enabled': false },
      { id: 'system', name: 'test-bootstrap' },
      { confirmCritical: true },
    );
    expect(await offer()).toMatchObject({ enabled: false, active: false, code: null, reason: 'disabled' });
  });

  it('reports an unknown or non-percentage code instead of inventing wording', async () => {
    await updateSettings(
      { 'promo.new_year_code': 'NY-CODE-NOT-CREATED' },
      { id: 'system', name: 'test-bootstrap' },
      { confirmCritical: true },
    );
    expect(await offer()).toMatchObject({ enabled: true, active: false, percent: null, reason: 'unknown-code' });

    // A fixed-amount code is a valid campaign but a different sentence: the card
    // says "percent", so it must not advertise it.
    const created = await request(server).post('/api/discount-codes').set('Cookie', admin.cookie).send({
      code: 'NYFIXED', title: 'تخفیف مبلغی سال نو', type: 'fixed', value: 50_000,
      startsAt: iso(-DAY), expiresAt: iso(5 * DAY), isActive: true,
    });
    expect(created.status).toBe(201);

    await updateSettings(
      { 'promo.new_year_code': 'NYFIXED' },
      { id: 'system', name: 'test-bootstrap' },
      { confirmCritical: true },
    );
    expect(await offer()).toMatchObject({ enabled: true, active: false, percent: null, reason: 'not-percent' });
  });

  it('serves the offer from cache and refreshes on demand', async () => {
    await openWindow();
    const first = await newYearOffer({ fresh: true });
    expect(first.active).toBe(true);

    const row = await codeRow();
    await run('UPDATE discount_codes SET is_active = 0 WHERE code = ?', [CODE]);
    // Within the TTL the public endpoint keeps its answer: a campaign does not
    // need to be fresher than the panel that edits it.
    expect((await newYearOffer()).active).toBe(true);
    expect((await newYearOffer({ fresh: true })).reason).toBe('inactive');

    await run('UPDATE discount_codes SET is_active = 1 WHERE id = ?', [row!.id]);
    resetNewYearOfferCache();
  });
});

/**
 * The first paint a phone actually sees.
 *
 * The server puts a crawlable snapshot in #root before the bundle boots, and the
 * splash now covers it instead of standing aside for it — which is the whole
 * point: the visitor waits behind the branded loading screen, the crawler still
 * gets its text. While the campaign is live that splash also greets and shows the
 * code; the day the code stops working it goes back to the plain one.
 */
describe('New Year loading screen', () => {
  beforeEach(async () => {
    await updateSettings(
      { 'promo.new_year_card_enabled': true, 'promo.new_year_code': CODE },
      { id: 'system', name: 'test-bootstrap' },
      { confirmCritical: true },
    );
    resetNewYearOfferCache();
  });

  const home = async () => {
    const res = await request(server).get('/').set('Host', 'shell.example');
    expect(res.status).toBe(200);
    return res.text;
  };

  it('keeps the crawlable snapshot under the splash instead of replacing it', async () => {
    await openWindow();
    const html = await home();
    expect(html).toContain('class="seo-fallback"');
    expect(html).toContain('id="boot-splash"');
    // Both are in the document: the snapshot for the crawler, the splash on top.
    expect(html.indexOf('class="seo-fallback"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="boot-splash"')).toBeGreaterThan(-1);
  });

  it('greets on the splash with the code, but only while it is redeemable', async () => {
    await openWindow();
    let html = await home();
    expect(html).toContain('boot-splash--newyear');
    expect(html).toContain('boot-splash__code');
    expect(html).toContain(CODE);
    expect(html).toContain('سال نو مبارک');

    await openWindow({ startsAt: iso(-10 * DAY), expiresAt: iso(-DAY) });
    html = await home();
    expect(html).not.toContain('boot-splash--newyear');
    expect(html).not.toContain('boot-splash__code');
    // The plain splash (and the crawlable snapshot) are still there.
    expect(html).toContain('id="boot-splash"');
    expect(html).toContain('class="seo-fallback"');
  });
});
