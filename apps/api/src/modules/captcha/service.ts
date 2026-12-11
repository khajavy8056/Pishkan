import { createHash } from 'node:crypto';
import { one, q, run, nowIso } from '../../db/index.js';
import { badRequest, forbidden, tooMany, HttpError } from '../../http/errors.js';
import { getNumber, getSecret, getString } from '../settings/service.js';
import { id } from '../../lib/crypto.js';
import { logEvent } from '../logging/service.js';
import type { CaptchaAudience, CaptchaChallengeRecord, CaptchaProvider, CaptchaPurpose, CaptchaRender, CaptchaVerifyInput } from './types.js';
import { basicSliderProvider } from './providers/basic-slider.js';
import { arcaptchaProvider } from './providers/arcaptcha.js';

const PROVIDERS: Record<string, CaptchaProvider> = {
  basic_slider: basicSliderProvider,
  arcaptcha: arcaptchaProvider,
};

export function listCaptchaProviders() {
  return Object.values(PROVIDERS).map((p) => ({ code: p.code, label: p.label, kind: p.kind, interactive: p.interactive }));
}

export function getCaptchaProvider(code: string): CaptchaProvider {
  const p = PROVIDERS[code];
  if (!p) throw badRequest('ارائه‌دهنده کپچا پشتیبانی نمی‌شود.');
  return p;
}

export async function selectedCaptchaProvider(): Promise<CaptchaProvider> {
  const code = ((await getString('captcha.provider')) || 'basic_slider').trim();
  return PROVIDERS[code] ?? basicSliderProvider;
}

export function normalizeCaptchaContext(value: string): string {
  return String(value ?? '').trim().toLowerCase().slice(0, 120);
}

export function captchaContextHash(purpose: CaptchaPurpose, audience: CaptchaAudience, identifier: string): string {
  const normalized = normalizeCaptchaContext(identifier);
  // Hash the identifier so raw identifiers are not stored in captcha table.
  return createHash('sha256').update(`${purpose}|${audience}|${normalized}`).digest('hex');
}

export function isAnonCaptchaContextHash(purpose: CaptchaPurpose, audience: CaptchaAudience, contextHash: string | null): boolean {
  if (!contextHash) return true;
  return contextHash === captchaContextHash(purpose, audience, '');
}

function mapRow(row: any): CaptchaChallengeRecord {
  return {
    id: row.id,
    provider: row.provider,
    purpose: row.purpose,
    audience: row.audience,
    contextHash: row.context_hash ?? null,
    answerPayload: row.answer_payload ?? null,
    issuedIp: row.issued_ip ?? null,
    expiresAt: row.expires_at,
    solvedAt: row.solved_at ?? null,
    consumedAt: row.consumed_at ?? null,
    failedAttempts: Number(row.failed_attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 4),
    createdAt: row.created_at,
  };
}

async function cleanupExpired() {
  // Opportunistic cleanup; cheap and bounded.
  const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  await run('DELETE FROM captcha_challenges WHERE created_at < ? OR (expires_at < ? AND consumed_at IS NOT NULL)', [cutoff, nowIso()]).catch(() => undefined);
}

async function recentFailureCount(identifier: string, ip: string | null | undefined): Promise<number> {
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const ident = normalizeCaptchaContext(identifier);
  const byIdent = ident
    ? await one<{ c: number }>(
        "SELECT COUNT(*) AS c FROM login_events WHERE success=0 AND created_at >= ? AND LOWER(identifier)=?",
        [since, ident],
      )
    : { c: 0 };
  const byIp = ip
    ? await one<{ c: number }>(
        "SELECT COUNT(*) AS c FROM login_events WHERE success=0 AND created_at >= ? AND ip=?",
        [since, ip],
      )
    : { c: 0 };
  return Math.max(Number(byIdent?.c ?? 0), Number(byIp?.c ?? 0));
}

async function recentIpVelocity(ip: string | null | undefined): Promise<number> {
  if (!ip) return 0;
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  // Count failed attempts only — legitimate successful logins must not trigger risk mode.
  const row = await one<{ c: number }>("SELECT COUNT(*) AS c FROM login_events WHERE success = 0 AND created_at >= ? AND ip=?", [since, ip]);
  return Number(row?.c ?? 0);
}

