import { one, run, nowIso, tx } from '../../db/index.js';
import { hmac, id, numericCode, randomToken, safeEqual, sha256 } from '../../lib/crypto.js';
import { badRequest, forbidden, tooMany } from '../../http/errors.js';
import { env } from '../../env.js';
import { getBool, getString } from '../settings/service.js';
import { isValidMobile, sendOtpSms } from '../sms/provider.js';
import type { UserRow } from './service.js';

function digest(id: string, code: string) {
  if (env.isProd && !env.encryptionKey) throw new Error('APP_ENCRYPTION_KEY is required for MFA');
  return hmac(`${id}:${code}`, env.encryptionKey || 'pishkan-dev-insecure-key');
}

export async function sendMfaSms(user: UserRow, purpose: 'enroll' | 'login' | 'disable') {
  if (!user.mobile || !user.mobile_verified || !isValidMobile(user.mobile)) throw forbidden('برای این روش به شماره موبایل تأییدشده نیاز دارید.');
  if (!(await getBool('sms.enabled')) || (env.isProd && (await getString('sms.provider')) === 'console')) throw forbidden('ارسال پیامک برای ورود دومرحله‌ای آماده نیست؛ با مدیر کل تماس بگیرید.');
  if (purpose === 'enroll' && !(await getBool('auth.staff_sms_mfa_enabled'))) throw forbidden('ورود دومرحله‌ای پیامکی توسط مدیر فعال نشده است.');
  const challengeId = id('mfs'), token = randomToken(32), code = numericCode(6);
  const created = nowIso(), expires = new Date(Date.now() + 5 * 60_000).toISOString();
  await tx(async () => {
    await run('UPDATE users SET updated_at=updated_at WHERE id=?', [user.id]);
    const recent = await one<{c: number}>('SELECT COUNT(*) AS c FROM mfa_sms_challenges WHERE user_id=? AND created_at>=?', [user.id, new Date(Date.now() - 15 * 60_000).toISOString()]);
    if (Number(recent?.c ?? 0) >= 5) throw tooMany('درخواست کد زیاد است؛ بعداً تلاش کنید.');
    await run("UPDATE mfa_sms_challenges SET status='cancelled' WHERE user_id=? AND purpose=? AND status IN ('sending','issued')", [user.id, purpose]);
    await run("INSERT INTO mfa_sms_challenges (id,token_hash,user_id,mobile,purpose,code_hash,status,created_at,expires_at) VALUES (?,?,?,?,?,?,'sending',?,?)", [challengeId, sha256(token), user.id, user.mobile, purpose, digest(challengeId, code), created, expires]);
  });
  const result = await sendOtpSms(user.mobile, code, `mfa_${purpose}`, { allowVoiceFallback: false });
  if (!result.ok || result.channel === 'voice' || (env.isProd && result.provider === 'console')) {
    await run("UPDATE mfa_sms_challenges SET status='cancelled' WHERE id=? AND status='sending'", [challengeId]);
    throw badRequest('ارسال پیامک تأیید نشد؛ با مدیر سامانه تماس بگیرید.');
  }
  const issued = await run("UPDATE mfa_sms_challenges SET status='issued' WHERE id=? AND status='sending'", [challengeId]);
  if (!issued.changes) throw badRequest('درخواست جایگزین شد؛ دوباره تلاش کنید.');
  return { token, ...(!env.isProd && result.provider === 'console' ? { debugCode: code } : {}) };
}

export async function consumeMfaSms(token: string, code: string, userId: string, purpose: 'enroll' | 'login' | 'disable') {
  const hash = sha256(token);
  const attempted = await run("UPDATE mfa_sms_challenges SET attempts=attempts+1 WHERE token_hash=? AND user_id=? AND purpose=? AND status='issued' AND attempts<5 AND expires_at>?", [hash, userId, purpose, nowIso()]);
  if (!attempted.changes) throw badRequest('کد منقضی شده یا تعداد تلاش‌ها تمام شده است.');
  const row = await one<{id:string;code_hash:string;mobile:string}>("SELECT id,code_hash,mobile FROM mfa_sms_challenges WHERE token_hash=? AND status='issued'", [hash]);
  const current = await one<{mobile:string|null;mobile_verified:number;status:string}>('SELECT mobile,mobile_verified,status FROM users WHERE id=?', [userId]);
  if (!row || !current || current.status !== 'active' || !current.mobile_verified || current.mobile !== row.mobile || !safeEqual(row.code_hash, digest(row.id, code))) throw badRequest('کد پیامک صحیح نیست یا شماره تأییدشده تغییر کرده است.');
  const consumed = await run("UPDATE mfa_sms_challenges SET status='used' WHERE id=? AND status='issued' AND expires_at>?", [row.id, nowIso()]);
  if (!consumed.changes) throw badRequest('کد قبلاً استفاده شده است.');
}
