import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { listTimedServices, selectTimedServiceCards, statusFor } from '../src/modules/catalog/timed-services.js';
import { getServiceBySlug } from '../src/modules/catalog/service.js';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const item = (name: string, status: 'scheduled' | 'active' | 'ended', end: string, priority = 1) => ({
  serviceId: name, status, endsAt: end, showBeforeStart: true, showAfterEnd: true, priority, order: 1,
});

describe('timed service lifecycle and public selection', () => {
  it('computes status from timestamps with inclusive start and exclusive end', () => {
    expect(statusFor({ starts_at: '2026-12-17T12:00:01.000Z', ends_at: '2026-12-18T12:00:00.000Z' }, now)).toBe('scheduled');
    expect(statusFor({ starts_at: '2026-12-17T11:59:59.000Z', ends_at: '2026-12-18T12:00:00.000Z' }, now)).toBe('active');
    expect(statusFor({ starts_at: '2026-12-17T11:00:00.000Z', ends_at: '2026-12-17T12:00:00.000Z' }, now)).toBe('ended');
    expect(statusFor({ starts_at: '2026-12-17T11:00:00.000Z', ends_at: '2026-12-18T12:00:00.000Z', archived_at: now.toString() }, now)).toBe('archived');
  });

  it('fills the five-card target with recent ended items, dropping the oldest ended first', () => {
    const values = [item('a', 'active', '2026-12-18T00:00:00Z'), item('b', 'active', '2026-12-18T00:00:00Z'),
      item('oldest', 'ended', '2026-12-01T00:00:00Z'), item('middle', 'ended', '2026-12-03T00:00:00Z'), item('newest', 'ended', '2026-12-05T00:00:00Z')];
    expect(selectTimedServiceCards(values).map((entry) => entry.serviceId)).toEqual(['a', 'b', 'newest', 'middle', 'oldest']);
    const afterNewPublication = selectTimedServiceCards([item('a', 'active', '2026-12-18T00:00:00Z'), item('b', 'active', '2026-12-18T00:00:00Z'), item('new', 'active', '2026-12-18T00:00:00Z'), ...values.slice(2)]);
    expect(afterNewPublication.map((entry) => entry.serviceId)).toEqual(['a', 'b', 'new', 'newest', 'middle']);
    expect(selectTimedServiceCards([item('a', 'active', '2026-12-18T00:00:00Z'), item('b', 'active', '2026-12-18T00:00:00Z'), item('c', 'active', '2026-12-18T00:00:00Z'), item('d', 'active', '2026-12-18T00:00:00Z'), item('e', 'active', '2026-12-18T00:00:00Z'), item('ended', 'ended', '2026-12-05T00:00:00Z')])).toHaveLength(5);
  });

  it('keeps all eligible active and scheduled services (up to the 15-card home limit)', () => {
    const values = Array.from({ length: 6 }, (_, index) => item(`active-${index}`, 'active', '2026-12-18T00:00:00Z'));
    values.push(item('scheduled', 'scheduled', '2026-12-19T00:00:00Z'));
    values.push(item('ended', 'ended', '2026-12-16T00:00:00Z'));
    expect(selectTimedServiceCards(values).map((entry) => entry.serviceId)).toEqual(['active-0', 'active-1', 'active-2', 'active-3', 'active-4', 'active-5', 'scheduled']);
    const scheduledFirst = [{ ...item('scheduled-low', 'scheduled', '2026-12-19T00:00:00Z', 1), priority: 1 }, { ...item('active-high', 'active', '2026-12-18T00:00:00Z', 999), priority: 999 }];
    expect(selectTimedServiceCards(scheduledFirst).map((entry) => entry.serviceId)).toEqual(['active-high', 'scheduled-low']);
    const many = Array.from({ length: 18 }, (_, index) => item(`service-${index}`, 'active', '2026-12-18T00:00:00Z'));
    expect(selectTimedServiceCards(many)).toHaveLength(15);
  });

  it('does not create placeholder cards when fewer than five entries exist', () => {
    expect(selectTimedServiceCards([item('one', 'active', '2026-12-18T00:00:00Z')])).toHaveLength(1);
  });
});