export interface CaptchaPolicy {
  required: boolean;
  reason: 'staff_required' | 'customer_risk' | 'customer_always' | 'not_required';
}

export async function assessCaptchaPolicy(input: {
  purpose: CaptchaPurpose;
  audience: CaptchaAudience;
  identifier?: string;
  ip?: string | null;
}): Promise<CaptchaPolicy> {
  const mode = ((await getString('captcha.customer_mode')) || 'risk').trim();
  if (input.audience === 'staff' || input.purpose === 'login_staff') {
    return { required: true, reason: 'staff_required' };
  }
  // customer
  if (mode === 'always') return { required: true, reason: 'customer_always' };
  if (mode === 'off') {
    // "off" means no routine captcha, but active abuse/risk still triggers (server decides).
    // This keeps the system safe without a hidden bypass.
  }

  const identifier = normalizeCaptchaContext(input.identifier ?? '');
  const failures = await recentFailureCount(identifier, input.ip);
  const velocity = await recentIpVelocity(input.ip);
  const failThreshold = Math.max(2, Math.min(20, await getNumber('captcha.risk_fail_threshold') || 5));
  const velocityThreshold = Math.max(10, Math.min(300, await getNumber('captcha.risk_velocity_threshold') || 60));
  if (failures >= failThreshold || velocity >= velocityThreshold) {
    return { required: true, reason: 'customer_risk' };
  }
  return { required: false, reason: 'not_required' };
}

export async function createCaptchaChallenge(input: {
  purpose: CaptchaPurpose;
  audience: CaptchaAudience;
  identifier?: string;
  ip?: string | null;
}): Promise<{ challenge: CaptchaRender; required: boolean; reason: CaptchaPolicy['reason'] }> {
  const policy = await assessCaptchaPolicy(input);
  const provider = await selectedCaptchaProvider();
  const configured = await provider.isConfigured();
  if (!configured.configured) {
    // Staff path must never fail open. Customer path also fails closed when captcha is required.
    if (policy.required) {
      await logEvent({
        level: 'SECURITY', category: 'auth', action: 'captcha.unavailable', result: 'failure',
        ip: input.ip ?? null, message: 'Captcha was required but provider is not configured.',
        details: { provider: provider.code, purpose: input.purpose, audience: input.audience, reason: policy.reason },
      });
      throw forbidden('اعتبارسنجی امنیتی در حال حاضر در دسترس نیست. با مدیر سامانه تماس بگیرید.');
    }
    return { challenge: { provider: provider.code, challengeId: '', expiresInSeconds: 0, kind: 'slider' }, required: false, reason: policy.reason };
  }

  // Basic per-IP issuance rate limit to prevent challenge farming.
  if (input.ip) {
    const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const recent = await one<{ c: number }>('SELECT COUNT(*) AS c FROM captcha_challenges WHERE issued_ip=? AND created_at >= ?', [input.ip, since]);
    if (Number(recent?.c ?? 0) > 120) throw tooMany('تعداد درخواست‌های اعتبارسنجی امنیتی زیاد است. کمی بعد دوباره تلاش کنید.');
  }

  await cleanupExpired();
  const contextHash = captchaContextHash(input.purpose, input.audience, input.identifier ?? '');
  const created = await provider.createChallenge({ purpose: input.purpose, audience: input.audience, contextHash, ip: input.ip });
  const row = created.record;
  await run(
    `INSERT INTO captcha_challenges (id, provider, purpose, audience, context_hash, answer_payload, issued_ip, expires_at, solved_at, consumed_at, failed_attempts, max_attempts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?)`,
    [row.id, row.provider, row.purpose, row.audience, row.contextHash, row.answerPayload, row.issuedIp, row.expiresAt, row.maxAttempts, row.createdAt],
  );
  return {
    required: policy.required,
    reason: policy.reason,
    challenge: {
      provider: row.provider,
      challengeId: row.id,
      expiresInSeconds: Math.max(1, Math.floor((new Date(row.expiresAt).getTime() - Date.now()) / 1000)),
      ...created.render,
    },
  };
}

