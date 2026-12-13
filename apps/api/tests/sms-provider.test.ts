import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getProvider, sendNotificationSms, sendOtpSms, smsLogs, tehranDayStart,
} from '../src/modules/sms/provider.js';
import { updateSettings, invalidateSettingsCache } from '../src/modules/settings/service.js';
import { CUSTOM_VALIDATORS } from '../src/modules/settings/custom-validators.js';
import { one, run } from '../src/db/index.js';
import { app } from './helpers.js';

const actor = { id: 'system', name: 'sms-provider-contract-test' };

async function configurePanelSms() {
  await app();
  await updateSettings({
    'sms.enabled': true,
    'sms.provider': 'melipayamak',
    'sms.auth_mode': 'credentials',
    'sms.username': 'test-user',
    'sms.password': 'test-password',
    'sms.api_key': '',
    'sms.base_url': 'https://rest.payamak-panel.com/api',
  }, actor);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MeliPayamak REST contract', () => {
  it('accepts the official plain-text RecId and sends pattern variables as semicolon-delimited text', async () => {
    await configurePanelSms();
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('1234567890123456', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await (await getProvider()).sendPattern({ to: '09121234567', bodyId: '12345', args: ['کد ۱۲۳۴۵', 'تأیید'] });
    expect(result).toEqual({ ok: true, messageId: '1234567890123456', provider: 'melipayamak' });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://rest.payamak-panel.com/api/SendSMS/BaseServiceNumber');
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('username')).toBe('test-user');
    expect(body.get('password')).toBe('test-password');
    expect(body.get('to')).toBe('09121234567');
    expect(body.get('bodyId')).toBe('12345');
    expect(body.get('text')).toBe('کد ۱۲۳۴۵;تأیید');
  });

  it('never echoes a nonnumeric response as an error code', async () => {
    await configurePanelSms();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('opaque-provider-response-secret', { status: 200 })));
    const result = await (await getProvider()).sendPattern({ to: '09121234567', bodyId: '12345', args: ['x'] });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('opaque-provider-response-secret');
  });

  it('preserves compatibility with the earlier JSON response envelope', async () => {
    await configurePanelSms();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ RetStatus: 1, Value: '123456' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));

    const result = await (await getProvider()).sendPattern({ to: '09121234567', bodyId: '12345', args: ['کد'] });
    expect(result).toEqual({ ok: true, messageId: '123456', provider: 'melipayamak' });
  });

  it('maps official pattern error codes returned as plain text without claiming the message was sent', async () => {
    await configurePanelSms();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('-4', { status: 200 })));

    const result = await (await getProvider()).sendPattern({ to: '09121234567', bodyId: 'bad', args: ['کد'] });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('-4');
    expect(result.error).toContain('تأییدشده نیست');
  });
});

