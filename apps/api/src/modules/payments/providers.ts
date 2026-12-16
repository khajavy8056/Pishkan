/**
 * Server-side payment provider adapters. Provider selection and credentials live
 * in the dedicated `payments` settings group. Providers never accept amounts or
 * return URLs from a browser; callers pass the server-created payment row.
 */
import crypto from 'node:crypto';
import { env } from '../../env.js';
import { isPublicHttpsUrl } from '../../lib/public-url.js';
import { badRequest, forbidden } from '../../http/errors.js';
import { getBool, getNumber, getSecret, getString } from '../settings/service.js';

export type ProviderCode = 'zarinpal' | 'zibal' | 'sandbox';
export type ClientPlatform = 'web' | 'android';

export class ProviderStartError extends Error {
  constructor(message: string, readonly safeToFailover: boolean, readonly code = 'provider_start_failed') {
    super(message);
    this.name = 'ProviderStartError';
  }
}

export interface ProviderConfig { code: ProviderCode; sandbox: boolean }
export interface StartInput {
  paymentId: string;
  amount: number;
  description: string;
  callbackUrl: string;
  clientPlatform: ClientPlatform;
}
export interface StartResult {
  paymentUrl: string;
  authority: string;
  provider: ProviderCode;
  sandbox: boolean;
}
export interface VerifyInput {
  paymentId: string;
  amount: number;
  authority: string;
  sandbox: boolean;
  params: Record<string, string>;
}
export interface VerifyResult {
  confirmed: boolean;
  reference?: string;
  code?: string;
  reason?: string;
}
export interface PaymentProvider {
  code: ProviderCode;
  label: string;
  sandboxCapable: boolean;
  start(input: StartInput): Promise<StartResult>;
  verify(input: VerifyInput): Promise<VerifyResult>;
}

const ZIBAL_BASE = 'https://gateway.zibal.ir';
const ZIBAL_ANDROID_REFERER = 'android-app://ir.takpishkhan.app';

function timeoutSignal(seconds: number) {
  return AbortSignal.timeout(Math.min(60, Math.max(5, seconds)) * 1000);
}

async function timeoutSeconds() {
  return getNumber('payments.timeout_seconds');
}

export function callbackBase(): string {
  return env.zarinpalCallbackBaseUrl || env.apiUrl;
}

async function configuredCallbackBase(): Promise<string> {
  return (await getString('payments.callback_base_url')) || callbackBase();
}

function sandboxSecret(): string {
  return env.encryptionKey || 'pishkan-sandbox-development-key';
}

/** Signed, expiring token handed to the internal checkout simulator. */
export function sandboxToken(paymentId: string, amount: number): string {
  const expires = Date.now() + 30 * 60_000;
  const payload = `${paymentId}.${amount}.${expires}`;
  const mac = crypto.createHmac('sha256', sandboxSecret()).update(payload).digest('base64url').slice(0, 32);
  return Buffer.from(`${payload}.${mac}`).toString('base64url');
}

export function verifySandboxToken(token: string, paymentId: string, amount: number): boolean {
  try {
    const [pid, amt, expires, mac] = Buffer.from(String(token), 'base64url').toString('utf8').split('.');
    if (!pid || !amt || !expires || !mac || pid !== paymentId || Number(amt) !== Number(amount) || Number(expires) < Date.now()) return false;
    const expected = crypto.createHmac('sha256', sandboxSecret()).update(`${pid}.${amt}.${expires}`).digest('base64url').slice(0, 32);
    const suppliedBuffer = Buffer.from(mac);
    const expectedBuffer = Buffer.from(expected);
    return suppliedBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
  } catch {
    return false;
  }
}