export async function getCaptchaChallengePublic(idValue: string) {
  const row = await one<any>('SELECT * FROM captcha_challenges WHERE id=?', [idValue]);
  if (!row) return null;
  const c = mapRow(row);
  if (c.consumedAt || c.solvedAt) return null;
  if (new Date(c.expiresAt).getTime() <= Date.now()) return null;
  return c;
}

function validateChallengeContext(challenge: CaptchaChallengeRecord, input: CaptchaVerifyInput): { ok: true } | { ok: false; message: string; code: string } {
  if (challenge.purpose !== input.purpose || challenge.audience !== input.audience) {
    return { ok: false, code: 'context_mismatch', message: 'اعتبارسنجی امنیتی معتبر نیست. دوباره تلاش کنید.' };
  }
  if (challenge.contextHash && input.contextHash && challenge.contextHash !== input.contextHash) {
    // Allow challenges issued before identifier was known (anon context) for same purpose+audience.
    const anon = isAnonCaptchaContextHash(challenge.purpose, challenge.audience, challenge.contextHash);
    if (!anon) {
      return { ok: false, code: 'context_mismatch', message: 'اعتبارسنجی امنیتی برای این درخواست معتبر نیست. دوباره تلاش کنید.' };
    }
  }
  return { ok: true };
}

/**
 * Verify a challenge answer for UI feedback. On success marks the challenge as
 * solved (not consumed) so the login endpoint can consume it atomically.
 * This keeps single-use semantics while allowing the user to see green/red feedback.
 */
export async function checkCaptchaAnswer(input: CaptchaVerifyInput): Promise<{ ok: true } | { ok: false; message: string; code: string }> {
  const challengeId = String(input.challengeId ?? '').trim();
  if (!challengeId) return { ok: false, code: 'missing', message: 'اعتبارسنجی امنیتی انجام نشده است.' };
  const row = await one<any>('SELECT * FROM captcha_challenges WHERE id=?', [challengeId]);
  if (!row) return { ok: false, code: 'not_found', message: 'اعتبارسنجی امنیتی منقضی شده است. دوباره تلاش کنید.' };
  const challenge = mapRow(row);

  const ctx = validateChallengeContext(challenge, input);
  if (!ctx.ok) return ctx;
  if (challenge.consumedAt) return { ok: false, code: 'consumed', message: 'این اعتبارسنجی قبلاً استفاده شده است. دوباره تلاش کنید.' };
  if (challenge.solvedAt) return { ok: true }; // already solved, awaiting login consume
  if (new Date(challenge.expiresAt).getTime() <= Date.now()) {
    return { ok: false, code: 'expired', message: 'زمان اعتبارسنجی امنیتی تمام شده است. دوباره تلاش کنید.' };
  }
  if (challenge.failedAttempts >= challenge.maxAttempts) {
    return { ok: false, code: 'too_many_attempts', message: 'تعداد تلاش‌های اعتبارسنجی امنیتی بیش از حد مجاز است. دوباره تلاش کنید.' };
  }

  const attempt = await run(
    'UPDATE captcha_challenges SET failed_attempts = failed_attempts + 1 WHERE id=? AND consumed_at IS NULL AND solved_at IS NULL AND failed_attempts < max_attempts',
    [challenge.id],
  );
  if (!attempt.changes) return { ok: false, code: 'consumed', message: 'این اعتبارسنجی قبلاً استفاده شده است. دوباره تلاش کنید.' };

  const provider = getCaptchaProvider(challenge.provider);
  const result = await provider.verifyChallenge(challenge, input);
  if (!result.ok) {
    await logEvent({
      level: 'WARNING', category: 'auth', action: 'captcha.verify.failed', result: 'failure',
      ip: input.ip ?? null, message: 'Captcha verification failed.',
      details: { provider: challenge.provider, purpose: challenge.purpose, audience: challenge.audience, code: result.code },
    }).catch(() => undefined);
    return { ok: false, code: result.code, message: result.reason ?? 'اعتبارسنجی امنیتی ناموفق بود. دوباره تلاش کنید.' };
  }

  const solved = await run(
    'UPDATE captcha_challenges SET solved_at=? WHERE id=? AND consumed_at IS NULL AND solved_at IS NULL',
    [nowIso(), challenge.id],
  );
  if (!solved.changes) {
    // If it was solved concurrently, treat as ok.
    const fresh = await one<any>('SELECT solved_at, consumed_at FROM captcha_challenges WHERE id=?', [challenge.id]);
    if (fresh?.solved_at && !fresh?.consumed_at) return { ok: true };
    return { ok: false, code: 'consumed', message: 'این اعتبارسنجی قبلاً استفاده شده است. دوباره تلاش کنید.' };
  }
  return { ok: true };
}

