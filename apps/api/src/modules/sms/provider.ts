/**
 * SMS provider abstraction.
 *
 * The default provider is MeliPayamak (ملی پیامک). Two documented transports
 * are supported, both kept behind the same interface so a second provider can
 * be added later without touching business code:
 *
 *  1. Panel web service (`rest.payamak-panel.com`)
 *     POST {base}/SendSMS/BaseServiceNumber   username, password, text, to, bodyId
 *     POST {base}/SendSMS/SendSMS             username, password, to, from, text, isFlash
 *     POST {base}/SendSMS/GetCredit           username, password
 *     `password` may be the panel API key (Developers → web service settings).
 *
 *  2. Console REST API (`console.melipayamak.com`)
 *     POST {base}/api/send/shared/{token}     {"bodyId": n, "to": "09...", "args": ["12345"]}
 *     The token is part of the URL path, so it is never logged.
 *
 * Sources verified on 2026-10-24:
 *   https://www.melipayamak.com/api/            (web service overview)
 *   https://www.melipayamak.com/api/sendotp/    (SendOtp + return codes)
 *   https://www.melipayamak.com/blog/posts/send-sms-by-api-key/
 *   https://www.melipayamak.com/blog/posts/melipayamak-console/ (console REST)
 * If the provider changes its endpoint the operator can override `sms.base_url`
 * from the admin panel without a code change.
 */
import { getBool, getNumber, getSecret, getString } from '../settings/service.js';
import { createOtpCode } from '../auth/otp-code.js';
import { one, q, run, nowIso } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { tehranNow } from '../../lib/tehran-time.js';
import { toAsciiDigits } from '../../lib/text.js';
import { getEnabledSmsTemplate, listSmsTemplates, smsTestEvent, type SmsEvent, type SmsTemplateProvider } from './templates.js';
import { PayamResanService, type PayamResult, type PayamSendReceipt } from './payam-resan.js';

export interface SmsResult {
  ok: boolean;
  messageId?: string;
  error?: string;
  errorCode?: string;
  provider: string;
  channel?: 'sms' | 'voice';
}

export interface SmsConfig {
  provider: string;
  authMode: 'credentials' | 'apikey' | 'console';
  username: string;
  password: string;
  apiKey: string;
  senderLine: string;
  baseUrl: string;
}

export async function smsConfig(): Promise<SmsConfig> {
  return {
    provider: await getString('sms.provider'),
    authMode: (await getString('sms.auth_mode')) as SmsConfig['authMode'],
    username: (await getSecret('sms.username')).trim(),
    password: await getSecret('sms.password'),
    apiKey: await getSecret('sms.api_key'),
    senderLine: (await getString('sms.sender_line')).trim(),
    baseUrl: (await getString('sms.base_url')).replace(/\/+$/, '') || 'https://rest.payamak-panel.com/api',
  };
}

/** Persian/Arabic digits (the panel displays keys with Persian digits) → ASCII. Same map as `lib/text.ts`. */
export function normalizeDigits(value: string): string {
  return toAsciiDigits(value);
}

export function normalizeMobile(input: string): string {
  let m = normalizeDigits(String(input ?? '')).replace(/[^\d+]/g, '');
  if (m.startsWith('+98')) m = `0${m.slice(3)}`;
  else if (m.startsWith('0098')) m = `0${m.slice(4)}`;
  else if (m.startsWith('98') && m.length === 12) m = `0${m.slice(2)}`;
  else if (/^9\d{9}$/.test(m)) m = `0${m}`;
  return m;
}

export function isValidMobile(input: string): boolean {
  return /^09\d{9}$/.test(normalizeMobile(input));
}

export function maskMobile(mobile: string): string {
  const m = normalizeMobile(mobile);
  return m.length === 11 ? `${m.slice(0, 4)}***${m.slice(-3)}` : '***';
}

/* ----------------------------- error mapping ------------------------------ */

