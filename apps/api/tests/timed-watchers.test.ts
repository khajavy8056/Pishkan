import { describe, expect, it } from 'vitest';
import request from 'supertest';

import { getServiceBySlug } from '../src/modules/catalog/service.js';
import { one, q } from '../src/db/index.js';
import { adminSession, app, CUSTOMER, customerSession } from './helpers.js';

/**
 * «خبرم کن» — a customer can register interest in a closed deadline window
 * (one row per service+customer, repeat calls are no-ops), and when an admin
 * brings the window back — or opens a brand-new one — that exact customer is
 * told through the in-app notification tray.
 *
 * NODE_ENV=test keeps the production `verified AND is_test_data=0` feed
 * filter off, so the fixtures below are visible to the customer session.
 */
describe('timed service watchers', () => {
  it('requires a session, keeps one row per customer and pushes when the window returns', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const service = await getServiceBySlug('insurance-history');
    const other = await getServiceBySlug('payslip-inquiry');
    if (!service || !other) throw new Error('expected seeded service fixtures');

    // Anonymous visitors cannot register an interest.
    await request(server).post(`/api/public/timed-services/${service.id}/watch`).expect(401);

    // A closed window still reads as a service, but refuses registration.
    const closedStart = new Date(Date.now() - 2 * 60_000).toISOString();
    const closedEnd = new Date(Date.now() - 60_000).toISOString();
    await request(server)
      .put(`/api/catalog/admin/timed-services/${service.id}`)
      .set('Cookie', admin.cookie)
      .send({ title: 'پنجره بسته', startsAt: closedStart, endsAt: closedEnd, isTestData: true })
      .expect(200);
    const detail = await request(server).get(`/api/public/services/${service.slug}`).set('Cookie', customer.cookie).expect(200);
    expect(detail.body.data.timedStatus).toBe('ended');
    expect(detail.body.data.timedEndsAt).toBe(closedEnd);
    expect(detail.body.data.acceptingRequests).toBe(false);

    // The customer's registration survives repeats as a single row.
    await request(server).post(`/api/public/timed-services/${service.id}/watch`).set('Cookie', customer.cookie).expect(200);
    await request(server).post(`/api/public/timed-services/${service.id}/watch`).set('Cookie', customer.cookie).expect(200);
    const rows = await q<{ id: string }>('SELECT id FROM timed_service_watchers WHERE service_id=?', [service.id]);
    expect(rows).toHaveLength(1);

    // The detail page now reports the subscription to the app and the site.
    const watching = await request(server).get(`/api/public/services/${service.slug}`).set('Cookie', customer.cookie).expect(200);
    expect(watching.body.data.watching).toBe(true);

    // Re-opening the window pushes the callback to exactly this customer.
    const openStart = new Date(Date.now() - 60_000).toISOString();
    const openEnd = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    await request(server)
      .put(`/api/catalog/admin/timed-services/${service.id}`)
      .set('Cookie', admin.cookie)
      .send({ title: 'پنجره باز', startsAt: openStart, endsAt: openEnd, isTestData: true })
      .expect(200);

    const customerRow = await one<{ id: string }>('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [CUSTOMER.mobile]);
    if (!customerRow) throw new Error('expected the fixture customer');
    const notices = await q<{ title: string; body: string }>('SELECT title, body FROM notifications WHERE user_id=?', [customerRow.id]);
    const reactivated = notices.find((row) => row.title.startsWith('خبری که خواستید'));
    expect(reactivated?.body ?? '').toContain('دوباره فعال شد');

    const updated = await q<{ last_notified_ends_at: string }>(
      'SELECT last_notified_ends_at FROM timed_service_watchers WHERE service_id=? AND customer_id=?',
      [service.id, customerRow.id],
    );
    expect(updated[0]?.last_notified_ends_at).toBe(openEnd);

    // Saving the very same window again is a no-op for the inbox.
    await request(server)
      .put(`/api/catalog/admin/timed-services/${service.id}`)
      .set('Cookie', admin.cookie)
      .send({ title: 'پنجره باز', startsAt: openStart, endsAt: openEnd, isTestData: true })
      .expect(200);
    const repeated = await q<{ title: string }>(
      'SELECT title FROM notifications WHERE user_id=? AND title LIKE \'خبری که خواستید%\'',
      [customerRow.id],
    );
    expect(repeated).toHaveLength(1);

    // A brand-new window on a service nobody held a row for announces itself
    // to every customer — «فرصت محدود جدید».
    await request(server)
      .put(`/api/catalog/admin/timed-services/${other.id}`)
      .set('Cookie', admin.cookie)
      .send({ title: 'فرصت تازه', startsAt: openStart, endsAt: openEnd, isTestData: true })
      .expect(200);
    const created = await q<{ title: string }>('SELECT title FROM notifications WHERE title LIKE \'فرصت محدود جدید%\'');
    expect(created.length).toBeGreaterThan(0);
  });
});