export async function verifyAndConsumeCaptcha(input: CaptchaVerifyInput): Promise<{ ok: true } | { ok: false; message: string; code: string }> {
  const challengeId = String(input.challengeId ?? '').trim();
  if (!challengeId) return { ok: false, code: 'missing', message: 'اعتبارسنجی امنیتی انجام نشده است.' };
  const row = await one<any>('SELECT * FROM captcha_challenges WHERE id=?', [challengeId]);
  if (!row) return { ok: false, code: 'not_found', message: 'اعتبارسنجی امنیتی منقضی شده است. دوباره تلاش کنید.' };
  const challenge = mapRow(row);

  const ctx = validateChallengeContext(challenge, input);
  if (!ctx.ok) return ctx;
  if (challenge.consumedAt) return { ok: false, code: 'consumed', message: 'این اعتبارسنجی قبلاً استفاده شده است. دوباره تلاش کنید.' };
  if (new Date(challenge.expiresAt).getTime() <= Date.now()) {
    return { ok: false, code: 'expired', message: 'زمان اعتبارسنجی امنیتی تمام شده است. دوباره تلاش کنید.' };
  }

  // If UI already pre-verified it (solved but not consumed), consume atomically.
  if (challenge.solvedAt) {
    const consumed = await run(
      'UPDATE captcha_challenges SET consumed_at=? WHERE id=? AND solved_at IS NOT NULL AND consumed_at IS NULL',
      [nowIso(), challenge.id],
    );
    if (!consumed.changes) return { ok: false, code: 'consumed', message: 'این اعتبارسنجی قبلاً استفاده شده است. دوباره تلاش کنید.' };
    return { ok: true };
  }

  if (challenge.failedAttempts >= challenge.maxAttempts) {
    return { ok: false, code: 'too_many_attempts', message: 'تعداد تلاش‌های اعتبارسنجی امنیتی بیش از حد مجاز است. دوباره تلاش کنید.' };
  }

  // Mark attempt first to limit parallel replay races.
  const attempt = await run(
    'UPDATE captcha_challenges SET failed_attempts = failed_attempts + 1 WHERE id=? AND consumed_at IS NULL AND solved_at IS NULL AND failed_attempts < max_attempts',
    [challenge.id],
  );
  if (!attempt.changes) return { ok: false, code: 'consumed', message: 'این اعتبارسنجی قبلاً استفاده شده است. دوباره تلاش کنید.' };

  const provider = getCaptchaProvider(challenge.provider);
  const result = await provider.verifyChallenge(challenge, input);
  if (!result.ok) {
    await logEvent({
      level: 'WARNING', category: 'auth', action: 'captcha.verify.failed', result: 'failure',
      ip: input.ip ?? null, message: 'Captcha verification failed.',
      details: { provider: challenge.provider, purpose: challenge.purpose, audience: challenge.audience, code: result.code },
    }).catch(() => undefined);
    return { ok: false, code: result.code, message: result.reason ?? 'اعتبارسنجی امنیتی ناموفق بود. دوباره تلاش کنید.' };
  }

  const consumed = await run(
    'UPDATE captcha_challenges SET solved_at=?, consumed_at=? WHERE id=? AND consumed_at IS NULL AND solved_at IS NULL',
    [nowIso(), nowIso(), challenge.id],
  );
  if (!consumed.changes) return { ok: false, code: 'consumed', message: 'این اعتبارسنجی قبلاً استفاده شده است. دوباره تلاش کنید.' };
  return { ok: true };
}