/** Return codes documented for the MeliPayamak web service. */
const PANEL_CODES: Record<string, string> = {
  '0': 'نام کاربری یا رمز عبور اشتباه است.',
  '1': 'درخواست معتبر نیست.',
  '2': 'اعتبار حساب پیامکی کافی نیست.',
  '3': 'محدودیت ارسال روزانه سرویس‌دهنده.',
  '4': 'محدودیت حجم ارسال.',
  '5': 'شماره فرستنده معتبر نیست.',
  '6': 'سامانه پیامک در حال بروزرسانی است.',
  '7': 'متن پیامک شامل کلمه فیلترشده است.',
  '9': 'ارسال از خطوط عمومی از طریق وب‌سرویس مجاز نیست.',
  '10': 'شماره گیرنده در لیست سیاه مخابرات است.',
  '108': 'IP سرور برای استفاده از وب‌سرویس مجاز نشده است.',
  '109': 'استفاده از کلید API به‌جای رمز عبور الزامی است.',
  '110': 'دسترسی وب‌سرویس برای این حساب فعال نیست.',
  '111': 'IP درخواست‌کننده نامعتبر است.',
  '-111': 'IP درخواست‌کننده نامعتبر است.',
  '-110': 'استفاده از کلید API به‌جای رمز عبور لازم است.',
  '-109': 'IP سرور باید در پنل ملی پیامک مجاز شود.',
  '-108': 'IP به دلیل درخواست‌های ناموفق موقتاً مسدود شده است.',
  '-10': 'متغیرهای پیامک نمی‌توانند شامل پیوند باشند.',
  '-7': 'شماره فرستنده برای ارسال معتبر نیست.',
  '-6': 'خطای داخلی سرویس‌دهنده پیامک.',
  '-5': 'متغیرهای ارسالی با الگوی تأییدشده مطابقت ندارند.',
  '-4': 'شناسه الگوی پیامک معتبر یا تأییدشده نیست.',
  '-3': 'خط ارسال در حساب سرویس‌دهنده تعریف نشده است.',
  '-2': 'در هر درخواست فقط یک شماره گیرنده مجاز است.',
  '-1': 'دسترسی به وب‌سرویس پیامک فعال نیست.',
  '11': 'پیامک توسط سرویس‌دهنده ارسال نشد.',
  '12': 'مدارک حساب سرویس‌دهنده کامل نیست.',
  '14': 'متن پیامک شامل پیوند است.',
  '16': 'شماره گیرنده پیدا نشد.',
  '17': 'متن پیامک خالی است.',
  '18': 'شماره گیرنده معتبر نیست.',
  '19': 'محدودیت زمانی ارسال سرویس‌دهنده اعمال شده است.',
  '35': 'شماره گیرنده در فهرست سیاه مخابرات است.',
};

function panelError(value: unknown): { message: string; code: string } {
  const raw = String(value ?? '');
  const code = /^-?\d{1,6}$/.test(raw) ? raw : '';
  return { message: PANEL_CODES[code] ?? `خطای نامشخص سرویس پیامک (کد ${code || '؟'})`, code };
}

/** The official REST API returns a plain-text numeric RecId/error code. */
function parsePanelSendResult(res: { ok: boolean; status: number; json: any; text: string }): SmsResult {
  if (!res.ok) {
    return { ok: false, error: `پاسخ نامعتبر از سرویس پیامک (HTTP ${res.status}).`, errorCode: `http_${res.status}`, provider: 'melipayamak' };
  }
  const payload = res.json && typeof res.json === 'object' ? res.json : null;
  const value = payload
    ? payload.Value ?? payload.value ?? payload.ReturnValue ?? payload.returnValue
    : typeof res.json === 'string' || typeof res.json === 'number' ? res.json : res.text.trim();
  const messageId = String(value ?? '').trim().replace(/^\"|\"$/g, '');
  const legacyStatus = payload?.RetStatus ?? payload?.retStatus;
  if (/^\d{16,}$/.test(messageId) || (String(legacyStatus) === '1' && /^\d+$/.test(messageId) && messageId !== '0')) {
    return { ok: true, messageId, provider: 'melipayamak' };
  }
  if (messageId) {
    const err = panelError(messageId);
    return { ok: false, error: err.message, errorCode: err.code, provider: 'melipayamak' };
  }
  return { ok: false, error: `پاسخ نامعتبر از سرویس پیامک (HTTP ${res.status}).`, errorCode: 'bad_response', provider: 'melipayamak' };
}

/* -------------------------------- transport ------------------------------- */

async function postForm(url: string, data: Record<string, string>, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; json: any; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8', accept: 'application/json' },
      body: new URLSearchParams(data).toString(),
      signal: controller.signal,
      redirect: 'error',
    });
    const text = (await res.text()).slice(0, 8192);
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* non-json response */ }
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(url: string, body: unknown, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; json: any; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });
    const text = (await res.text()).slice(0, 8192);
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------- providers ------------------------------- */

interface SendPatternInput {
  to: string;
  bodyId: string;
  args: string[];
  text?: string;
}

interface SendSimpleInput {
  to: string;
  text: string;
}

export interface SmsProvider {
  name: string;
  configured(): boolean;
  sendPattern(input: SendPatternInput): Promise<SmsResult>;
  sendSimple(input: SendSimpleInput): Promise<SmsResult>;
  ping(): Promise<{ ok: boolean; message: string; detail?: string }>;
  sendOtp?(to: string, code: string, allowVoiceFallback?: boolean): Promise<SmsResult>;
  sendVoiceOtp?(to: string, code: string): Promise<SmsResult>;
}