const sandboxProvider: PaymentProvider = {
  code: 'sandbox', label: 'شبیه‌ساز داخلی', sandboxCapable: true,
  async start(input) {
    if (env.isProd) throw forbidden('شبیه‌ساز درگاه در محیط عملیاتی غیرفعال است.');
    const token = sandboxToken(input.paymentId, input.amount);
    return {
      paymentUrl: `/api/payments/sandbox/${encodeURIComponent(input.paymentId)}?token=${encodeURIComponent(token)}`,
      authority: `SANDBOX-${input.paymentId.slice(-8)}`,
      provider: 'sandbox', sandbox: true,
    };
  },
  async verify(input) {
    if (env.isProd) throw forbidden('شبیه‌ساز درگاه در محیط عملیاتی غیرفعال است.');
    if (!verifySandboxToken(String(input.params.token ?? ''), input.paymentId, input.amount)) {
      return { confirmed: false, code: 'invalid_token', reason: 'توکن شبیه‌ساز معتبر نیست.' };
    }
    if (String(input.params.decision ?? '') !== 'paid') {
      return { confirmed: false, code: 'cancelled', reason: 'پرداخت در شبیه‌ساز لغو شد.' };
    }
    return { confirmed: true, reference: `SBX-${input.paymentId.slice(-10).toUpperCase()}`, code: '100' };
  },
};

export function zarinpalBase(sandbox: boolean) {
  return sandbox ? 'https://sandbox.zarinpal.com' : 'https://payment.zarinpal.com';
}

async function zarinpalMerchant(): Promise<string> {
  const merchant = await getSecret('payments.zarinpal.merchant_id');
  if (!/^[0-9a-f-]{36}$/i.test(merchant)) throw badRequest('شناسه پذیرنده زرین‌پال تنظیم نشده یا معتبر نیست.');
  return merchant;
}

async function zarinpalCall(sandbox: boolean, operation: 'request' | 'verify', payload: object) {
  let response: Response;
  try {
    response = await fetch(`${zarinpalBase(sandbox)}/pg/v4/payment/${operation}.json`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      signal: timeoutSignal(await timeoutSeconds()), redirect: 'error',
    });
  } catch {
    if (operation === 'request') throw new ProviderStartError('ارتباط با زرین‌پال برقرار نشد؛ نتیجه شروع نامشخص است.', false, 'network_ambiguous');
    throw badRequest('درگاه پاسخ نداد؛ وضعیت پرداخت را بررسی کنید.');
  }
  if (!response.ok) {
    if (operation === 'request') throw new ProviderStartError('زرین‌پال درخواست ایجاد پرداخت را نپذیرفت.', false, 'http_response');
    throw badRequest('درگاه پرداخت پاسخ معتبر نداد.');
  }
  let result: any;
  try { result = await response.json(); } catch {
    if (operation === 'request') throw new ProviderStartError('پاسخ شروع پرداخت زرین‌پال قابل‌خواندن نیست؛ نتیجه نامشخص است.', false, 'invalid_response');
    throw badRequest('پاسخ درگاه معتبر نیست.');
  }
  if (!result?.data || typeof result.data.code !== 'number') {
    if (operation === 'request') throw new ProviderStartError('پاسخ شروع پرداخت زرین‌پال کامل نیست؛ نتیجه نامشخص است.', false, 'invalid_response');
    throw badRequest('پاسخ درگاه معتبر نیست.');
  }
  return result.data;
}