export async function assertCaptchaForLogin(input: {
  purpose: CaptchaPurpose;
  audience: CaptchaAudience;
  identifier: string;
  ip?: string | null;
  captcha?: { challengeId?: string; x?: number; token?: string } | null;
}): Promise<void> {
  const policy = await assessCaptchaPolicy(input);
  if (!policy.required) return;

  const provider = await selectedCaptchaProvider();
  const configured = await provider.isConfigured();
  if (!configured.configured) {
    // Explicit policy: never open protected login path when captcha is unavailable.
    await logEvent({
      level: 'SECURITY', category: 'auth', action: 'captcha.required_unavailable', result: 'failure',
      ip: input.ip ?? null, message: 'Login blocked because required captcha provider is unavailable.',
      details: { provider: provider.code, purpose: input.purpose, audience: input.audience, reason: policy.reason },
    }).catch(() => undefined);
    throw forbidden('اعتبارسنجی امنیتی در حال حاضر در دسترس نیست. لطفاً بعداً تلاش کنید یا با مدیر سامانه تماس بگیرید.');
  }

  const challengeId = String(input.captcha?.challengeId ?? '').trim();
  if (!challengeId) {
    throw new HttpError(400, 'لطفاً ابتدا اعتبارسنجی امنیتی را تکمیل کنید.', 'captcha_required', { captchaRequired: true, reason: policy.reason });
  }
  const contextHash = captchaContextHash(input.purpose, input.audience, input.identifier);
  const verified = await verifyAndConsumeCaptcha({
    challengeId,
    purpose: input.purpose,
    audience: input.audience,
    contextHash,
    ip: input.ip ?? null,
    x: typeof input.captcha?.x === 'number' ? input.captcha.x : undefined,
    token: typeof input.captcha?.token === 'string' ? input.captcha.token : undefined,
  });
  if (!verified.ok) {
    throw badRequest(verified.message);
  }
}

export async function captchaPublicConfig() {
  const provider = await selectedCaptchaProvider();
  const configured = await provider.isConfigured();
  return {
    provider: provider.code,
    providerLabel: provider.label,
    kind: provider.kind,
    interactive: provider.interactive,
    configured: configured.configured,
    customerMode: ((await getString('captcha.customer_mode')) || 'risk').trim(),
  };
}

export async function captchaAdminDiagnostics() {
  const provider = await selectedCaptchaProvider();
  const configured = await provider.isConfigured();
  const desc = await provider.describe();
  const lastHour = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const stats = await one<any>(
    `SELECT
      SUM(CASE WHEN consumed_at IS NOT NULL THEN 1 ELSE 0 END) AS solved,
      SUM(CASE WHEN consumed_at IS NULL AND expires_at < ? THEN 1 ELSE 0 END) AS expired,
      SUM(CASE WHEN failed_attempts > 0 AND consumed_at IS NULL THEN 1 ELSE 0 END) AS failed,
      COUNT(*) AS total
     FROM captcha_challenges WHERE created_at >= ?`,
    [nowIso(), lastHour],
  ).catch(() => ({ solved: 0, expired: 0, failed: 0, total: 0 }));
  return {
    activeProvider: provider.code,
    activeProviderLabel: provider.label,
    configured: configured.configured,
    reason: configured.reason ?? null,
    customerMode: ((await getString('captcha.customer_mode')) || 'risk').trim(),
    staffRequired: true,
    providers: await Promise.all(Object.values(PROVIDERS).map((p) => p.describe())),
    statsLastHour: {
      total: Number(stats?.total ?? 0),
      solved: Number(stats?.solved ?? 0),
      failed: Number(stats?.failed ?? 0),
      expired: Number(stats?.expired ?? 0),
    },
    active: desc,
  };
}

