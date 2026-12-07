import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, createStaff, customerSession } from './helpers.js';
import { one, q, run } from '../src/db/index.js';
import { saveSmsTemplate } from '../src/modules/sms/templates.js';
import { updateSettings } from '../src/modules/settings/service.js';

const actor = { id: 'system', name: 'test' };

describe('urgent request SMS', () => {
  it('only sends the enabled template to verified managers and selected active staff after a new urgent request', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const chosen = await createStaff('operator', { username: 'urgent_selected', password: 'Worker#12345', fullName: 'کارمند انتخاب شده' });
    const other = await createStaff('operator', { username: 'urgent_other', password: 'Worker#12345', fullName: 'کارمند دیگر' });
    const chosenId = (await request(server).get('/api/auth/me').set('Cookie', chosen.cookie)).body.data.id;
    const otherId = (await request(server).get('/api/auth/me').set('Cookie', other.cookie)).body.data.id;
    const adminId = (await request(server).get('/api/auth/me').set('Cookie', admin.cookie)).body.data.id;
    await run("UPDATE users SET mobile='09129991234', mobile_verified=1 WHERE id=?", [adminId]);
    await request(server).put('/api/settings/sms/urgent-recipients').set('Cookie', customer.cookie).send({ selected: [chosenId] }).expect(403);
    await request(server).put('/api/settings/sms/urgent-recipients').set('Cookie', admin.cookie).send({ selected: [chosenId, 'nonexistent'] }).expect(400);
    await request(server).put('/api/settings/sms/urgent-recipients').set('Cookie', admin.cookie).send({ selected: [chosenId] }).expect(200);
    const selection = await request(server).get('/api/settings/sms/urgent-recipients').set('Cookie', admin.cookie).expect(200);
    expect(selection.body.data.selected).toEqual([chosenId]);
    await updateSettings({ 'services.auto_assign': false, 'sms.enabled': true, 'sms.notify_enabled': true, 'sms.provider': 'console' }, actor);
    await saveSmsTemplate({ eventCode: 'urgent_request', bodyId: '123', patternText: 'فوری {tracking_code} {service_title}', enabled: true }, actor);
    const service = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie)
      .send({ title: 'خدمت فوری آزمون', baseFee: 10000, urgentEnabled: true, urgentPercent: 10, urgentDays: 1, urgentCapacity: 10, form: [] }).expect(201);
    const payload = { serviceId: service.body.data.id, priority: 'high', paymentMethod: 'online', formData: {} };
    const created = await request(server).post('/api/requests').set('Cookie', customer.cookie).set('Idempotency-Key', 'urgent-test-key-1').send(payload).expect(201);
    const id = created.body.data.id;
    const rows = await q<any>("SELECT idempotency_key, status FROM sms_logs WHERE purpose='urgent_request' AND idempotency_key LIKE ?", [`urgent:${id}:%`]);
    expect(rows.map((row) => row.idempotency_key).sort()).toEqual([`urgent:${id}:${adminId}:sms`, `urgent:${id}:${chosenId}:sms`].sort());
    expect(rows.every((row) => row.status === 'sent')).toBe(true);
    expect(rows.some((row) => row.idempotency_key.includes(otherId))).toBe(false);
    await request(server).post('/api/requests').set('Cookie', customer.cookie).set('Idempotency-Key', 'urgent-test-key-1').send(payload).expect(201);
    expect((await one<{ c: number }>("SELECT COUNT(*) AS c FROM sms_logs WHERE purpose='urgent_request' AND idempotency_key LIKE ?", [`urgent:${id}:%`]))?.c).toBe(2);
    await saveSmsTemplate({ eventCode: 'urgent_request', bodyId: '123', patternText: 'فوری {tracking_code} {service_title}', enabled: false }, actor);
    const disabled = await request(server).post('/api/requests').set('Cookie', customer.cookie).send(payload).expect(201);
    expect(await one("SELECT id FROM sms_logs WHERE purpose='urgent_request' AND status='sent' AND idempotency_key LIKE ?", [`urgent:${disabled.body.data.id}:%`])).toBeNull();
  });
});