const zarinpalProvider: PaymentProvider = {
  code: 'zarinpal', label: 'زرین‌پال', sandboxCapable: true,
  async start(input) {
    const sandbox = await getBool('payments.zarinpal.sandbox');
    const base = await configuredCallbackBase();
    const callback = new URL('/api/payments/callback/zarinpal', base);
    callback.searchParams.set('paymentId', input.paymentId);
    if (env.isProd && !isPublicHttpsUrl(callback.origin)) throw new ProviderStartError('Callback درگاه باید HTTPS عمومی باشد.', true, 'callback_url_invalid');
    const data = await zarinpalCall(sandbox, 'request', {
      merchant_id: await zarinpalMerchant(), amount: input.amount, currency: 'IRR',
      callback_url: callback.toString(), description: input.description.slice(0, 250),
    });
    if (data.code !== 100 || !/^A[0-9a-z]{20,64}$/i.test(data.authority ?? '')) {
      throw new ProviderStartError('زرین‌پال درخواست پرداخت را نپذیرفت.', true, `zarinpal_${String(data.code ?? 'unknown')}`);
    }
    return {
      paymentUrl: `${zarinpalBase(sandbox)}/pg/StartPay/${encodeURIComponent(data.authority)}`,
      authority: data.authority, provider: 'zarinpal', sandbox,
    };
  },
  async verify(input) {
    const callbackAuthority = String(input.params.Authority ?? input.params.authority ?? '').trim();
    const authority = String(input.authority ?? '').trim();
    if (!authority) return { confirmed: false, code: 'missing_authority', reason: 'شناسه پرداخت در دسترس نیست.' };
    if (callbackAuthority && callbackAuthority !== authority) return { confirmed: false, code: 'authority_mismatch', reason: 'شناسه پرداخت با تراکنش هم‌خوانی ندارد.' };
    if (String(input.params.Status ?? input.params.status ?? '').toUpperCase() !== 'OK') {
      return { confirmed: false, code: 'not_ok', reason: 'پرداخت در زرین‌پال تأیید نشد.' };
    }
    const data = await zarinpalCall(input.sandbox, 'verify', {
      merchant_id: await zarinpalMerchant(), amount: input.amount, authority,
    });
    if (data.code === 100) {
      if (data.ref_id === undefined || data.ref_id === null || String(data.ref_id) === '') {
        return { confirmed: false, code: 'missing_reference', reason: 'پاسخ تأیید زرین‌پال شماره مرجع ندارد.' };
      }
      return { confirmed: true, reference: String(data.ref_id), code: '100' };
    }
    // Official Zarinpal contract: 101 means this authority was verified before.
    // A reference may be omitted on repeat verification; the server response
    // itself is still authoritative for this already-verified authority.
    if (data.code === 101) {
      return { confirmed: true, reference: data.ref_id == null ? undefined : String(data.ref_id), code: '101' };
    }
    return { confirmed: false, code: String(data.code), reason: 'استعلام سروری زرین‌پال موفق نبود.' };
  },
};

async function zibalMerchant(): Promise<string> {
  const merchant = (await getSecret('payments.zibal.merchant')).trim();
  if (!merchant || merchant.length > 200) throw badRequest('شناسه پذیرنده زیبال تنظیم نشده یا معتبر نیست.');
  return merchant;
}

function zibalCallbackUrl(paymentId: string, base: string) {
  const callback = new URL('/api/payments/callback/zibal', base);
  callback.searchParams.set('paymentId', paymentId);
  return callback.toString();
}

