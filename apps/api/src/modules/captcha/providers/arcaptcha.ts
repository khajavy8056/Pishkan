import { randomUUID } from 'node:crypto';
import type { CaptchaProvider, CaptchaVerifyInput, CaptchaVerifyResult } from '../types.js';
import { getSecret, getString } from '../../settings/service.js';

const VERIFY_URL = 'https://api.arcaptcha.co/arcaptcha/api/verify';
const SCRIPT_URL = 'https://widget.arcaptcha.ir/1/api.js';
const TTL_SECONDS = 180;

function safeError(err: unknown): string {
  if (err instanceof Error) return err.name;
  return 'error';
}

export const arcaptchaProvider: CaptchaProvider = {
  code: 'arcaptcha',
  label: 'Arcaptcha (پریمیوم)',
  kind: 'premium',
  interactive: true,

  async isConfigured() {
    const siteKey = (await getString('captcha.arcaptcha_site_key')).trim();
    const secret = (await getSecret('captcha.arcaptcha_secret_key')).trim();
    if (!siteKey || !secret) return { configured: false, reason: 'کلید سایت یا کلید محرمانه Arcaptcha تنظیم نشده است.' };
    return { configured: true };
  },

  async describe() {
    const siteKey = (await getString('captcha.arcaptcha_site_key')).trim();
    const secret = (await getSecret('captcha.arcaptcha_secret_key')).trim();
    return {
      code: 'arcaptcha',
      label: 'Arcaptcha (پریمیوم)',
      kind: 'premium',
      interactive: true,
      external: true,
      siteKeyConfigured: Boolean(siteKey),
      secretConfigured: Boolean(secret),
      docs: 'https://docs.arcaptcha.co/installation/',
      dashboard: 'https://arcaptcha.co/',
    };
  },

  async createChallenge(input) {
    const siteKey = (await getString('captcha.arcaptcha_site_key')).trim();
    const secret = (await getSecret('captcha.arcaptcha_secret_key')).trim();
    if (!siteKey || !secret) throw new Error('Arcaptcha is not configured.');
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000).toISOString();
    return {
      record: {
        id,
        provider: 'arcaptcha',
        purpose: input.purpose,
        audience: input.audience,
        contextHash: input.contextHash,
        answerPayload: JSON.stringify({ v: 1, siteKey }),
        issuedIp: input.ip ?? null,
        expiresAt,
        maxAttempts: 4,
        createdAt: new Date().toISOString(),
      },
      render: {
        kind: 'external',
        external: {
          siteKey,
          scriptUrl: SCRIPT_URL,
          widget: 'arcaptcha',
        },
      },
    };
  },

  async verifyChallenge(challenge, input): Promise<CaptchaVerifyResult> {
    if (challenge.provider !== 'arcaptcha') return { ok: false, code: 'provider_mismatch', reason: 'نوع چالش معتبر نیست.' };
    const token = String(input.token ?? '').trim();
    if (!token) return { ok: false, code: 'missing_token', reason: 'اعتبارسنجی امنیتی کامل نشده است.' };
    if (token.length > 2048) return { ok: false, code: 'invalid_token', reason: 'توکن اعتبارسنجی نامعتبر است.' };
    const siteKey = (await getString('captcha.arcaptcha_site_key')).trim();
    const secret = (await getSecret('captcha.arcaptcha_secret_key')).trim();
    if (!siteKey || !secret) return { ok: false, code: 'not_configured', reason: 'سرویس کپچای پریمیوم پیکربندی نشده است.' };

    try {
      const res = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ challenge_id: token, site_key: siteKey, secret_key: secret }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { ok: false, code: 'provider_http_error', reason: 'تأیید کپچای پریمیوم ناموفق بود. دوباره تلاش کنید.' };
      }
      const data = await res.json().catch(() => null) as any;
      if (data?.success === true) return { ok: true, code: 'ok' };
      return { ok: false, code: 'provider_rejected', reason: 'اعتبارسنجی امنیتی پذیرفته نشد. دوباره تلاش کنید.' };
    } catch (err) {
      return { ok: false, code: `provider_error:${safeError(err)}`, reason: 'ارتباط با سرویس کپچای پریمیوم برقرار نشد. دوباره تلاش کنید.' };
    }
  },
};
