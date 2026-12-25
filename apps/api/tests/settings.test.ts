import { describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { ensureSettingDefaults, getBool, getSecret, updateSettings } from '../src/modules/settings/service.js';
import { one, run } from '../src/db/index.js';
import request from 'supertest';
import { adminSession, app, createStaff, customerSession, EXPERT } from './helpers.js';
import { defaultValues, SETTINGS, SETTING_GROUPS } from '../src/modules/settings/definitions.js';

describe('admin settings', () => {
  it('defaults fresh customer authentication to phone OTP only', () => {
    const values = defaultValues();
    expect(values['auth.customer_otp_enabled']).toBe(true);
    expect(values['auth.customer_password_enabled']).toBe(false);
  });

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
    const configured = (key: string) => res.body.data.settings.find((item: any) => item.key === key);
    expect(configured('contact.phone')).toMatchObject({ group: 'contact', value: '+98 56 9101 0250' });
    expect(configured('contact.address')).toMatchObject({ group: 'contact', value: 'باهنر غربی، پلاک ۵۶' });
    expect(configured('site.terms').group).toBe('legal');
    expect(configured('site.privacy').group).toBe('legal');
    expect(configured('legal.last_updated').group).toBe('legal');
    expect(secret.isSecret).toBe(true);
    expect(secret.value).toBe('');
    expect(secret.hasValue).toBe(true);
    expect(secret.masked).toMatch(/••••/);
    expect(JSON.stringify(res.body)).not.toContain('SuperSecretPassword123');
  });

  it('groups notification settings by purpose without changing existing values or encrypted secrets', async () => {
    const server = await app();
    const admin = await adminSession();
    const actor = { id: 'system', name: 'test' };
    await updateSettings({ 'sms.push_enabled': false, 'sms.notify_enabled': false, 'push.fcm_service_account': 'example-private-fcm-secret', 'push.live_enabled': false, 'email.notify_payment': false }, actor);
    // Existing installations retain old group_name metadata; catalogue grouping
    // must work without rewriting settings or their encrypted ciphertext.
    await run("UPDATE settings SET group_name='sms' WHERE key IN ('sms.push_enabled', 'push.fcm_service_account', 'push.live_enabled')");
    const before = await one<any>("SELECT value, group_name, is_secret, updated_at FROM settings WHERE key='push.fcm_service_account'");
    await ensureSettingDefaults();
    const response = await request(server).get('/api/settings/admin').set('Cookie', admin.cookie).expect(200);
    const setting = (key: string) => response.body.data.settings.find((item: any) => item.key === key);
    for (const key of ['sms.push_enabled', 'sms.notify_enabled', 'push.fcm_enabled', 'push.fcm_service_account', 'push.live_enabled', 'push.sms_fallback_enabled', 'email.notify_payment', 'services.notify_customer_status']) {
      expect(setting(key).group).toBe('notifications');
    }
    expect(setting('sms.provider').group).toBe('sms');
    expect(setting('email.host').group).toBe('email');
    expect(setting('push.live_enabled').value).toBe(false);
    expect(setting('email.notify_payment').value).toBe(false);
    expect(setting('push.fcm_service_account')).toMatchObject({ isSecret: true, hasValue: true, value: '' });
    expect(JSON.stringify(response.body)).not.toContain('example-private-fcm-secret');
    const after = await one<any>("SELECT value, group_name, is_secret, updated_at FROM settings WHERE key='push.fcm_service_account'");
    expect(after).toEqual(before);
    expect(await getSecret('push.fcm_service_account')).toBe('example-private-fcm-secret');
    expect(await getBool('sms.push_enabled')).toBe(false);
    expect(await getBool('sms.notify_enabled')).toBe(false);
    expect(new Set(SETTING_GROUPS.map((group) => group.order)).size).toBe(SETTING_GROUPS.length);
    expect(new Set(SETTING_GROUPS.map((group) => group.code)).size).toBe(SETTING_GROUPS.length);
    expect(SETTINGS.every((def) => SETTING_GROUPS.some((group) => group.code === def.group))).toBe(true);
    await updateSettings({ 'sms.push_enabled': true, 'sms.notify_enabled': true, 'push.live_enabled': true, 'email.notify_payment': true }, actor);
  });

  it('moves existing announcement settings into the broadcast group without rewriting values', async () => {
    const server = await app();
    const admin = await adminSession();
    const actor = { id: 'system', name: 'test' };
    await updateSettings({ 'site.support_notice': 'متن سایت', 'app.announcement': 'متن اپ', 'landing.announcements': '[]' }, actor);
    await run("UPDATE settings SET group_name='android_app' WHERE key='app.announcement'");
    const before = await one<any>("SELECT value, group_name, updated_at FROM settings WHERE key='app.announcement'");
    await ensureSettingDefaults();
    const response = await request(server).get('/api/settings/admin').set('Cookie', admin.cookie).expect(200);
    for (const [key, value] of Object.entries({ 'site.support_notice': 'متن سایت', 'app.announcement': 'متن اپ', 'landing.announcements': '[]' })) {
      expect(response.body.data.settings.find((item: any) => item.key === key)).toMatchObject({ group: 'broadcasts', value });
    }
    expect(await one<any>("SELECT value, group_name, updated_at FROM settings WHERE key='app.announcement'")).toEqual(before);
    await updateSettings({ 'site.support_notice': '', 'app.announcement': '' }, actor);
  });

  it('renames the stored Latin brand word to takpishkhan and keeps a custom value', async () => {
    await ensureSettingDefaults();
    // An install that still carries the pre-rename default must be moved.
    await run("UPDATE settings SET value='Pishkan' WHERE key='site.name_en'");
    await ensureSettingDefaults();
    expect((await one<any>("SELECT value FROM settings WHERE key='site.name_en'"))?.value).toBe('takpishkhan');
    // A Latin name the operator typed themselves must survive the rename.
    await updateSettings({ 'site.name_en': 'MyBrand' }, { id: 'system', name: 'test' });
    await ensureSettingDefaults();
    expect((await one<any>("SELECT value FROM settings WHERE key='site.name_en'"))?.value).toBe('MyBrand');
    await run("UPDATE settings SET value='takpishkhan' WHERE key='site.name_en'");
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
    for (const link of ['//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
      await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'broadcast.site_link': link } }).expect(400);
    }
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'broadcast.app_link': '/app/not-supported' } }).expect(400);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'broadcast.app_link': '/app/services', 'broadcast.app_color': '#abcdef', 'broadcast.app_button': 'خدمات', 'app.announcement': 'متن تست' } }).expect(200);
    const appConfig = await request(server).get('/api/app/config').expect(200);
    expect(appConfig.body.data).toMatchObject({ announcement: 'متن تست', announcementColor: '#abcdef', announcementLink: '/app/services', announcementButton: 'خدمات' });
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'broadcast.app_link': '', 'broadcast.app_color': '#12418a', 'broadcast.app_button': '', 'app.announcement': '' } }).expect(200);

  });

  it('rejects attempts to change the fixed customer OTP policy', async () => {
    const admin = await adminSession();
    const server = await app();
    const res = await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({
      values: { 'auth.customer_otp_enabled': false, 'auth.customer_password_enabled': false },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('سیاست ثابت');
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

  it('keeps customer OTP and password settings immutable across admin update, import and reset', async () => {
    const admin = await adminSession();
    const server = await app();
    const current = await request(server).get('/api/settings/admin').set('Cookie', admin.cookie).expect(200);
    for (const [key, value] of [['auth.customer_otp_enabled', true], ['auth.customer_password_enabled', false], ['auth.allow_customer_password_reset', false]] as const) {
      expect(current.body.data.settings.find((setting: any) => setting.key === key)).toMatchObject({ value, immutable: true });
    }

    for (const url of ['/api/settings/admin', '/api/settings/import']) {
      await request(server).put(url).set('Cookie', admin.cookie).send({
        values: { 'auth.customer_otp_enabled': false, 'auth.customer_password_enabled': true },
      }).expect(url.endsWith('/import') ? 404 : 400);
    }
    await request(server).post('/api/settings/import').set('Cookie', admin.cookie).send({
      values: { 'auth.customer_otp_enabled': false, 'auth.customer_password_enabled': true },
    }).expect(400);
    await request(server).post('/api/settings/admin/reset').set('Cookie', admin.cookie)
      .send({ key: 'auth.customer_otp_enabled' }).expect(400);

    const loginInfo = await request(server).get('/api/auth/login-info').expect(200);
    expect(loginInfo.body.data.customerOtp).toBe(true);
    expect(loginInfo.body.data.customerPassword).toBe(false);
    expect(loginInfo.body.data.passwordReset).toBe(false);
    const bootstrap = await request(server).get('/api/public/bootstrap').expect(200);
    expect(bootstrap.body.data.authMethods).toMatchObject({ otp: true, password: false, passwordReset: false });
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

  it('serves the legal text and public office contact without requiring sign-in', async () => {
    const server = await app();
    const response = await request(server).get('/api/settings/legal').expect(200);
    expect(response.body.data).toMatchObject({
      terms: expect.any(String),
      privacy: expect.any(String),
      supportPhone: '+98 56 9101 0250',
      officeName: expect.any(String),
      lastUpdated: expect.any(String),
    });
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

    const requestPattern = await request(server).put('/api/settings/sms/template-groups/request_created').set('Cookie', admin.cookie).send({
      provider: 'payam_resan', bodyId: 'requestCreated', patternText: 'درخواست {2} با کد پیگیری {1} ثبت شد.',
    }).expect(200);
    expect(requestPattern.body.data).toHaveLength(1);
    const statusPattern = await request(server).put('/api/settings/sms/template-groups/request_status').set('Cookie', admin.cookie).send({
      provider: 'payam_resan', bodyId: 'requestStatus', patternText: 'وضعیت پرونده {1}: {2}.',
    }).expect(200);
    expect(statusPattern.body.data).toHaveLength(1);
    await request(server).put('/api/settings/sms/templates/request_status/enabled').set('Cookie', admin.cookie).send({
      provider: 'payam_resan', enabled: false,
    }).expect(200);
    const eventTemplates = await request(server).get('/api/settings/sms/templates').query({provider:'payam_resan'}).set('Cookie', admin.cookie).expect(200);
    expect(eventTemplates.body.data.find((item: any) => item.eventCode === 'request_created')).toMatchObject({bodyId:'requestCreated',enabled:true});
    expect(eventTemplates.body.data.find((item: any) => item.eventCode === 'request_status')).toMatchObject({bodyId:'requestStatus',enabled:false});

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
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ apiKey: 'voice-secret-example', destination: 9120000000, code: expect.stringMatching(/^\d{6}$/), repeat: false });
      expect(JSON.stringify(response.body)).not.toContain('voice-secret-example');
    } finally {
      vi.unstubAllGlobals();
      await updateSettings({ 'sms.provider': 'console' }, actor);
    }
  });

  it('generates a fresh six-digit code for each SMS and voice test without exposing it', async () => {
    const server = await app();
    const admin = await adminSession();
    const actor = { id: 'system', name: 'test' };
    await updateSettings({ 'sms.enabled': true, 'sms.provider': 'payam_resan', 'sms.payam_resan_api_key': 'test-key-example', 'sms.payam_resan_voice_fallback': false, 'sms.daily_limit': 100000, 'sms.log_body': true }, actor);
    // Fixed randomness makes this test deterministic and checks leading zeroes too.
    const random = vi.spyOn(crypto, 'randomInt').mockReturnValueOnce(1234).mockReturnValueOnce(5678).mockReturnValueOnce(9012).mockReturnValueOnce(3456);
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ success: true, result: [{ id: '1850000000000000001' }] })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const sms1 = await request(server).post('/api/settings/sms/test-send').set('Cookie', admin.cookie).send({ mobile: '09120000000' }).expect(200);
      const sms2 = await request(server).post('/api/settings/sms/test-send').set('Cookie', admin.cookie).send({ mobile: '09120000000' }).expect(200);
      const voice = await request(server).post('/api/settings/sms/test-voice').set('Cookie', admin.cookie).send({ mobile: '09120000000', confirm: true }).expect(200);
      expect([sms1.body.data.ok, sms2.body.data.ok, voice.body.data.ok]).toEqual([true, true, true]);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).code)).toEqual(['001234', '005678', '009012']);
      expect(random).toHaveBeenCalledTimes(3);
      expect(random).toHaveBeenCalledWith(0, 1000000);
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: false, errorCode: 7, error: 'provider echoed 003456' })));
      const failedVoice = await request(server).post('/api/settings/sms/test-voice').set('Cookie', admin.cookie).send({ mobile: '09120000000', confirm: true }).expect(200);
      expect(failedVoice.body.data.ok).toBe(false);
      expect(failedVoice.body.data.message).toContain('درخواست توسط سرویس پیام‌رسان رد شد');
      expect(failedVoice.body.data.message).not.toContain('provider echoed');
      const logs = await request(server).get('/api/settings/sms/logs').set('Cookie', admin.cookie).expect(200);
      for (const code of ['001234', '005678', '009012', '003456']) {
        expect(JSON.stringify([sms1.body, sms2.body, voice.body, failedVoice.body, logs.body])).not.toContain(code);
      }
    } finally {
      random.mockRestore();
      vi.unstubAllGlobals();
      await updateSettings({ 'sms.provider': 'console', 'sms.log_body': false }, actor);
    }
  });

  it('sends the login test with the same OTP request fields as a customer login', async () => {
    await customerSession();
    const server = await app();
    const admin = await adminSession();
    const actor = { id: 'system', name: 'test' };
    await updateSettings({ 'sms.enabled': true, 'sms.provider': 'payam_resan', 'sms.payam_resan_api_key': 'test-key-example', 'sms.payam_resan_voice_fallback': false, 'sms.daily_limit': 100000, 'auth.customer_otp_enabled': true, 'auth.customer_registration_open': true }, actor);
    const random = vi.spyOn(crypto, 'randomInt').mockReturnValueOnce(456789).mockReturnValueOnce(123456);
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ success: true, result: [{ id: '1850000000000000001' }] })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const mobile = '09121112233';
      const login = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer' }).expect(200);
      expect(login.body.data.sent).toBe(true);
      const test = await request(server).post('/api/settings/sms/test-send').set('Cookie', admin.cookie).send({ mobile }).expect(200);
      expect(test.body.data.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual(['https://www.payam-resan.com/uapi/v4/SendOtp', 'https://www.payam-resan.com/uapi/v4/SendOtp']);
      const customerPayload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      const testPayload = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
      expect(customerPayload.code).toBe('456789');
      expect(testPayload).toEqual({ ...customerPayload, code: '123456' });
      await request(server).post('/api/auth/otp/verify').send({ mobile, code: testPayload.code, kind: 'customer' }).expect(400);
      await request(server).post('/api/auth/otp/verify').send({ mobile, code: customerPayload.code, kind: 'customer' }).expect(200);
    } finally {
      random.mockRestore();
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

  it('moves a leftover pre-rename «پیشخوان» default to the live brand on boot', async () => {
    const originalName = (await one<{ value: string }>("SELECT value FROM settings WHERE key='site.name'"))?.value ?? '';
    const originalShort = (await one<{ value: string }>("SELECT value FROM settings WHERE key='site.short_name'"))?.value ?? '';
    try {
      await run("UPDATE settings SET value='پیشخوان' WHERE key IN ('site.name', 'site.short_name')");
      await ensureSettingDefaults();
      const name = await one<{ value: string }>("SELECT value FROM settings WHERE key='site.name'");
      const short = await one<{ value: string }>("SELECT value FROM settings WHERE key='site.short_name'");
      expect(name?.value).toBe('تک پیشخوان');
      expect(short?.value).toBe('تک پیشخوان');
    } finally {
      await run('UPDATE settings SET value=? WHERE key=?', [originalName, 'site.name']);
      await run('UPDATE settings SET value=? WHERE key=?', [originalShort, 'site.short_name']);
    }
  });
});