async function zibalJson(path: string, payload: object, operation: 'request' | 'verify' | 'inquiry') {
  let response: Response;
  try {
    response = await fetch(`${ZIBAL_BASE}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload), signal: timeoutSignal(await timeoutSeconds()), redirect: 'error',
    });
  } catch {
    if (operation === 'request') throw new ProviderStartError('ارتباط با زیبال برقرار نشد؛ نتیجه شروع پرداخت نامشخص است.', false, 'network_ambiguous');
    throw badRequest('زیبال در دسترس نیست؛ پرداخت تأیید نشد.');
  }
  if (!response.ok) {
    if (operation === 'request') throw new ProviderStartError('زیبال درخواست پرداخت را نپذیرفت؛ نتیجه نامشخص است.', false, 'http_response');
    throw badRequest('پاسخ تأیید زیبال معتبر نیست.');
  }
  try { return await response.json() as any; } catch {
    if (operation === 'request') throw new ProviderStartError('پاسخ زیبال قابل‌خواندن نیست؛ نتیجه شروع نامشخص است.', false, 'invalid_response');
    throw badRequest('پاسخ تأیید زیبال معتبر نیست.');
  }
}

async function zibalStartPage(trackId: string, platform: ClientPlatform): Promise<string> {
  const url = `${ZIBAL_BASE}/start/${encodeURIComponent(trackId)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Referer: platform === 'android' ? ZIBAL_ANDROID_REFERER : (await configuredCallbackBase()).replace(/\/$/, '') },
      redirect: 'manual', signal: timeoutSignal(await timeoutSeconds()),
    });
  } catch {
    throw new ProviderStartError('شروع صفحه پرداخت زیبال ممکن نشد.', true, 'zibal_start_failed');
  }
  // Zibal's documented start endpoint redirects to its hosted checkout. For an
  // Android client the API performs this first hop with the documented
  // android-app:// Referer, then the app opens the resulting HTTPS checkout URL.
  const location = response.headers.get('location');
  if (response.status >= 300 && response.status < 400 && location) {
    const destination = new URL(location, url);
    if (destination.protocol !== 'https:' || destination.username || destination.password) {
      throw new ProviderStartError('نشانی بازگشتی شروع پرداخت زیبال معتبر نیست.', true, 'zibal_redirect_invalid');
    }
    return destination.toString();
  }
  throw new ProviderStartError('زیبال مسیر هدایت به صفحه پرداخت را برنگرداند.', true, 'zibal_start_failed');
}

const zibalProvider: PaymentProvider = {
  code: 'zibal', label: 'زیبال', sandboxCapable: false,
  async start(input) {
    const base = await configuredCallbackBase();
    const callbackUrl = zibalCallbackUrl(input.paymentId, base);
    if (env.isProd && !isPublicHttpsUrl(callbackUrl)) throw new ProviderStartError('Callback درگاه باید HTTPS عمومی باشد.', true, 'callback_url_invalid');
    const response = await zibalJson('/v1/request', {
      merchant: await zibalMerchant(), amount: input.amount, callbackUrl,
      description: input.description.slice(0, 500), orderId: input.paymentId,
    }, 'request');
    const rawTrackId = response?.trackId;
    const trackIdNumber = typeof rawTrackId === 'number'
      ? rawTrackId
      : (typeof rawTrackId === 'string' && /^\d{1,20}$/.test(rawTrackId) ? Number(rawTrackId) : NaN);
    if (Number(response?.result) !== 100 || !Number.isSafeInteger(trackIdNumber) || trackIdNumber <= 0) {
      throw new ProviderStartError('زیبال درخواست پرداخت را نپذیرفت یا شناسه پیگیری معتبر نبود.', true, `zibal_${String(response?.result ?? 'unknown')}`);
    }
    const trackId = String(trackIdNumber);
    const paymentUrl = input.clientPlatform === 'android'
      ? await zibalStartPage(trackId, 'android')
      : `${ZIBAL_BASE}/start/${encodeURIComponent(trackId)}`;
    return { paymentUrl, authority: trackId, provider: 'zibal', sandbox: false };
  },
  async verify(input) {
    const authority = String(input.authority ?? '').trim();
    const trackId = String(input.params.trackId ?? '').trim();
    const numericTrackId = Number(authority);
    if (!/^\d{1,20}$/.test(authority) || !Number.isSafeInteger(numericTrackId) || trackId !== authority) {
      return { confirmed: false, code: 'track_id_mismatch', reason: 'شناسه پیگیری زیبال با تراکنش هم‌خوانی ندارد.' };
    }
    // `success` and `status` in the browser callback are hints only. Verify the
    // stored trackId with Zibal even when the callback reports a cancellation;
    // this prevents an unsigned callback alone from changing payment state.
    let result = await zibalJson('/v1/verify', { merchant: await zibalMerchant(), trackId: numericTrackId }, 'verify');
    if (Number(result?.result) === 201) {
      // A 201 is Zibal's documented "already verified" response. Inquiry returns
      // the transaction details needed to re-check our stored amount and order.
      result = await zibalJson('/v1/inquiry', { merchant: await zibalMerchant(), trackId: numericTrackId }, 'inquiry');
    }
    const resultCode = Number(result?.result);
    if (resultCode === -1) {
      // Zibal documents -1 as another verification request currently processing.
      // This is transient, not evidence that the customer failed to pay.
      return { confirmed: false, code: 'verification_in_progress', reason: 'تأیید تراکنش زیبال هنوز در حال انجام است.' };
    }
    if (resultCode !== 100) {
      return { confirmed: false, code: String(result?.result ?? 'invalid'), reason: 'زیبال پرداخت را تأیید نکرد.' };
    }
    if (String(result?.orderId ?? '') !== input.paymentId) {
      return { confirmed: false, code: 'order_id_mismatch', reason: 'شناسه سفارش پاسخ زیبال با پرداخت ثبت‌شده تطبیق ندارد.' };
    }
    if (Number(result?.amount) !== input.amount) {
      return { confirmed: false, code: 'amount_mismatch', reason: 'مبلغ تأییدشده زیبال با مبلغ ثبت‌شده تطبیق ندارد.' };
    }
    if (Number(result?.status) !== 1) {
      return { confirmed: false, code: 'status_mismatch', reason: 'وضعیت پرداخت زیبال نهایی و تأییدشده نیست.' };
    }
    const refNumber = result?.refNumber;
    if (refNumber === undefined || refNumber === null || String(refNumber) === '') {
      return { confirmed: false, code: 'missing_reference', reason: 'پاسخ تأیید زیبال شماره مرجع ندارد.' };
    }
    return { confirmed: true, reference: String(refNumber), code: String(resultCode) };
  },
};