describe('SMS facade gates', () => {
  it('reports missing credentials plainly for a login code instead of calling the panel', async () => {
    await configurePanelSms();
    // Secrets cannot be cleared through updateSettings (an empty value means
    // "keep the stored one"), so clear them the way the settings table stores them.
    await run("UPDATE settings SET value = '' WHERE key IN ('sms.username', 'sms.password', 'sms.api_key')");
    invalidateSettingsCache();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendOtpSms('09121234567', '12345', 'login');
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('not_configured');
    expect(result.error).toContain('اعتبارنامه');
    expect(fetchMock).not.toHaveBeenCalled();
    const row = await one<any>('SELECT * FROM sms_logs WHERE purpose = ? ORDER BY created_at DESC LIMIT 1', ['login']);
    expect(row.status).toBe('failed');
    expect(row.error).toBe(result.error);
  });

  it('applies the platform-wide daily ceiling to notification sends (guard / push-fallback path) too', async () => {
    await app();
    await updateSettings({
      'sms.enabled': true, 'sms.provider': 'console', 'sms.notify_enabled': true, 'sms.notify_template_id': 'notify-1',
    }, actor);
    // Make the ceiling "one more than whatever earlier tests already sent today".
    const { c } = await one<{ c: number }>("SELECT COUNT(*) AS c FROM sms_logs WHERE status = 'sent'");
    await updateSettings({ 'sms.daily_limit': Number(c) + 1 }, actor);

    const first = await sendNotificationSms('09121234567', ['a', 'b', 'c'], 'limit-probe');
    expect(first.ok).toBe(true);
    const second = await sendNotificationSms('09121234568', ['a', 'b', 'c'], 'limit-probe');
    expect(second.ok).toBe(false);
    expect(second.errorCode).toBe('daily_limit');
    const rows = await (await import('../src/db/index.js')).q<any>('SELECT * FROM sms_logs WHERE purpose = ? ORDER BY created_at ASC', ['limit-probe']);
    expect(rows.map((r) => r.status)).toEqual(['sent', 'skipped']);
  });

  it('never stores or returns a credential the provider echoes back in its error text', async () => {
    await app();
    const token = 'console-token-SECRET-9931';
    await updateSettings({
      'sms.enabled': true, 'sms.provider': 'melipayamak', 'sms.auth_mode': 'console',
      'sms.api_key': token, 'sms.notify_enabled': true, 'sms.notify_template_id': '55',
      // Independent of the daily-ceiling test above, which leaves the limit exhausted.
      'sms.daily_limit': 100000,
    }, actor);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ message: `token ${token} rejected for this account` }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    )));

    const result = await sendNotificationSms('09121234567', ['x'], 'scrub-probe');
    expect(result.ok).toBe(false);
    expect(result.error).not.toContain(token);
    expect(result.error).toContain('HTTP 401');
    expect(result.error).not.toContain('rejected for this account');
    const row = await one<any>('SELECT * FROM sms_logs WHERE purpose = ? ORDER BY created_at DESC LIMIT 1', ['scrub-probe']);
    expect(row.error).not.toContain(token);
  });

  it('masks recipients in the admin listing and survives a non-numeric limit', async () => {
    await app();
    await updateSettings({ 'sms.enabled': true, 'sms.provider': 'console' }, actor);
    await sendOtpSms('09121234567', '12345', 'test');
    const { items } = await smsLogs(5);
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items.length).toBeLessThanOrEqual(5);
    for (const item of items) {
      expect(String(item.mobile)).toMatch(/^09\d{2}\*\*\*\d{3}$/);
      expect(String(item.mobile)).not.toContain('09121234567');
    }
    const weird = await smsLogs(Number.NaN);
    expect(Array.isArray(weird.items)).toBe(true);
  });

  it('starts the SMS day at Tehran midnight, not UTC midnight', () => {
    // Iran is UTC+03:30 with no DST: the office day begins at 20:30Z.
    expect(tehranDayStart(new Date('2026-12-05T22:00:00Z'))).toBe('2026-12-05T20:30:00.000Z'); // 01:30 Dec 6
    expect(tehranDayStart(new Date('2026-12-06T10:00:00Z'))).toBe('2026-12-05T20:30:00.000Z'); // 13:30 Dec 6
    expect(tehranDayStart(new Date('2026-12-06T20:00:00Z'))).toBe('2026-12-05T20:30:00.000Z'); // 23:30 Dec 6
    expect(tehranDayStart(new Date('2026-12-06T21:00:00Z'))).toBe('2026-12-06T20:30:00.000Z'); // 00:30 Dec 7
  });

  it('refuses the development simulator as a production provider at settings-write time', () => {
    const previous = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(() => CUSTOM_VALIDATORS['sms.provider']('console')).toThrow();
      expect(CUSTOM_VALIDATORS['sms.provider']('melipayamak')).toBe('melipayamak');
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(CUSTOM_VALIDATORS['sms.provider']('console')).toBe('console');
  });
});

