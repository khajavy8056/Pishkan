import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { adminSession, app } from './helpers.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { SMS_EVENT_DEFINITIONS, SMS_TEST_SAMPLES, saveSmsTemplate } from '../src/modules/sms/templates.js';
import { one, q, run } from '../src/db/index.js';

const actor = { id: 'system', name: 'sms-template-test-suite' };

async function configurePanelSms() {
  await app();
  await updateSettings({
    'sms.enabled': true,
    'sms.notify_enabled': true,
    'sms.provider': 'melipayamak',
    'sms.auth_mode': 'credentials',
    'sms.username': 'test-user',
    'sms.password': 'test-password',
    'sms.api_key': '',
    'sms.base_url': 'https://rest.payamak-panel.com/api',
    'sms.daily_limit': 100000,
  }, actor);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('send every active template (test suite)', () => {
  it('sends one SMS per active template to the entered number with fake variables and skips disabled ones', async () => {
    await configurePanelSms();
    await saveSmsTemplate({ eventCode: 'request_created', bodyId: '11111', patternText: 'پرونده {tracking_code}: {service_title}.', enabled: true }, actor);
    await saveSmsTemplate({ eventCode: 'invoice_created', bodyId: '22222', patternText: 'فاکتور {invoice_number}: {amount}.', enabled: true }, actor);
    await saveSmsTemplate({ eventCode: 'request_status', bodyId: '33333', patternText: 'وضعیت {tracking_code}: {status}.', enabled: false }, actor);

    const fetchMock = vi.fn(async () => new Response('1234567890123456', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const server = await app();
    const admin = await adminSession();
    const res = await request(server)
      .post('/api/settings/sms/templates/test-send')
      .set('Cookie', admin.cookie)
      .set('X-Forwarded-For', '10.9.8.11')
      .send({ mobile: '09121234567' })
      .expect(200);

    expect(res.body.data.ok).toBe(true);
    expect(res.body.data.provider).toBe('melipayamak');
    expect(res.body.data.total).toBe(2);
    expect(res.body.data.sent).toBe(2);
    expect(res.body.data.failed).toBe(0);
    expect(res.body.data.items).toHaveLength(2);
    expect(res.body.data.items.every((item: any) => item.ok)).toBe(true);
    expect(new Set(res.body.data.items.map((item: any) => item.eventCode))).toEqual(new Set(['request_created', 'invoice_created']));
    expect(res.body.data.items.map((item: any) => item.recipientType).sort()).toEqual(['customer', 'customer']);

    // Exactly one provider call per active template — the disabled event never goes out.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const texts = fetchMock.mock.calls.map(([, init]: any[]) => new URLSearchParams(String(init?.body)).get('text'));
    expect(texts).toContain('TEST-9001234;خدمت نمونه آزمایشی');
    expect(texts).toContain('TEST-INV-1001;15,000,000');

    // Logged as tests, so per-event delivery stats stay clean.
    const logs = await q<any>("SELECT purpose, status FROM sms_logs WHERE purpose='template-test'");
    expect(logs).toHaveLength(2);
    expect(logs.every((row: any) => row.status === 'sent')).toBe(true);
  });

  it('returns and persists each provider failure code with its actionable message', async () => {
    await configurePanelSms();
    await saveSmsTemplate({ eventCode: 'request_created', bodyId: '11111', patternText: 'درخواست {service_title} با کد {tracking_code} ثبت شد.', enabled: true }, actor);
    await saveSmsTemplate({ eventCode: 'invoice_created', bodyId: '22222', patternText: 'فاکتور {invoice_number}: {amount} ریال؛ برای پرداخت وارد پنل شوید.', enabled: true }, actor);

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('-4', { status: 200 }))
      .mockResolvedValueOnce(new Response('1234567890123456', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const server = await app();
    const admin = await adminSession();
    const res = await request(server)
      .post('/api/settings/sms/templates/test-send')
      .set('Cookie', admin.cookie)
      .set('X-Forwarded-For', '10.9.8.18')
      .send({ mobile: '09121234567' })
      .expect(200);

    expect(res.body.data.total).toBe(2);
    expect(res.body.data.sent).toBe(1);
    expect(res.body.data.failed).toBe(1);
    const failure = res.body.data.items.find((item: any) => item.eventCode === 'request_created');
    expect(failure).toMatchObject({ ok: false, errorCode: '-4' });
    expect(failure.error).toContain('تأییدشده نیست');
    const log = await one<any>("SELECT error FROM sms_logs WHERE purpose='template-test' AND template_code='11111' ORDER BY created_at DESC LIMIT 1");
    expect(log.error).toContain('کد -4');
  });

  it('answers no_templates when nothing is both enabled and configured', async () => {
    await configurePanelSms();
    await run("UPDATE sms_templates SET enabled=0");
    const fetchMock = vi.fn(async () => new Response('1234567890123456', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const server = await app();
    const admin = await adminSession();
    const res = await request(server)
      .post('/api/settings/sms/templates/test-send')
      .set('Cookie', admin.cookie)
      .set('X-Forwarded-For', '10.9.8.12')
      .send({ mobile: '09121234567' })
      .expect(200);

    expect(res.body.data.ok).toBe(false);
    expect(res.body.data.errorCode).toBe('no_templates');
    expect(res.body.data.total).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid destination without calling the provider', async () => {
    await configurePanelSms();
    await saveSmsTemplate({ eventCode: 'request_created', bodyId: '11111', patternText: 'پرونده {tracking_code}: {service_title}.', enabled: true }, actor);
    const fetchMock = vi.fn(async () => new Response('1234567890123456', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const server = await app();
    const admin = await adminSession();
    const res = await request(server)
      .post('/api/settings/sms/templates/test-send')
      .set('Cookie', admin.cookie)
      .set('X-Forwarded-For', '10.9.8.13')
      .send({ mobile: '1111111111' })
      .expect(200);

    expect(res.body.data.ok).toBe(false);
    expect(res.body.data.errorCode).toBe('invalid_mobile');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails fast when the daily ceiling is already reached', async () => {
    await configurePanelSms();
    await saveSmsTemplate({ eventCode: 'request_created', bodyId: '11111', patternText: 'پرونده {tracking_code}: {service_title}.', enabled: true }, actor);
    // The validator floors sms.daily_limit at 1, so consume that one slot first.
    await run(`INSERT INTO sms_logs (id, mobile, purpose, provider, status, created_at) VALUES ('sms-limit-probe', '09120000000', 'login', 'melipayamak', 'sent', ?)`, [new Date().toISOString()]);
    await updateSettings({ 'sms.daily_limit': 1 }, actor);
    try {
      const server = await app();
      const admin = await adminSession();
      const res = await request(server)
        .post('/api/settings/sms/templates/test-send')
        .set('Cookie', admin.cookie)
        .set('X-Forwarded-For', '10.9.8.14')
        .send({ mobile: '09121234567' })
        .expect(200);
      expect(res.body.data.ok).toBe(false);
      expect(res.body.data.errorCode).toBe('daily_limit');
    } finally {
      await updateSettings({ 'sms.daily_limit': 100000 }, actor);
      await run("DELETE FROM sms_logs WHERE id='sms-limit-probe'");
    }
  });

  it('has a fake sample for every variable any event contract uses', () => {
    const names = new Set<string>();
    for (const definition of SMS_EVENT_DEFINITIONS) for (const variable of definition.variables) names.add(variable);
    expect(names.size).toBeGreaterThan(0);
    for (const name of names) {
      expect(SMS_TEST_SAMPLES[name], `missing sample for variable "${name}"`).toBeTruthy();
    }
  });
});