export async function testCaptchaProvider(code?: string) {
  const provider = code ? getCaptchaProvider(code) : await selectedCaptchaProvider();
  const configured = await provider.isConfigured();
  if (provider.code === 'basic_slider') {
    return { ok: true, provider: provider.code, message: 'پازل داخلی فعال است و نیازی به کلید خارجی ندارد.', configured: true };
  }
  if (provider.code === 'arcaptcha') {
    if (!configured.configured) return { ok: false, provider: provider.code, message: configured.reason ?? 'پیکربندی ناقص است.', configured: false };
    // Reachability/config sanity check: verify endpoint should answer JSON for a dummy request.
    // This does NOT prove a real user challenge can be solved (no real token), but confirms endpoint reachability.
    const siteKey = (await getString('captcha.arcaptcha_site_key')).trim();
    const secret = (await getSecret('captcha.arcaptcha_secret_key')).trim();
    try {
      const res = await fetch('https://api.arcaptcha.co/arcaptcha/api/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ challenge_id: 'pishkan-config-test', site_key: siteKey, secret_key: secret }),
        signal: AbortSignal.timeout(8000),
      });
      const data = await res.json().catch(() => null) as any;
      if (res.ok && data && typeof data === 'object' && 'success' in data) {
        // success=false is expected for dummy token; important part is API responded coherently.
        return {
          ok: true,
          provider: provider.code,
          configured: true,
          message: 'ارتباط با API آرکپچا برقرار شد. برای اطمینان نهایی یک ورود واقعی را در صفحه ورود تست کنید.',
          apiReachable: true,
          verificationResponse: data.success === true ? 'verified' : 'reachable',
        };
      }
      return { ok: false, provider: provider.code, configured: true, message: 'پاسخ API آرکپچا قابل تفسیر نبود. تنظیمات و کلیدها را بررسی کنید.', apiReachable: false };
    } catch {
      return { ok: false, provider: provider.code, configured: true, message: 'اتصال به API آرکپچا برقرار نشد. اینترنت سرور/دسترسی به arcaptcha.co را بررسی کنید.', apiReachable: false };
    }
  }
  return { ok: configured.configured, provider: provider.code, message: configured.reason ?? 'وضعیت نامشخص است.', configured: configured.configured };
}

export const CAPTCHA_PREMIUM_GUIDES: Record<string, any> = {
  arcaptcha: {
    provider: 'arcaptcha',
    label: 'Arcaptcha',
    website: 'https://arcaptcha.co/',
    docs: 'https://docs.arcaptcha.co/',
    dashboard: 'https://arcaptcha.co/dashboard',
    officialPurchaseAndSignup: 'https://arcaptcha.co/',
    steps: [
      'در سایت Arcaptcha یک حساب بسازید یا وارد شوید.',
      'از داشبورد یک سایت/دامنه جدید ثبت کنید و دامنه واقعی پیشخوان را وارد کنید.',
      'مقدار Site Key و Secret Key را از داشبورد کپی کنید.',
      'در پیشخوان > تنظیمات > کپچا، ارائه‌دهنده را روی Arcaptcha بگذارید.',
      'Site Key و Secret Key را در فیلدهای مربوط وارد و ذخیره کنید.',
      'دکمه «تست اتصال/پیکربندی» را بزنید؛ سپس یک ورود واقعی را بررسی کنید.',
    ],
    requiredFields: ['captcha.arcaptcha_site_key', 'captcha.arcaptcha_secret_key'],
    commonErrors: [
      'کلید سایت/محرمانه اشتباه است: مقدارها را دقیقاً از داشبورد Arcaptcha کپی کنید.',
      'دامنه ثبت‌شده در Arcaptcha با دامنه واقعی سایت یکی نیست.',
      'سرور به api.arcaptcha.co دسترسی ندارد (فایروال/DNS/اینترنت).',
      'توکن منقضی شده: کاربر باید چالش را دوباره حل کند.',
    ],
    notes: [
      'Secret Key فقط در سرور ذخیره می‌شود و در پاسخ API/لاگ نمایش داده نمی‌شود.',
      'قبل از فعال‌سازی نهایی، یک ورود واقعی کارکنان و یک سناریوی ورود مشتری را تست کنید.',
    ],
  },
};