describe('timed service API integration', () => {
  it('remotely hides and restores deadline opportunities on both home-page surfaces', async () => {
    const server = await app();
    const admin = await adminSession();
    expect((await request(server).get('/api/app/config').expect(200)).body.data.timedServicesEnabled).toBe(true);

    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie)
      .send({ values: { 'landing.timed_services_enabled': false }, confirmCritical: true }).expect(200);

    expect((await request(server).get('/api/app/config').expect(200)).body.data.timedServicesEnabled).toBe(false);
    expect((await request(server).get('/api/public/timed-services').expect(200)).body.data).toEqual([]);
    expect((await request(server).get('/api/public/timed-services?audience=app').expect(200)).body.data).toEqual([]);

    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie)
      .send({ values: { 'landing.timed_services_enabled': true }, confirmCritical: true }).expect(200);
    expect((await request(server).get('/api/app/config').expect(200)).body.data.timedServicesEnabled).toBe(true);
  });

  it('allows quotes for visible future services and marks them as pre-registration', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const service = await getServiceBySlug('insurance-history');
    if (!service) throw new Error('expected seeded service fixture');
    const startsAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const endsAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    await request(server).put(`/api/catalog/admin/timed-services/${service.id}`).set('Cookie', admin.cookie).send({
      title: 'پیش‌ثبت‌نام آزمایشی', startsAt, endsAt, enabled: true, showWeb: true, showApp: true,
      showBeforeStart: true, isTestData: true,
    }).expect(200);
    const detail = await request(server).get(`/api/public/services/${service.slug}`).expect(200);
    expect(detail.body.data).toMatchObject({ preRegistration: true, preRegistrationUntil: startsAt });
    const quote = await request(server).post('/api/requests/quote').set('Cookie', customer.cookie)
      .send({ serviceId: service.id, priority: 'normal' }).expect(200);
    expect(quote.body.data).toMatchObject({ preRegistration: true, preRegistrationUntil: startsAt });
    await request(server).delete(`/api/catalog/admin/timed-services/${service.id}`).set('Cookie', admin.cookie).expect(200);
  });

  it('serves server-derived end status and blocks quotes after the deadline', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const service = await getServiceBySlug('insurance-history');
    if (!service) throw new Error('expected seeded service fixture');
    const teacherAppeal = await getServiceBySlug('teacher-qualification-appeal');
    expect(teacherAppeal?.title).toBe('اعتراض به ارزیابی شایستگی معلمی');
    expect(teacherAppeal?.form.some((field: any) => field.key === 'appeal_reason')).toBe(true);
    expect(teacherAppeal?.workflow.some((step: any) => step.title.includes('ثبت اعتراض'))).toBe(true);
    const startsAt = new Date(Date.now() - 2 * 60_000).toISOString();
    const endsAt = new Date(Date.now() - 60_000).toISOString();
    await request(server).put(`/api/catalog/admin/timed-services/${service.id}`).set('Cookie', admin.cookie).send({
      title: 'مهلت تست زمان‌دار', shortDescription: 'تست API', startsAt, endsAt, order: 1, priority: 2,
      showWeb: true, showApp: false, showAfterEnd: true, timerFormat: 'days_hours_minutes_seconds', appearance: { activeColor: '#1188aa' }, isTestData: true,
    }).expect(200);
    const feed = await request(server).get('/api/public/timed-services').expect(200);
    expect(feed.body.data.find((entry: any) => entry.serviceId === service.id)).toMatchObject({ status: 'ended', title: 'مهلت تست زمان‌دار', isTestData: true, verificationStatus: 'unverified' });
    const previousNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect((await listTimedServices()).some((entry: any) => entry.serviceId === service.id)).toBe(false);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
    const missingOfficialSource = await request(server).put(`/api/catalog/admin/timed-services/${service.id}`).set('Cookie', admin.cookie).send({ title: 'تأیید ناقص', startsAt, endsAt, verificationStatus: 'verified' });
    expect(missingOfficialSource.status).toBe(400);
    const appFeed = await request(server).get('/api/public/timed-services?audience=app').expect(200);
    expect(appFeed.body.data.some((entry: any) => entry.serviceId === service.id)).toBe(false);
    const quote = await request(server).post('/api/requests/quote').set('Cookie', customer.cookie).send({ serviceId: service.id, priority: 'normal' });
    expect(quote.status).toBe(409);
    expect(quote.body.error.message).toContain('مهلت');
    const submit = await request(server).post('/api/requests').set('Cookie', customer.cookie).send({ serviceId: service.id, formData: {} });
    expect(submit.status).toBe(409);
    expect(submit.body.error.message).toContain('مهلت');
    await request(server).put(`/api/catalog/admin/timed-services/${service.id}`).set('Cookie', admin.cookie).send({
      title: 'خدمت موقتاً متوقف', startsAt, endsAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(), enabled: false, isTestData: true,
    }).expect(200);
    const hiddenFeed = await request(server).get('/api/public/timed-services').expect(200);
    expect(hiddenFeed.body.data.some((entry: any) => entry.serviceId === service.id)).toBe(false);
    const disabledQuote = await request(server).post('/api/requests/quote').set('Cookie', customer.cookie).send({ serviceId: service.id, priority: 'normal' });
    expect(disabledQuote.status).toBe(409);
    expect(disabledQuote.body.error.message).toContain('غیرفعال');
    await request(server).delete(`/api/catalog/admin/timed-services/${service.id}`).set('Cookie', admin.cookie).expect(200);
  });
});
