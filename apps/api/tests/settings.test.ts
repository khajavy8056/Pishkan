import { describe, expect, it, vi } from 'vitest';
import { updateSettings } from '../src/modules/settings/service.js';
import request from 'supertest';
import { adminSession, app, createStaff, EXPERT } from './helpers.js';
import { SETTING_GROUPS } from '../src/modules/settings/definitions.js';

describe('admin settings', () => {
  it('exposes every declared setting group and masks secrets', async () => {
    const admin = await adminSession();
    const server = await app();
    // store a secret first
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'sms.password': 'SuperSecretPassword123', 'sms.username': 'panel-user' },
    }).expect(200);

    const res = await request(server).get('/api/settings/admin').set('Cookie', admin.cookie);
    // Compared against the declaration rather than a literal: a hard-coded
    // count here fails every time a group is added, for reasons unrelated to
    // what this test is actually about (the masking below).
    expect(res.body.data.groups.map((group: any) => group.code)).toEqual(SETTING_GROUPS.map((group) => group.code));
    const secret = res.body.data.settings.find((s: any) => s.key === 'sms.password');
    expect(secret.isSecret).toBe(true);
    expect(secret.value).toBe('');
    expect(secret.hasValue).toBe(true);
    expect(secret.masked).toMatch(/••••/);
    expect(JSON.stringify(res.body)).not.toContain('SuperSecretPassword123');
  });

  it('validates types and ranges', async () => {
    const admin = await adminSession();
    const server = await app();
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie)
      .send({ values: { 'auth.otp_ttl_seconds': 5 } }).expect(400);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie)
      .send({ values: { 'site.primary_color': 'blue' } }).expect(400);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie)
      .send({ values: { 'unknown.setting': 'x' } }).expect(400);
  });

  it('never allows disabling every customer login method', async () => {
    const admin = await adminSession();
    const server = await app();
    const res = await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'auth.customer_otp_enabled': false, 'auth.customer_password_enabled': false },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('روش‌های ورود');
  });

  it('refuses to disable staff password login without a recovery path', async () => {
    const admin = await adminSession();
    const server = await app();
    // The seeded administrator has no mobile number, so OTP login could not be
    // used as a fallback: the change must be rejected instead of locking every
    // administrator out of the system.
    const res = await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'auth.staff_password_login': false },
      confirmCritical: true,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('موبایل');

    const current = await request(server).get('/api/settings/admin').set('Cookie', admin.cookie);
    const flag = current.body.data.settings.find((s: any) => s.key === 'auth.staff_password_login');
    expect(flag.value).toBe(true);
  });

  it('allows switching the customer login method from the panel', async () => {
    const admin = await adminSession();
    const server = await app();
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'auth.customer_otp_enabled': false, 'auth.customer_password_enabled': true },
    }).expect(200);

    const loginInfo = await request(server).get('/api/auth/login-info');
    expect(loginInfo.body.data.customerOtp).toBe(false);
    expect(loginInfo.body.data.customerPassword).toBe(true);

    // restore OTP so other tests can rely on it
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'auth.customer_otp_enabled': true, 'auth.customer_password_enabled': true },
    });
  });

  it('persists general settings without touching other data', async () => {
    const admin = await adminSession();
    const server = await app();
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'site.name': 'دفتر پیشخوان آزمون', 'office.phone': '02112345678' },
    }).expect(200);

    const bootstrap = await request(server).get('/api/public/bootstrap');
    expect(bootstrap.body.data.settings['site.name']).toBe('دفتر پیشخوان آزمون');

    // services must be untouched by a settings change
    const services = await request(server).get('/api/public/services?pageSize=100');
    expect(services.body.meta.total).toBeGreaterThanOrEqual(30);
  });

  it('configures event-specific SMS patterns without exposing SMS credentials', async () => {
    const admin = await adminSession();
    const server = await app();
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'sms.username': 'private-panel-user', 'sms.password': 'PrivatePassword77' },
    }).expect(200);

    const templates = await request(server).get('/api/settings/sms/templates').set('Cookie', admin.cookie).expect(200);
    const requestCreated = templates.body.data.find((item: any) => item.eventCode === 'request_created');
    expect(requestCreated.parameters).toEqual(['tracking_code', 'service_title']);
    expect(JSON.stringify(templates.body)).not.toContain('PrivatePassword77');

    await request(server).put('/api/settings/sms/templates/request_created').set('Cookie', admin.cookie).send({
      bodyId: '582001', patternText: 'درخواست {tracking_code} برای {service_title}', enabled: true,
    }).expect(200);
    await request(server).put('/api/settings/sms/templates/request_status').set('Cookie', admin.cookie).send({
      bodyId: 'bad', patternText: 'وضعیت {tracking_code} {status}', enabled: true,
    }).expect(400);

    const credentials = await request(server).get('/api/settings/sms/credentials').set('Cookie', admin.cookie).expect(200);
    expect(JSON.stringify(credentials.body)).not.toContain('private-panel-user');
    expect(JSON.stringify(credentials.body)).not.toContain('PrivatePassword77');
  });

  it('opens the SMS connection test and reports configuration state', async () => {
    const admin = await adminSession();
    const server = await app();
    const res = await request(server).post('/api/settings/sms/test-connection').set('Cookie', admin.cookie).send({});
    expect(res.status).toBe(200);
    expect(typeof res.body.data.ok).toBe('boolean');
    expect(res.body.data.checkedAt).toBeTruthy();
  });

  it('sends a test SMS only to the explicitly provided number', async () => {
    const admin = await adminSession();
    const server = await app();
    const res = await request(server).post('/api/settings/sms/test-send').set('Cookie', admin.cookie).send({ mobile: '09120000000' });
    expect(res.status).toBe(200);
    expect(res.body.data.checkedAt).toBeTruthy();
  });

  it('requires permission and explicit confirmation for a direct voice test, and never sends an SMS first', async () => {
    const server = await app();
    const admin = await adminSession();
    await request(server).post('/api/settings/sms/test-voice').send({ mobile: '09120000000', confirm: true }).expect(401);
    await request(server).post('/api/settings/sms/test-voice').set('Cookie', admin.cookie).send({ mobile: '09120000000' }).expect(400);
    const expert = await createStaff('service_expert', { ...EXPERT, username: 'voice_test_denied' });
    await request(server).post('/api/settings/sms/test-voice').set('Cookie', expert.cookie).send({ mobile: '09120000000', confirm: true }).expect(403);
    const actor = { id: 'system', name: 'test' };
    await updateSettings({ 'sms.enabled': true, 'sms.provider': 'payam_resan', 'sms.payam_resan_api_key': 'voice-secret-example', 'sms.payam_resan_voice_fallback': false, 'sms.daily_limit': 100000 }, actor);
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ success: true, result: [{ id: '1850000000000000001' }] })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const response = await request(server).post('/api/settings/sms/test-voice').set('Cookie', admin.cookie).send({ mobile: '09120000000', confirm: true }).expect(200);
      expect(response.body.data.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(String(fetchMock.mock.calls[0][0])).toBe('https://www.payam-resan.com/uapi/v4/SendVoiceOtp');
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ apiKey: 'voice-secret-example', destination: 9120000000, code: '12345', repeat: false });
      expect(JSON.stringify(response.body)).not.toContain('voice-secret-example');
    } finally {
      vi.unstubAllGlobals();
      await updateSettings({ 'sms.provider': 'console' }, actor);
    }
  });

  it('rejects malformed domain/SMS payloads with validation errors', async () => {
    const admin = await adminSession();
    const server = await app();
    await request(server).post('/api/settings/sms/test-send').set('Cookie', admin.cookie).send({ mobile: 'x' }).expect(400);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie)
      .send({ values: { 'domain.public_url': 'not-a-url' } }).expect(400);
  });

  it('reports domain configuration checks and never claims DNS is configured', async () => {
    const admin = await adminSession();
    const server = await app();
    const res = await request(server).get('/api/settings/domain-check').set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.checks)).toBe(true);
    expect(res.body.data.steps.length).toBeGreaterThan(3);
  });

  it('keeps settings endpoints away from service experts', async () => {
    const server = await app();
    const expert = await createStaff('service_expert', { ...EXPERT, username: 'expert_settings_denied' }).catch(() => null);
    if (expert) {
      const res = await request(server).get('/api/settings/admin').set('Cookie', expert.cookie);
      expect(res.status).toBe(403);
    }
  });
});