function melipayamakPanel(cfg: SmsConfig): SmsProvider {
  const credential = cfg.authMode === 'apikey' ? normalizeDigits(cfg.apiKey) : cfg.password;
  const username = normalizeDigits(cfg.username);
  return {
    name: 'melipayamak-panel',
    configured: () => Boolean(username && credential),
    async sendPattern({ to, bodyId, args, text }) {
      const payload = {
        username,
        password: credential,
        text: text ?? args.join(';'),
        to: normalizeMobile(to),
        bodyId: normalizeDigits(String(bodyId)),
      };
      try {
        const res = await postForm(`${cfg.baseUrl}/SendSMS/BaseServiceNumber`, payload);
        return parsePanelSendResult(res);
      } catch (e: any) {
        return { ok: false, error: e?.name === 'AbortError' ? 'زمان پاسخ سرویس پیامک به پایان رسید.' : 'ارتباط با سرویس پیامک برقرار نشد.', errorCode: 'network', provider: 'melipayamak' };
      }
    },
    async sendSimple({ to, text }) {
      const payload = {
        username,
        password: credential,
        to: normalizeMobile(to),
        from: normalizeDigits(cfg.senderLine),
        text,
        isflash: 'false',
      };
      try {
        const res = await postForm(`${cfg.baseUrl}/SendSMS/SendSMS`, payload);
        return parsePanelSendResult(res);
      } catch (e: any) {
        return { ok: false, error: e?.name === 'AbortError' ? 'زمان پاسخ سرویس پیامک به پایان رسید.' : 'ارتباط با سرویس پیامک برقرار نشد.', errorCode: 'network', provider: 'melipayamak' };
      }
    },
    async ping() {
      if (!username || !credential) return { ok: false, message: 'نام کاربری یا کلید/رمز ملی پیامک وارد نشده است.' };
      try {
        const res = await postForm(`${cfg.baseUrl}/SendSMS/GetCredit`, { username, password: credential });
        const value = res.json?.Value ?? res.json?.value;
        if (res.json && typeof value === 'number' && Number.isFinite(value) && (res.json.RetStatus === 1 || res.json.retStatus === 1 || typeof value === 'number')) {
          return { ok: true, message: 'اتصال به ملی پیامک برقرار است.', detail: `اعتبار حساب: ${value} پیامک` };
        }
        const err = panelError(value);
        return { ok: false, message: err.message, detail: `کد پاسخ: ${err.code || '؟'}` };
      } catch {
        return { ok: false, message: 'ارتباط شبکه‌ای با ملی پیامک برقرار نشد.' };
      }
    },
  };
}

function melipayamakConsole(cfg: SmsConfig): SmsProvider {
  const token = (cfg.apiKey || cfg.password).trim();
  const base = cfg.baseUrl.includes('console.melipayamak.com')
    ? cfg.baseUrl.replace(/\/api$/, '')
    : 'https://console.melipayamak.com';
  const url = (path: string) => `${base}/api/send/${path}/${encodeURIComponent(token)}`;

  const parse = (res: { ok: boolean; status: number; json: any }): SmsResult => {
    const recId = res.json?.recId ?? res.json?.id ?? res.json?.messageId;
    if (res.ok && recId !== undefined && recId !== null) {
      return { ok: true, messageId: String(recId), provider: 'melipayamak-console' };
    }
    return { ok: false, error: `درخواست سرویس پیامک رد شد (HTTP ${res.status}).`, errorCode: String(res.status), provider: 'melipayamak-console' };
  };

  return {
    name: 'melipayamak-console',
    configured: () => Boolean(token),
    async sendPattern({ to, bodyId, args }) {
      try {
        return parse(await postJson(url('shared'), { bodyId: Number(bodyId), to: normalizeMobile(to), args }));
      } catch {
        return { ok: false, error: 'ارتباط با کنسول ملی پیامک برقرار نشد.', errorCode: 'network', provider: 'melipayamak-console' };
      }
    },
    async sendSimple({ to, text }) {
      try {
        return parse(await postJson(url('simple'), { to: normalizeMobile(to), text }));
      } catch {
        return { ok: false, error: 'ارتباط با کنسول ملی پیامک برقرار نشد.', errorCode: 'network', provider: 'melipayamak-console' };
      }
    },
    async ping() {
      if (!token) return { ok: false, message: 'کلید API کنسول ملی پیامک وارد نشده است.' };
      // The console has no documented "ping"; sending is the only verification.
      return { ok: true, message: 'کلید API تنظیم شده است؛ برای بررسی واقعی از «ارسال پیامک آزمایشی» استفاده کنید.' };
    },
  };
}

/** Development provider — writes messages to the server log instead of sending. */
function consoleProvider(): SmsProvider {
  if(process.env.NODE_ENV==='production') throw new Error('Development SMS transport is forbidden in production');
  const logSend = (to: string, text: string) => {
    console.log(`[sms:dev] to=${maskMobile(to)} body=[redacted]`);
    return { ok: true, messageId: `dev_${Date.now()}`, provider: 'console' } as SmsResult;
  };
  return {
    name: 'console',
    configured: () => true,
    async sendPattern({ to, args, text }) { return logSend(to, text ?? args.join(';')); },
    async sendSimple({ to, text }) { return logSend(to, text); },
    async ping() { return { ok: true, message: 'ارائه‌دهنده شبیه‌ساز فعال است؛ پیامک واقعی ارسال نمی‌شود.' }; },
  };
}