const REGISTRY: Record<ProviderCode, PaymentProvider> = { zarinpal: zarinpalProvider, zibal: zibalProvider, sandbox: sandboxProvider };
const LABELS: Record<ProviderCode, string> = { zarinpal: 'زرین‌پال', zibal: 'زیبال', sandbox: 'شبیه‌ساز داخلی' };

export function providerFor(code: string): PaymentProvider {
  const provider = REGISTRY[code as ProviderCode];
  if (!provider) throw badRequest('درگاه پرداخت انتخاب‌شده پشتیبانی نمی‌شود.');
  return provider;
}

async function configuredProvider(code: ProviderCode): Promise<{ code: ProviderCode; label: string; configured: boolean; sandbox: boolean; enabled: boolean; reason?: string }> {
  const globallyEnabled = await getBool('payments.enabled');
  const sandbox = code === 'sandbox' || (code === 'zarinpal' && await getBool('payments.zarinpal.sandbox'));
  const enabled = code === 'zarinpal'
    ? await getBool('payments.zarinpal.enabled')
    : code === 'zibal' ? await getBool('payments.zibal.enabled') : await getBool('payments.internal_sandbox.enabled');
  if (!globallyEnabled) return { code, label: LABELS[code], configured: false, sandbox, enabled, reason: 'پرداخت آنلاین غیرفعال است.' };
  if (!enabled) return { code, label: LABELS[code], configured: false, sandbox, enabled, reason: 'این درگاه غیرفعال است.' };
  if (code === 'sandbox' && env.isProd) return { code, label: LABELS[code], configured: false, sandbox, enabled, reason: 'شبیه‌ساز در production مجاز نیست.' };
  if (code === 'zarinpal') {
    const merchant = await getSecret('payments.zarinpal.merchant_id');
    if (!/^[0-9a-f-]{36}$/i.test(merchant)) return { code, label: LABELS[code], configured: false, sandbox, enabled, reason: 'شناسه پذیرنده زرین‌پال تنظیم نشده یا معتبر نیست.' };
  }
  if (code === 'zibal' && !(await getSecret('payments.zibal.merchant')).trim()) {
    return { code, label: LABELS[code], configured: false, sandbox, enabled, reason: 'شناسه پذیرنده زیبال تنظیم نشده است.' };
  }
  const base = await configuredCallbackBase();
  if (env.isProd && !isPublicHttpsUrl(base)) return { code, label: LABELS[code], configured: false, sandbox, enabled, reason: 'نشانی بازگشت درگاه HTTPS عمومی نیست.' };
  return { code, label: LABELS[code], configured: true, sandbox, enabled };
}

