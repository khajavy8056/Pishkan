import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, adminSession, customerSession, newCustomer } from './helpers.js';
import { one, q, run } from '../src/db/index.js';
import { SEED_SERVICES } from '../src/modules/catalog/seed-data.js';
import { expireStaleRequestVerificationCodes, normalizeVerificationCode } from '../src/modules/requests/verification-code.js';

async function createManagedVerificationCase(server: any, admin: any, customer: any, suffix: string) {
  const service = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
    title: `آزمون کد پرونده ${suffix}`,
    slug: `verification-code-${suffix}`,
    summary: 'آزمون گردش امن کد تأیید حین انجام خدمت',
    baseFee: 40000,
    paymentMethods: ['online'],
    requiresVerificationCode: true,
    form: [],
    documents: [],
    workflow: [{ title: 'ورود به سامانه مقصد' }, { title: 'ثبت نهایی' }],
  }).expect(201);
  expect(service.body.data.requiresVerificationCode).toBe(true);

  const created = await request(server).post('/api/requests').set('Cookie', customer.cookie).send({
    serviceId: service.body.data.id,
    formData: {},
    paymentMethod: 'online',
    documentIds: [],
  }).expect(201);
  const requestId = created.body.data.id as string;
  await run("UPDATE requests SET assigned_to=NULL,status='new',force_assign_at=NULL WHERE id=?", [requestId]);
  await request(server).post(`/api/requests/${requestId}/claim`).set('Cookie', admin.cookie).send({}).expect(200);
  return { requestId, service: service.body.data };
}