function payamResanProvider(key: string, senderSetting: string, voiceFallback: boolean): SmsProvider {
  const service = new PayamResanService(key);
  const destination = (to: string) => Number(normalizeMobile(to).slice(1));
  const convert = (result: PayamResult<PayamSendReceipt[]>): SmsResult => {
    if (!result.ok) return { ok: false, provider: 'payam_resan', error: result.error, errorCode: result.code };
    const receipt = Array.isArray(result.result) ? result.result[0] : undefined;
    if (!receipt || typeof receipt.id !== 'string' || !receipt.id) return { ok: false, provider: 'payam_resan', errorCode: 'bad_response', error: 'شناسه پذیرش پیامک در پاسخ وجود ندارد.' };
    return { ok: true, provider: 'payam_resan', messageId: receipt.id };
  };
  const sendText = async (to: string, text: string): Promise<SmsResult> => {
    let sender = normalizeDigits(senderSetting.trim());
    if (!sender) {
      const info = await service.getAccountInfo();
      if (!info.ok) return { ok: false, provider: 'payam_resan', error: info.error, errorCode: info.code };
      const lines = info.result?.availableSenders;
      if (!Array.isArray(lines) || lines.length !== 1) return { ok: false, provider: 'payam_resan', errorCode: 'sender_required', error: 'برای ارسال اعلان، یک خط مجاز پیام‌رسان در تنظیمات انتخاب کنید.' };
      sender = String(lines[0]);
    }
    if (!/^\d+$/.test(sender) || !Number.isSafeInteger(Number(sender))) return { ok: false, provider: 'payam_resan', errorCode: 'invalid_sender', error: 'شماره خط پیام‌رسان معتبر نیست.' };
    return convert(await service.sendSms(Number(sender), destination(to), text));
  };
  return {
    name: 'payam_resan', configured: () => Boolean(key.trim()),
    async sendOtp(to, code, allowVoiceFallback = true) {
      if (!/^\d{4,8}$/.test(code)) return { ok: false, provider: 'payam_resan', errorCode: 'invalid_code', error: 'کد تأیید معتبر نیست.' };
      const sms = await service.sendOtp(destination(to), code);
      if (!sms.ok && sms.definitive && voiceFallback && allowVoiceFallback) return { ...convert(await service.sendVoiceOtp(destination(to), code)), channel: 'voice' };
      if (sms.ok) return { ...convert(sms), channel: 'sms' };
      return convert(sms);
    },
    async sendVoiceOtp(to, code) {
      if (!/^\d{4,8}$/.test(code)) return { ok: false, provider: 'payam_resan', errorCode: 'invalid_code', error: 'کد تأیید معتبر نیست.' };
      return { ...convert(await service.sendVoiceOtp(destination(to), code)), channel: 'voice' };
    },
    async sendSimple({ to, text }) { return sendText(to, text); },
    async sendPattern({ to, args, text }) { return sendText(to, text ?? args.join(' — ')); },
    async ping() {
      const result = await service.getAccountInfo();
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: 'اتصال پیام‌رسان برقرار است.', detail: `تعداد خطوط مجاز: ${Array.isArray(result.result.availableSenders) ? result.result.availableSenders.length : 0}` };
    },
  };
}

export async function getProvider(): Promise<SmsProvider> {
  const cfg = await smsConfig();
  if (cfg.provider === 'console') return consoleProvider();
  if (cfg.provider === 'payam_resan') return payamResanProvider(await getSecret('sms.payam_resan_api_key'), await getString('sms.payam_resan_sender'), await getBool('sms.payam_resan_voice_fallback'));
  if (cfg.provider !== 'melipayamak') throw new Error('Unknown SMS provider');
  if (cfg.authMode === 'console') return melipayamakConsole(cfg);
  return melipayamakPanel(cfg);
}

/* ------------------------------ logging helper ---------------------------- */

/**
 * Start of the office's current calendar day (Asia/Tehran), as a UTC instant.
 *
 * The daily ceiling is an operator-facing number ("۵۰۰ پیامک در روز"), so
 * "day" must mean the office's day. A UTC boundary would reset the counter at
 * 03:30 in Tehran, which is nobody's idea of a new day. Iran has had no DST
 * since 2022, so the +03:30 offset is fixed.
 */
export function tehranDayStart(now = new Date()): string {
  const { date } = tehranNow(now);
  return new Date(`${date}T00:00:00+03:30`).toISOString();
}