function parseProviderOrder(raw: string): ProviderCode[] {
  try {
    const parsed = JSON.parse(raw);
    const allowed: ProviderCode[] = ['zarinpal', 'zibal', 'sandbox'];
    return Array.isArray(parsed) ? parsed.filter((code): code is ProviderCode => allowed.includes(code)) : allowed;
  } catch { return ['zarinpal', 'zibal', 'sandbox']; }
}

export async function configuredProviders() {
  const order = parseProviderOrder(await getString('payments.provider_order'));
  const entries = await Promise.all([...new Set([...order, 'zarinpal', 'zibal', 'sandbox'] as ProviderCode[])].map(configuredProvider));
  const byCode = new Map(entries.map((entry) => [entry.code, entry]));
  return order.map((code) => byCode.get(code)!).filter(Boolean);
}

export async function availableProviders() {
  return (await configuredProviders()).filter((provider) => provider.enabled && provider.configured);
}

/** Preserve the old single-provider diagnostics shape while selection is multi-provider. */
export async function providerReadiness(code?: string): Promise<{ code: string; label?: string; configured: boolean; sandbox: boolean; enabled: boolean; reason?: string }> {
  const all = await configuredProviders();
  if (code) return all.find((provider) => provider.code === code) ?? { code, configured: false, sandbox: false, enabled: false, reason: 'درگاه پشتیبانی نمی‌شود.' };
  const available = all.find((provider) => provider.configured && provider.enabled);
  if (available) return available;
  const enabled = all.find((provider) => provider.enabled);
  return enabled ?? { code: 'none', label: 'بدون درگاه', configured: false, sandbox: false, enabled: await getBool('payments.enabled'), reason: 'درگاه فعالی پیکربندی نشده است.' };
}

export async function selectedProvider(code?: string): Promise<PaymentProvider | null> {
  const ready = await availableProviders();
  if (code) return ready.some((provider) => provider.code === code) ? providerFor(code) : null;
  return ready[0] ? providerFor(ready[0].code) : null;
}

/** Rebuild a valid checkout URL for a still-pending payment on retry. */
export async function resumePaymentUrl(payment: { id: string; amount: number; gateway: string | null; gateway_authority: string | null; gateway_sandbox: number | boolean }, platform: ClientPlatform = 'web'): Promise<string | null> {
  const code = payment.gateway as ProviderCode | null;
  if (code === 'sandbox') {
    if (env.isProd) return null;
    return `/api/payments/sandbox/${encodeURIComponent(payment.id)}?token=${encodeURIComponent(sandboxToken(payment.id, Number(payment.amount)))}`;
  }
  if (code === 'zarinpal' && payment.gateway_authority) {
    return `${zarinpalBase(Boolean(Number(payment.gateway_sandbox)))}/pg/StartPay/${encodeURIComponent(payment.gateway_authority)}`;
  }
  if (code === 'zibal' && payment.gateway_authority) {
    if (platform === 'android') return zibalStartPage(String(payment.gateway_authority), 'android');
    return `${ZIBAL_BASE}/start/${encodeURIComponent(payment.gateway_authority)}`;
  }
  return null;
}

export async function selectionMode(): Promise<'automatic' | 'customer_choice'> {
  const value = await getString('payments.selection_mode');
  return value === 'customer_choice' ? 'customer_choice' : 'automatic';
}

export { ZIBAL_BASE, ZIBAL_ANDROID_REFERER };