describe('request verification-code workflow', () => {
  it('normalizes localized digits and rejects code-shaped values with non-digits', () => {
    expect(normalizeVerificationCode('۱۲۳۴۵۶')).toBe('123456');
    expect(normalizeVerificationCode('١٢٣٤')).toBe('1234');
    expect(() => normalizeVerificationCode('12AB56')).toThrow();
    expect(() => normalizeVerificationCode('123')).toThrow();
  });

  it('is opt-in, keeps the code encrypted and separate, scopes access, and clears it after use', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const { requestId } = await createManagedVerificationCase(server, admin, customer, 'secure');

    const initialCustomerDetail = await request(server).get(`/api/requests/${requestId}`).set('Cookie', customer.cookie).expect(200);
    expect(initialCustomerDetail.body.data.serviceRequiresVerificationCode).toBe(true);
    expect(initialCustomerDetail.body.data.verificationCode).toBeNull();
    expect(initialCustomerDetail.body.data.snapshot.service.requiresVerificationCode).toBe(true);

    const requested = await request(server).post(`/api/requests/${requestId}/verification-code/request`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    expect(requested.body.data).toMatchObject({ status: 'requested', stageIndex: 0, stageTitle: 'ورود به سامانه مقصد' });
    expect(requested.body.data).not.toHaveProperty('code');
    expect(requested.body.data).not.toHaveProperty('encryptedCode');
    expect(requested.body.data.expiresAt).toBeTruthy();

    const customerRequest = await request(server).get(`/api/requests/${requestId}`).set('Cookie', customer.cookie).expect(200);
    expect(customerRequest.body.data.verificationCode).toMatchObject({ id: requested.body.data.id, status: 'requested' });
    expect(JSON.stringify(customerRequest.body.data.verificationCode)).not.toContain('987654');
    const pendingChallenges = await request(server).get('/api/requests/verification-code/pending')
      .set('Cookie', customer.cookie).expect(200);
    expect(pendingChallenges.body.data).toContainEqual(expect.objectContaining({
      id: requested.body.data.id,
      requestId,
      stageTitle: 'ورود به سامانه مقصد',
    }));
    const otherCustomer = await newCustomer('مشتری خارج از پرونده');
    await request(server).post(`/api/requests/${requestId}/verification-code/${requested.body.data.id}/submit`)
      .set('Cookie', otherCustomer.session.cookie).send({ code: '987654', consent: true }).expect(404);
    await request(server).post(`/api/requests/${requestId}/verification-code/${requested.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '987654' }).expect(400);

    const submitted = await request(server).post(`/api/requests/${requestId}/verification-code/${requested.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '۹۸۷۶۵۴', consent: true }).expect(200);
    expect(submitted.body.data).toMatchObject({ id: requested.body.data.id, status: 'submitted' });
    expect(JSON.stringify(submitted.body.data)).not.toContain('987654');
    expect(JSON.stringify(submitted.body.data)).not.toContain('encrypted');
    const notice = await one<any>(
      `SELECT title,body FROM notifications WHERE event_type='request_verification_code' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(notice).toBeTruthy();
    expect(JSON.stringify(notice)).not.toContain('987654');

    const stored = await one<any>('SELECT status,encrypted_code,consented_at FROM request_verification_codes WHERE id=?', [requested.body.data.id]);
    expect(stored.status).toBe('submitted');
    expect(stored.encrypted_code).toBeTruthy();
    expect(stored.consented_at).toBeTruthy();
    expect(stored.encrypted_code).not.toContain('987654');

    const otherStaff = await import('./helpers.js').then(({ createStaff }) => createStaff('service_expert', {
      username: `verification_outsider_${Date.now()}`, password: 'Verification#12345', fullName: 'کارشناس بیرون از پرونده',
    }));
    await request(server).post(`/api/requests/${requestId}/verification-code/${requested.body.data.id}/reveal`)
      .set('Cookie', otherStaff.cookie).send({}).expect(403);

    const revealed = await request(server).post(`/api/requests/${requestId}/verification-code/${requested.body.data.id}/reveal`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    expect(revealed.headers['cache-control']).toContain('no-store');
    expect(revealed.body.data).toMatchObject({ code: '987654', state: { status: 'submitted' } });

    await request(server).post(`/api/requests/${requestId}/verification-code/${requested.body.data.id}/complete`)
      .set('Cookie', admin.cookie).send({ outcome: 'used' }).expect(200);
    const used = await one<any>('SELECT status,encrypted_code FROM request_verification_codes WHERE id=?', [requested.body.data.id]);
    expect(used).toMatchObject({ status: 'used', encrypted_code: null });

    const audits = await one<any>(
      `SELECT COUNT(*) AS c FROM audit_logs WHERE entity_id=? AND action LIKE 'request.verification_code.%'
       AND (COALESCE(before_data,'') LIKE '%987654%' OR COALESCE(after_data,'') LIKE '%987654%')`,
      [requestId],
    );
    expect(Number(audits?.c ?? 0)).toBe(0);
    const event = await one<any>(
      `SELECT COUNT(*) AS c FROM request_events WHERE request_id=? AND message LIKE '%987654%'`, [requestId],
    );
    expect(Number(event?.c ?? 0)).toBe(0);
  });

  it('invalidates submitted codes on workflow movement and scrubs expired ciphertext', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const { requestId } = await createManagedVerificationCase(server, admin, customer, 'lifecycle');

    const first = await request(server).post(`/api/requests/${requestId}/verification-code/request`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    await request(server).post(`/api/requests/${requestId}/verification-code/${first.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '123456', consent: true }).expect(200);
    await request(server).post(`/api/requests/${requestId}/steps/advance`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    const invalidatedByMovement = await one<any>(
      'SELECT status,encrypted_code,completion_reason FROM request_verification_codes WHERE id=?', [first.body.data.id],
    );
    expect(invalidatedByMovement).toMatchObject({ status: 'cancelled', encrypted_code: null, completion_reason: 'stage_changed' });

    const second = await request(server).post(`/api/requests/${requestId}/verification-code/request`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    await request(server).post(`/api/requests/${requestId}/verification-code/${second.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '654321', consent: true }).expect(200);
    await run('UPDATE request_verification_codes SET expires_at=? WHERE id=?', [new Date(Date.now() - 1000).toISOString(), second.body.data.id]);
    expect(await expireStaleRequestVerificationCodes()).toBeGreaterThanOrEqual(1);

    const expiredDetail = await request(server).get(`/api/requests/${requestId}`).set('Cookie', customer.cookie).expect(200);
    expect(expiredDetail.body.data.verificationCode.status).toBe('expired');
    const expired = await one<any>('SELECT status,encrypted_code,completion_reason FROM request_verification_codes WHERE id=?', [second.body.data.id]);
    expect(expired).toMatchObject({ status: 'expired', encrypted_code: null, completion_reason: 'timeout' });

    const third = await request(server).post(`/api/requests/${requestId}/verification-code/request`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    await request(server).post(`/api/requests/${requestId}/verification-code/${third.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '778899', consent: true }).expect(200);
    await run("UPDATE requests SET status='under_review' WHERE id=?", [requestId]);
    expect(await expireStaleRequestVerificationCodes()).toBeGreaterThanOrEqual(1);
    const stale = await one<any>(
      'SELECT status,encrypted_code,completion_reason FROM request_verification_codes WHERE id=?', [third.body.data.id],
    );
    expect(stale).toMatchObject({ status: 'cancelled', encrypted_code: null, completion_reason: 'status_changed' });
  });

  it('invalidates a submitted code when the responsible staff member changes', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const { requestId } = await createManagedVerificationCase(server, admin, customer, 'assignment');
    const challenge = await request(server).post(`/api/requests/${requestId}/verification-code/request`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    await request(server).post(`/api/requests/${requestId}/verification-code/${challenge.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '112233', consent: true }).expect(200);

    const replacement = await import('./helpers.js').then(({ createStaff }) => createStaff('service_expert', {
      username: `verification_reassigned_${Date.now()}`, password: 'Verification#12345', fullName: 'کارشناس جایگزین',
    }));
    const replacementId = (await request(server).get('/api/auth/me').set('Cookie', replacement.cookie)).body.data.id;
    await request(server).patch(`/api/requests/${requestId}/assign`).set('Cookie', admin.cookie)
      .send({ staffId: replacementId }).expect(200);

    const stored = await one<any>(
      'SELECT status,encrypted_code,completion_reason FROM request_verification_codes WHERE id=?', [challenge.body.data.id],
    );
    expect(stored).toMatchObject({ status: 'cancelled', encrypted_code: null, completion_reason: 'assignment_changed' });
  });

  it('allows an authorized office manager to reveal and complete without impersonating the assignee', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const { requestId } = await createManagedVerificationCase(server, admin, customer, 'manager-access');
    const challenge = await request(server).post(`/api/requests/${requestId}/verification-code/request`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    await request(server).post(`/api/requests/${requestId}/verification-code/${challenge.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '334455', consent: true }).expect(200);

    const manager = await import('./helpers.js').then(({ createStaff }) => createStaff('manager', {
      username: `verification_manager_${Date.now()}`, password: 'Verification#12345', fullName: 'مدیر مجاز',
    }));
    const revealed = await request(server).post(`/api/requests/${requestId}/verification-code/${challenge.body.data.id}/reveal`)
      .set('Cookie', manager.cookie).send({}).expect(200);
    expect(revealed.body.data.code).toBe('334455');
    await request(server).post(`/api/requests/${requestId}/verification-code/${challenge.body.data.id}/complete`)
      .set('Cookie', manager.cookie).send({ outcome: 'used' }).expect(200);
    const completed = await one<any>(
      'SELECT status,encrypted_code FROM request_verification_codes WHERE id=?', [challenge.body.data.id],
    );
    expect(completed).toMatchObject({ status: 'used', encrypted_code: null });
  });

  it('invalidates on status changes without mislabeling under-review as a closed case', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();
    const { requestId } = await createManagedVerificationCase(server, admin, customer, 'status');
    const challenge = await request(server).post(`/api/requests/${requestId}/verification-code/request`)
      .set('Cookie', admin.cookie).send({}).expect(200);
    await request(server).post(`/api/requests/${requestId}/verification-code/${challenge.body.data.id}/submit`)
      .set('Cookie', customer.cookie).send({ code: '445566', consent: true }).expect(200);

    await request(server).patch(`/api/requests/${requestId}/status`).set('Cookie', admin.cookie)
      .send({ status: 'under_review' }).expect(200);
    const stored = await one<any>(
      'SELECT status,encrypted_code,completion_reason FROM request_verification_codes WHERE id=?', [challenge.body.data.id],
    );
    expect(stored).toMatchObject({ status: 'cancelled', encrypted_code: null, completion_reason: 'status_changed' });
  });

  it('keeps services disabled unless explicitly opted in', async () => {
    const server = await app();
    const admin = await adminSession();
    const seedSlugs = SEED_SERVICES.map((item) => item.slug);
    const seededOptIns = await q<{ slug: string }>(
      `SELECT slug FROM services WHERE slug IN (${seedSlugs.map(() => '?').join(',')}) AND requires_verification_code=1`,
      seedSlugs,
    );
    expect(seededOptIns).toEqual([]);
    const service = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
      title: 'خدمت بدون کد تأیید', slug: `verification-off-${Date.now()}`,
      summary: 'این خدمت هیچ کد یک‌بارمصرفی ندارد.', baseFee: 1000, form: [], documents: [], workflow: [],
    }).expect(201);
    expect(service.body.data.requiresVerificationCode).toBe(false);
    const edited = await request(server).patch(`/api/catalog/services/${service.body.data.id}`)
      .set('Cookie', admin.cookie).send({ requiresVerificationCode: true }).expect(200);
    expect(edited.body.data.requiresVerificationCode).toBe(true);
  });
});