describe('Payam Resan v4', () => {
  async function configure() {
    await app();
    await updateSettings({ 'sms.enabled': true, 'sms.provider': 'payam_resan', 'sms.payam_resan_api_key': 'test-payam-key', 'sms.payam_resan_sender': '', 'sms.payam_resan_voice_fallback': true, 'sms.notify_enabled': true, 'sms.daily_limit': 100000 }, actor);
  }
  const response = (result: unknown) => new Response(JSON.stringify({ success: true, result, error: null, errorCode: null }), { status: 200 });
  const receipt = [{ id: '1850000000000000001' }];

  it('sends OTP without a template or sender and preserves the string receipt ID', async () => {
    await configure();
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(receipt));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendOtpSms('۰۹۱۲۱۲۳۴۵۶۷', '12345', 'payam-otp-test');
    expect(result).toMatchObject({ ok: true, provider: 'payam_resan', messageId: '1850000000000000001', channel: 'sms' });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://www.payam-resan.com/uapi/v4/SendOtp');
    expect(JSON.parse(String(init?.body))).toEqual({ apiKey: 'test-payam-key', destination: 9121234567, code: '12345' });
  });

  it('sends an explicitly requested voice OTP directly without attempting SMS first', async () => {
    await configure();
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(receipt));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendOtpSms('09121234567', '12345', 'payam-direct-voice', { channel: 'voice' });
    expect(result).toMatchObject({ ok: true, channel: 'voice' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/SendVoiceOtp')).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ destination: 9121234567, code: '12345', repeat: false });
  });

  it('falls back to voice only on a definitive API rejection', async () => {
    await configure();
    const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => String(url).endsWith('/SendOtp')
      ? new Response(JSON.stringify({ success: false, errorCode: 20, error: 'rejected' })) : response(receipt));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendOtpSms('09121234567', '12345', 'payam-voice-test');
    expect(result).toMatchObject({ ok: true, channel: 'voice' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0]).endsWith('/SendVoiceOtp')).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({ destination: 9121234567, code: '12345', repeat: false });
  });

  it('does not expose opaque provider error bodies or nonnumeric error codes', async () => {
    await configure();
    await updateSettings({ 'sms.payam_resan_voice_fallback': false }, actor);
    const secret = 'opaque-provider-response-secret';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, errorCode: secret, error: secret }))));
    const result = await sendOtpSms('09121234567', '12345', 'payam-private-error');
    expect(result).toMatchObject({ ok: false, errorCode: 'api_error' });
    expect(JSON.stringify(result)).not.toContain(secret);
    const row = await one<any>('SELECT error FROM sms_logs WHERE purpose = ? ORDER BY created_at DESC LIMIT 1', ['payam-private-error']);
    expect(JSON.stringify(row)).not.toContain(secret);
  });

  it('never makes a second send on ambiguous transport failure', async () => {
    await configure();
    const fetchMock = vi.fn(async () => { throw new Error('network down'); });
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendOtpSms('09121234567', '12345', 'payam-network-test');
    expect(result).toMatchObject({ ok: false, errorCode: 'network' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('sends an enabled Payam event with its approved template key and ordered parameters', async () => {
    await configure();
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(receipt));
    vi.stubGlobal('fetch', fetchMock);
    const { sendEventNotificationSms } = await import('../src/modules/sms/provider.js');
    const disabled = await sendEventNotificationSms('09121234567', { eventCode: 'request_created', variables: { tracking_code: 'A123', service_title: 'درخواست' } }, 'payam-event-disabled');
    expect(disabled.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    const { saveSmsTemplate } = await import('../src/modules/sms/templates.js');
    await saveSmsTemplate({provider:'payam_resan', eventCode:'request_created', bodyId:'requestCreated', patternText:'درخواست {2} با کد {1} ثبت شد. تک پیشخوان', enabled:true}, actor);
    const result = await sendEventNotificationSms('09121234567', { eventCode: 'request_created', variables: { tracking_code: 'A123', service_title: 'درخواست' } }, 'payam-event-contract-test');
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/SendTokenSingle')).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ apiKey: 'test-payam-key', templateKey:'requestCreated', destination:9121234567, p1:'A123', p2:'درخواست' });
    const duplicate = await sendEventNotificationSms('09121234567', { eventCode: 'request_created', variables: { tracking_code: 'A123', service_title: 'درخواست' } }, 'payam-event-contract-test');
    expect(duplicate.errorCode).toBe('duplicate');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps provider templates independent and rejects invalid Payam placeholders', async () => {
    await app();
    const { saveSmsTemplate, getEnabledSmsTemplate } = await import('../src/modules/sms/templates.js');
    await expect(saveSmsTemplate({provider:'payam_resan', eventCode:'ticket_closed', bodyId:'ticketClose', patternText:'تیکت {1} {3}', enabled:true}, actor)).rejects.toThrow();
    await saveSmsTemplate({provider:'payam_resan', eventCode:'ticket_closed', bodyId:'ticketClose', patternText:'تیکت {1} {2}', enabled:true}, actor);
    expect((await getEnabledSmsTemplate('ticket_closed','payam_resan'))?.bodyId).toBe('ticketClose');
    expect(await getEnabledSmsTemplate('ticket_closed','melipayamak')).toBeNull();
    await saveSmsTemplate({provider:'payam_resan', eventCode:'ticket_closed', bodyId:'ticketClose', patternText:'تیکت {1} {2}', enabled:false}, actor);
    expect(await getEnabledSmsTemplate('ticket_closed','payam_resan')).toBeNull();
  });

  it('refuses to choose between multiple sender lines automatically', async () => {
    await configure();
    const fetchMock = vi.fn(async () => response({ credit: 1, availableSenders: [3000505, 3000606] }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendNotificationSms('09121234567', ['test'], 'payam-multi-sender');
    expect(result.errorCode).toBe('sender_required');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