async function logSms(input: {
  mobile: string; purpose?: string; provider: string; templateCode?: string;
  body?: string; status: 'pending' | 'sent' | 'failed' | 'skipped'; messageId?: string; error?: string; idempotencyKey?: string;
}) {
  const keepBody = await getBool('sms.log_body');
  await run(
    `INSERT INTO sms_logs (id, mobile, purpose, provider, template_code, body, status, provider_message_id, error, created_at, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id('sms'), normalizeMobile(input.mobile), input.purpose ?? null, input.provider,
      input.templateCode ?? null, keepBody ? input.body ?? null : null, input.status,
      input.messageId ?? null, await scrubSmsError(input.error) ?? null, nowIso(), input.idempotencyKey ?? null,
    ],
  );
}

/** Today's outbound SMS count — guards the platform-wide daily ceiling. */
async function sentToday(): Promise<number> {
  const row = await one<{ c: number }>(
    'SELECT COUNT(*) AS c FROM sms_logs WHERE status = ? AND created_at >= ?',
    ['sent', tehranDayStart()],
  );
  return Number(row?.c ?? 0);
}

/** True once the office has used up `sms.daily_limit` for the current day. */
async function dailyLimitReached(): Promise<boolean> {
  return (await sentToday()) >= (await getNumber('sms.daily_limit'));
}

const DAILY_LIMIT_ERROR = 'سقف ارسال پیامک روزانه سامانه تکمیل شده است.';
const NOT_CONFIGURED_ERROR = 'اعتبارنامه سرویس پیامک تنظیم نشده است.';
const PROVIDER_ERROR = 'پیکربندی یا اتصال ارائه‌دهنده پیامک نامعتبر است.';

/**
 * Resolve the configured provider without throwing.
 *
 * `getProvider()` throws for the development simulator under production; a
 * request for a login code must then become a clean "sending failed" answer,
 * never a 500 from the auth route.
 */
async function resolveProvider(): Promise<SmsProvider | null> {
  try { return await getProvider(); } catch { return null; }
}

/**
 * The two checks every outbound message shares, in the order an operator would
 * want them diagnosed: is there a usable provider, and does it hold credentials.
 * `failure` is set when the message must not go out.
 */
async function readyProvider(): Promise<{ provider: SmsProvider | null; failure?: SmsResult }> {
  const provider = await resolveProvider();
  if (!provider) return { provider: null, failure: { ok: false, error: PROVIDER_ERROR, errorCode: 'provider_error', provider: 'none' } };
  if (!provider.configured()) return { provider: null, failure: { ok: false, error: NOT_CONFIGURED_ERROR, errorCode: 'not_configured', provider: provider.name } };
  return { provider };
}

/** One provider call; a thrown transport error becomes a result row, never an exception in the business flow. */
async function attemptSend(provider: SmsProvider, send: () => Promise<SmsResult>): Promise<SmsResult> {
  try {
    return await send();
  } catch {
    return { ok: false, error: 'ارتباط با سرویس پیامک برقرار نشد.', errorCode: 'network', provider: provider.name };
  }
}

/**
 * The one definition of "SMS is connected" for dashboards and health views:
 * the master switch is on AND a real provider holds credentials. A panel that
 * is switched on with no API key is not "connected" — that is exactly the
 * state an operator most needs to see flagged, not a green «متصل».
 */
export async function smsReady(): Promise<boolean> {
  if (!(await getBool('sms.enabled'))) return false;
  return Boolean((await readyProvider()).provider);
}

/* --------------------------------- facade --------------------------------- */

export async function sendOtpSms(
  mobile: string,
  code: string,
  purpose = 'login',
  options: { allowVoiceFallback?: boolean; channel?: 'sms' | 'voice' } = {},
): Promise<SmsResult> {
  const enabled = await getBool('sms.enabled');
  if (!enabled) {
    await logSms({ mobile, purpose, provider: 'disabled', status: 'skipped', error: 'ارسال پیامک غیرفعال است.' });
    return { ok: false, error: 'ارسال پیامک در تنظیمات سامانه غیرفعال است.', errorCode: 'disabled', provider: 'none' };
  }
  if (!isValidMobile(mobile)) {
    return { ok: false, error: 'شماره موبایل معتبر نیست.', errorCode: 'invalid_mobile', provider: 'none' };
  }
  if (await dailyLimitReached()) {
    await logSms({ mobile, purpose, provider: 'limit', status: 'skipped', error: 'سقف ارسال روزانه' });
    return { ok: false, error: DAILY_LIMIT_ERROR, errorCode: 'daily_limit', provider: 'none' };
  }

  const templateId = await getString('sms.otp_template_id');
  const paramName = await getString('sms.otp_param_name') || '0';
  const templateBody = await getString('sms.otp_template_body');

  let result: SmsResult;
  const { provider, failure } = await readyProvider();
  if (!provider) {
    result = failure!;
  } else if (options.channel === 'voice') {
    result = provider.sendVoiceOtp
      ? await attemptSend(provider, () => provider.sendVoiceOtp!(mobile, code))
      : { ok: false, error: 'ارسال کد از طریق تماس صوتی توسط سرویس پیامک پشتیبانی نمی‌شود.', errorCode: 'voice_unsupported', provider: provider.name, channel: 'voice' };
  } else if (provider.sendOtp) {
    result = await attemptSend(provider, () => provider.sendOtp!(mobile, code, options.allowVoiceFallback));
  } else if (templateId) {
    // Approved pattern (پترن). Only the parameter values are sent.
    result = await attemptSend(provider, () => provider.sendPattern({ to: mobile, bodyId: templateId, args: [code] }));
  } else {
    const text = (templateBody || 'کد ورود شما {0} است').replace(/\{0\}|\{code\}/g, code);
    result = await attemptSend(provider, () => provider.sendSimple({ to: mobile, text }));
  }
  result.error = (await scrubSmsError(result.error))?.split(code).join('[redacted]');

  await logSms({
    mobile, purpose, provider: result.provider, templateCode: templateId || undefined,
    body: `code:${code.length}digits${templateId ? '' : ` / ${paramName}`}`,
    status: result.ok ? 'sent' : 'failed', messageId: result.messageId, error: result.error,
  });
  return result;
}

/**
 * Strip every credential this integration could echo before an error text is
 * stored in `sms_logs` or handed to a client. Providers do repeat the rejected
 * key in their error bodies; a leaked key in a log table outlives the rotation
 * that fixes it. Covers the legacy env vars and the settings-store secrets.
 */
async function scrubSmsError(error: string | undefined): Promise<string | undefined> {
  if (!error) return undefined;
  let safe = error;
  const cfg = await smsConfig().catch(() => null);
  for (const value of [process.env.APP_ENCRYPTION_KEY, process.env.SMS_API_KEY, process.env.SMS_PASSWORD, cfg?.password, cfg?.apiKey, await getSecret('sms.payam_resan_api_key').catch(() => '')]) {
    if (value && value.length >= 4) safe = safe.split(value).join('[redacted]');
  }
  return safe.slice(0, 400);
}

/** Send a configured approved pattern once for a durable event key. */
export async function sendEventNotificationSms(
  mobile: string,
  event: SmsEvent,
  idempotencyKey: string,
  options: { logPurpose?: string } = {},
): Promise<SmsResult> {
  const logPurpose = options.logPurpose ?? event.eventCode;
  if (!isValidMobile(mobile)) return { ok: false, error: 'شماره موبایل معتبر نیست.', errorCode: 'invalid_mobile', provider: 'none' };
  if (!(await getBool('sms.enabled')) || !(await getBool('sms.notify_enabled'))) {
    return { ok: false, error: 'پیامک اعلان غیرفعال است.', errorCode: 'disabled', provider: 'none' };
  }
  const isPayamResan = (await getString('sms.provider')) === 'payam_resan';
  const template = await getEnabledSmsTemplate(event.eventCode, isPayamResan ? 'payam_resan' : 'melipayamak');
  if (!template) {
    await logSms({ mobile, purpose: logPurpose, provider: 'none', status: 'skipped', error: 'الگوی فعال و معتبر برای این رویداد تعریف نشده است.' });
    return { ok: false, error: 'الگوی فعال و معتبر برای این رویداد تعریف نشده است.', errorCode: 'template_unavailable', provider: 'none' };
  }
  const names = [...template.variables];
  if (Object.keys(event.variables).sort().join('|') !== [...names].sort().join('|')) {
    await logSms({ mobile, purpose: logPurpose, templateCode: template.bodyId, provider: 'none', status: 'skipped', error: 'متغیرهای رویداد با قرارداد الگو سازگار نیستند.' });
    return { ok: false, error: 'متغیرهای پیامک کامل نیستند.', errorCode: 'invalid_variables', provider: 'none' };
  }
  const variables = event.variables as Record<string, string>;
  const args = names.map((name) => String(variables[name]).slice(0, 120));
  if (!idempotencyKey || idempotencyKey.length > 180) {
    return { ok: false, error: 'کلید یکتای ارسال معتبر نیست.', errorCode: 'invalid_idempotency_key', provider: 'none' };
  }
  if (await dailyLimitReached()) {
    await logSms({ mobile, purpose: logPurpose, provider: 'limit', status: 'skipped', error: 'سقف ارسال روزانه' });
    return { ok: false, error: DAILY_LIMIT_ERROR, errorCode: 'daily_limit', provider: 'none' };
  }

  const logId = id('sms');
  const timestamp = nowIso();
  const claim = await run(
    `INSERT INTO sms_logs (id, mobile, purpose, provider, template_code, body, status, created_at, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`,
    [logId, normalizeMobile(mobile), logPurpose, 'pending', template.bodyId, `event:${event.eventCode}; params:${args.length}`, timestamp, idempotencyKey],
  );
  if (!claim.changes) return { ok: false, error: 'این رویداد قبلاً برای این گیرنده پردازش شده است.', errorCode: 'duplicate', provider: 'deduplicated' };

  const { provider, failure } = await readyProvider();
  let result: SmsResult;
  if (provider && isPayamResan) {
    const service = new PayamResanService(await getSecret('sms.payam_resan_api_key'));
    const response = await service.sendTokenSingle(template.bodyId, Number(normalizeMobile(mobile).slice(1)), args);
    if (!response.ok) result = { ok: false, provider: 'payam_resan', error: response.error, errorCode: response.code };
    else {
      const receipt = Array.isArray(response.result) ? response.result[0] : undefined;
      result = receipt && typeof receipt.id === 'string' && receipt.id
        ? { ok: true, provider: 'payam_resan', messageId: receipt.id }
        : { ok: false, provider: 'payam_resan', errorCode: 'bad_response', error: 'شناسه پذیرش پیامک در پاسخ وجود ندارد.' };
    }
  } else result = provider ? await attemptSend(provider, () => provider.sendPattern({ to: mobile, bodyId: template.bodyId, args })) : failure!;
  const safeError = await scrubSmsError(result.error);
  const loggedError = safeError
    ? `${safeError}${result.errorCode ? ` (کد ${result.errorCode})` : ''}`
    : result.errorCode ? `کد خطا: ${result.errorCode}` : null;
  await run(
    'UPDATE sms_logs SET provider=?, status=?, provider_message_id=?, error=? WHERE id=? AND status=\'pending\'',
    [result.provider, result.ok ? 'sent' : 'failed', result.messageId ?? null, loggedError, logId],
  );
  return { ...result, error: safeError };
}

export interface TemplateTestItemResult {
  eventCode: string;
  title: string;
  recipientType: 'customer' | 'staff';
  ok: boolean;
  error?: string;
  errorCode?: string;
  messageId?: string;
}
export interface TemplateTestSuiteResult {
  ok: boolean;
  error?: string;
  errorCode?: string;
  provider: string;
  total: number;
  sent: number;
  failed: number;
  items: TemplateTestItemResult[];
  checkedAt: string;
}

/**
 * Send one test SMS per ACTIVE template to an explicit destination, using the
 * exact production path (same gates, same approved pattern, same provider
 * call) with deterministic fake variables — so an operator who just approved
 * every pattern can prove the whole surface in one click, for customer and
 * staff events alike. Disabled or not-yet-configured templates are skipped;
 * each send logs with purpose `template-test` so tests never pollute the
 * per-event delivery stats.
 */
export async function sendTemplateTestSuite(mobile: string): Promise<TemplateTestSuiteResult> {
  const checkedAt = nowIso();
  const empty = (error: string, errorCode: string, provider: string): TemplateTestSuiteResult =>
    ({ ok: false, error, errorCode, provider, total: 0, sent: 0, failed: 0, items: [], checkedAt });
  if (!isValidMobile(mobile)) return empty('شماره موبایل معتبر نیست.', 'invalid_mobile', 'none');
  if (!(await getBool('sms.enabled')) || !(await getBool('sms.notify_enabled'))) {
    return empty('پیامک اعلان غیرفعال است؛ ابتدا آن را روشن کنید.', 'disabled', 'none');
  }
  if (await dailyLimitReached()) {
    return empty(DAILY_LIMIT_ERROR, 'daily_limit', 'none');
  }
  const activeProvider: SmsTemplateProvider = (await getString('sms.provider')) === 'payam_resan' ? 'payam_resan' : 'melipayamak';
  const templates = (await listSmsTemplates(activeProvider))
    .filter((template) => template.enabled && template.validationStatus === 'configured' && template.bodyId);
  if (!templates.length) {
    return empty('الگوی فعال و معتبری برای ارسال تست وجود ندارد؛ ابتدا الگو را ذخیره و رویداد را روشن کنید.', 'no_templates', activeProvider);
  }

  const items: TemplateTestItemResult[] = [];
  const stamp = Date.now();
  for (const [index, template] of templates.entries()) {
    const result = await sendEventNotificationSms(
      mobile,
      smsTestEvent(template.eventCode)!,
      `template-test:${template.eventCode}:${stamp}:${index}`,
      { logPurpose: 'template-test' },
    );
    items.push({
      eventCode: template.eventCode,
      title: template.title,
      recipientType: template.recipientType,
      ok: result.ok,
      error: result.ok ? undefined : result.error,
      errorCode: result.ok ? undefined : result.errorCode,
      messageId: result.messageId,
    });
  }
  const sent = items.filter((item) => item.ok).length;
  return {
    ok: sent > 0,
    provider: activeProvider,
    total: templates.length,
    sent,
    failed: templates.length - sent,
    items,
    checkedAt,
  };
}


/**
 * Send one notification SMS from a pattern.
 *
 * Carries the same gates as the other two paths — valid recipient, the two
 * master switches, the platform-wide daily ceiling, credentials present — so
 * "the office sends at most N texts a day" holds for the Guard alerts and the
 * push-fallback sweeper too, not only for OTPs and customer events.
 *
 * `templateIdOverride` lets a *different* pattern carry a different kind of
 * message. The push-fallback escalation uses it: the notice is arbitrary office
 * text, so it needs a pattern with exactly one variable, which is almost never
 * the pattern configured for "your PIN is {code}" — reusing that one would send
 * a customer's case update through a login template and fail at the provider.
 */
export async function sendNotificationSms(
  mobile: string,
  params: string[],
  purpose = 'notification',
  templateIdOverride = '',
): Promise<SmsResult> {
  if (!isValidMobile(mobile)) {
    return { ok: false, error: 'شماره موبایل معتبر نیست.', errorCode: 'invalid_mobile', provider: 'none' };
  }
  if (!(await getBool('sms.enabled')) || !(await getBool('sms.notify_enabled'))) {
    return { ok: false, error: 'پیامک اعلان غیرفعال است.', errorCode: 'disabled', provider: 'none' };
  }
  const templateId = templateIdOverride.trim() || await getString('sms.notify_template_id');
  if (!templateId && (await getString('sms.provider')) !== 'payam_resan') {
    return { ok: false, error: 'الگوی اعلان در تنظیمات تعریف نشده است.', errorCode: 'no_template_pin', provider: 'none' };
  }
  if (await dailyLimitReached()) {
    await logSms({ mobile, purpose, provider: 'limit', status: 'skipped', error: 'سقف ارسال روزانه' });
    return { ok: false, error: DAILY_LIMIT_ERROR, errorCode: 'daily_limit', provider: 'none' };
  }
  const { provider, failure } = await readyProvider();
  const result = provider
    ? await attemptSend(provider, () => provider.sendPattern({ to: mobile, bodyId: templateId, args: params }))
    : failure!;
  result.error = await scrubSmsError(result.error);
  await logSms({
    mobile, purpose, provider: result.provider, templateCode: templateId,
    status: result.ok ? 'sent' : 'failed', messageId: result.messageId, error: result.error,
  });
  return result;
}

/**
 * Settings-panel actions: connection test and real test message.
 *
 * The test message rides the OTP path on purpose — the login code is the one
 * text the office cannot work without, so that is the path worth proving. It
 * therefore honours the same switches and the daily ceiling as a real login.
 */
export async function testConnection(): Promise<{ ok: boolean; message: string; detail?: string; checkedAt: string }> {
  const provider = await resolveProvider();
  if (!provider) {
    return { ok: false, message: PROVIDER_ERROR, detail: 'ارائه‌دهندهٔ انتخاب‌شده در این محیط در دسترس نیست.', checkedAt: nowIso() };
  }
  if (!provider.configured()) {
    return { ok: false, message: NOT_CONFIGURED_ERROR, checkedAt: nowIso() };
  }
  const result = await provider.ping().catch(() => ({ ok: false, message: 'بررسی اتصال ناموفق بود.' }));
  return { ...result, message: (await scrubSmsError(result.message)) ?? 'خطا', detail: await scrubSmsError('detail' in result ? result.detail : undefined), checkedAt: nowIso() };
}

export async function sendTestSms(mobile: string): Promise<SmsResult & { checkedAt: string }> {
  const { code } = await createOtpCode();
  const result = await sendOtpSms(mobile, code, 'test');
  return { ...result, checkedAt: nowIso() };
}

/** Explicit manager-initiated voice test. Never falls back or retries. */
export async function sendTestVoiceSms(mobile: string): Promise<SmsResult & { checkedAt: string }> {
  const checkedAt = nowIso();
  const fail = (error: string, errorCode: string): SmsResult & { checkedAt: string } =>
    ({ ok: false, provider: 'none', error, errorCode, checkedAt });
  if (!isValidMobile(mobile)) return fail('شماره موبایل معتبر نیست.', 'invalid_mobile');
  if (!(await getBool('sms.enabled'))) return fail('ارسال پیامک در تنظیمات سامانه غیرفعال است.', 'disabled');
  if (await dailyLimitReached()) {
    await logSms({ mobile, purpose: 'voice-test', provider: 'limit', status: 'skipped', error: DAILY_LIMIT_ERROR });
    return fail(DAILY_LIMIT_ERROR, 'daily_limit');
  }
  const { provider, failure } = await readyProvider();
  const { code } = await createOtpCode();
  let result: SmsResult;
  if (!provider) result = failure!;
  else if (!provider.sendVoiceOtp) result = { ok: false, provider: provider.name, errorCode: 'voice_unsupported', error: 'آزمایش تماس صوتی فقط برای پیام‌رسان پشتیبانی می‌شود.' };
  else result = await attemptSend(provider, () => provider.sendVoiceOtp!(mobile, code));
  result.error = (await scrubSmsError(result.error))?.split(code).join('[redacted]');
  await logSms({ mobile, purpose: 'voice-test', provider: result.provider, status: result.ok ? 'sent' : 'failed', messageId: result.messageId, error: result.error });
  return { ...result, checkedAt };
}

/** Recent sends for the admin panel. Recipients are masked; the full number stays in the database. */
export async function smsLogs(limit = 100) {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(Number(limit)) || 100));
  const rows = await one<{ c: number }>('SELECT COUNT(*) AS c FROM sms_logs');
  const items = await q<any>(
    'SELECT id, mobile, purpose, provider, template_code, status, provider_message_id, error, created_at FROM sms_logs ORDER BY created_at DESC LIMIT ?',
    [safeLimit],
  );
  return {
    total: Number(rows?.c ?? 0),
    items: items.map((item) => ({ ...item, mobile: maskMobile(String(item.mobile ?? '')) })),
  };
}

/** Free-text promotional campaign; never uses an OTP or service-line pattern. */
export async function sendCampaignSms(mobile: string, text: string): Promise<SmsResult & { notAttempted?: boolean }> {
  if (!isValidMobile(mobile)) return {ok:false, provider:'none', error:'شماره معتبر نیست.', errorCode:'invalid_mobile', notAttempted:true};
  if (!(await getBool('sms.enabled'))) return {ok:false, provider:'none', error:'پیامک غیرفعال است.', errorCode:'disabled', notAttempted:true};
  if (await dailyLimitReached()) return {ok:false, provider:'none', error:DAILY_LIMIT_ERROR, errorCode:'daily_limit', notAttempted:true};
  const {provider, failure} = await readyProvider();
  if (!provider) return {...failure!, notAttempted:true};
  const result = await attemptSend(provider, () => provider.sendSimple({to:mobile, text}));
  result.error = await scrubSmsError(result.error);
  // Do not write promotional text into per-recipient logs, regardless of the
  // ordinary SMS log-body setting. The campaign itself contains one copy.
  await logSms({mobile, purpose:'campaign', provider:result.provider, status:result.ok ? 'sent' : 'failed', messageId:result.messageId, error:result.error});
  return result;
}
