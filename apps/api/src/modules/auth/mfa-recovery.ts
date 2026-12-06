import { one, q, run, nowIso, tx } from '../../db/index.js';
import { hmac, id, numericCode, randomToken, safeEqual, sha256 } from '../../lib/crypto.js';
import { badRequest, forbidden, tooMany } from '../../http/errors.js';
import { env } from '../../env.js';
import { getBool, getString } from '../settings/service.js';
import { sendOtpSms, isValidMobile } from '../sms/provider.js';
import { sendTemplateEmail } from '../email/provider.js';
import { writeAudit } from '../audit/service.js';
import { verifyRecoveryPassword, type UserRow } from './service.js';

interface RecoveryRow {
  id: string; user_id: string; token_hash: string; password_hash_snapshot: string;
  mfa_secret_snapshot: string | null; mfa_method_snapshot: string; mfa_generation_snapshot: number;
  mobile: string; email: string; sms_hash: string; email_hash: string;
  status: string; attempts: number; expires_at: string;
}
function codeHash(id: string, type: string, code: string) {
  if (env.isProd && !env.encryptionKey) throw new Error('APP_ENCRYPTION_KEY is required for recovery');
  return hmac(`${id}:${type}:${code}`, env.encryptionKey || 'pishkan-dev-insecure-key');
}
async function eligible(user: UserRow | null) {
  if (!user || user.kind === 'customer' || user.status !== 'active' || !user.mfa_enabled) return false;
  const role = await one<{code: string}>('SELECT code FROM roles WHERE id = ?', [user.role_id]);
  return Boolean(role && role.code !== 'super_admin');
}

export async function requestMfaRecovery(identifier: string, password: string, ip?: string) {
  const user = await verifyRecoveryPassword(identifier, password, { ip });
  if (!await eligible(user)) throw forbidden('بازیابی این حساب از این مسیر مجاز نیست؛ مدیر کل از کنسول سرور استفاده کند.');
  if (!user.mobile || !user.mobile_verified || !isValidMobile(user.mobile) || !user.email || !user.email_verified) {
    throw forbidden('بازیابی نیازمند شماره موبایل و ایمیل تأییدشده است؛ با مدیر کل تماس بگیرید.');
  }
  if (!(await getBool('sms.enabled')) || !(await getBool('email.enabled')) || (env.isProd && ((await getString('sms.provider')) === 'console' || !(await getString('email.host')).trim()))) {
    throw forbidden('ارسال واقعی پیامک و ایمیل برای بازیابی آماده نیست؛ با مدیر کل تماس بگیرید.');
  }
  const token = randomToken(32), recoveryId = id('mfr'), smsCode = numericCode(6), emailCode = numericCode(6);
  const created = nowIso(), expires = new Date(Date.now() + 10 * 60_000).toISOString();
  await tx(async () => {
    // Serialize the per-account throttle and invalidate earlier outstanding proofs.
    await run('UPDATE users SET updated_at=updated_at WHERE id=?', [user.id]);
    const recent = await one<{c: number}>("SELECT COUNT(*) AS c FROM mfa_recoveries WHERE user_id = ? AND created_at >= ?", [user.id, new Date(Date.now() - 15 * 60_000).toISOString()]);
    if (Number(recent?.c ?? 0) >= 3) throw tooMany('تعداد درخواست‌های بازیابی زیاد است؛ بعداً تلاش کنید.');
    await run("UPDATE mfa_recoveries SET status='cancelled' WHERE user_id = ? AND status IN ('sending','issued','verified')", [user.id]);
    await run(`INSERT INTO mfa_recoveries (id, user_id, token_hash, password_hash_snapshot, mfa_secret_snapshot, mfa_method_snapshot, mfa_generation_snapshot, mobile, email, sms_hash, email_hash, status, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?)`, [recoveryId, user.id, sha256(token), sha256(user.password_hash!), user.mfa_secret, user.mfa_method, user.mfa_generation, user.mobile, user.email!.toLowerCase(), codeHash(recoveryId, 'sms', smsCode), codeHash(recoveryId, 'email', emailCode), created, expires]);
  });
  const sms = await sendOtpSms(user.mobile, smsCode, 'mfa_recovery', { allowVoiceFallback: false });
  if (!sms.ok || sms.channel === 'voice' || (env.isProd && sms.provider === 'console')) {
    await run("UPDATE mfa_recoveries SET status='cancelled' WHERE id=? AND status='sending'", [recoveryId]);
    throw badRequest('ارسال پیامک بازیابی تأیید نشد؛ با مدیر کل تماس بگیرید.');
  }
  const email = await sendTemplateEmail({ to: user.email, template: 'mfa_recovery', variables: { full_name: user.full_name, code: emailCode }, userId: user.id, idempotencyKey: `mfa-recovery:${recoveryId}`, transactional: true });
  if (!email.ok || (env.isProd && email.provider !== 'smtp')) {
    await run("UPDATE mfa_recoveries SET status='cancelled' WHERE id=? AND status='sending'", [recoveryId]);
    throw badRequest('ارسال ایمیل بازیابی تأیید نشد؛ با مدیر کل تماس بگیرید.');
  }
  const issued = await run("UPDATE mfa_recoveries SET status='issued' WHERE id=? AND status='sending'", [recoveryId]);
  if (!issued.changes) throw badRequest('درخواست جایگزین شده است؛ دوباره تلاش کنید.');
  await writeAudit({ actorId: user.id, action: 'auth.mfa_recovery_requested', entityType: 'user', entityId: user.id, ip });
  return { token, expiresAt: expires, ...(!env.isProd && sms.provider === 'console' && email.provider === 'console' ? { debugSmsCode: smsCode, debugEmailCode: emailCode } : {}) };
}

export async function proveMfaRecovery(token: string, smsCode: string, emailCode: string, ip?: string) {
  const hash = sha256(token);
  // Increment outside a transaction so a failed guess cannot roll its attempt back.
  const attempt = await run("UPDATE mfa_recoveries SET attempts=attempts+1 WHERE token_hash=? AND status='issued' AND expires_at>? AND attempts<5", [hash, nowIso()]);
  if (!attempt.changes) throw badRequest('درخواست منقضی شده یا تعداد تلاش‌ها تمام شده است.');
  const row = await one<RecoveryRow>('SELECT * FROM mfa_recoveries WHERE token_hash=?', [hash]);
  if (!row) throw badRequest('درخواست معتبر نیست.');
  const smsMatches = safeEqual(row.sms_hash, codeHash(row.id, 'sms', smsCode));
  const emailMatches = safeEqual(row.email_hash, codeHash(row.id, 'email', emailCode));
  if (!smsMatches || !emailMatches) throw badRequest('کد پیامک یا ایمیل صحیح نیست.');
  const verified = await run("UPDATE mfa_recoveries SET status='verified' WHERE id=? AND status='issued' AND expires_at>?", [row.id, nowIso()]);
  if (!verified.changes) throw badRequest('درخواست قبلاً استفاده شده است.');
  await writeAudit({ actorId: row.user_id, action: 'auth.mfa_recovery_proved', entityType: 'user', entityId: row.user_id, ip });
  return { pendingApproval: true };
}

export async function listMfaRecoveries() {
  return q<{id: string; full_name: string; username: string; created_at: string; expires_at: string}>(
    "SELECT m.id, u.full_name, u.username, m.created_at, m.expires_at FROM mfa_recoveries m JOIN users u ON u.id=m.user_id WHERE m.status='verified' AND m.expires_at>? ORDER BY m.created_at DESC", [nowIso()]);
}

export async function approveMfaRecovery(recoveryId: string, adminId: string, ip?: string) {
  await tx(async () => {
    const admin = await one<{id: string}>("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.kind='admin' AND u.status='active' AND u.mfa_enabled=1 AND r.code='super_admin'", [adminId]);
    if (!admin) throw forbidden('تأیید فقط توسط مدیر کل با ورود دومرحله‌ای فعال مجاز است.');
    // Lock the account before the recovery row, matching request creation's
    // lock order and preventing a PostgreSQL deadlock with a concurrent request.
    const candidate = await one<{user_id:string}>('SELECT user_id FROM mfa_recoveries WHERE id=?', [recoveryId]);
    if (!candidate) throw badRequest('درخواست قابل تأیید نیست یا منقضی شده است.');
    await run('UPDATE users SET updated_at=updated_at WHERE id=?', [candidate.user_id]);
    const claimed = await run("UPDATE mfa_recoveries SET status='approved', approved_by=?, approved_at=? WHERE id=? AND status='verified' AND expires_at>? AND user_id<>?", [adminId, nowIso(), recoveryId, nowIso(), adminId]);
    if (!claimed.changes) throw badRequest('درخواست قابل تأیید نیست یا منقضی شده است.');
    const row = await one<RecoveryRow>('SELECT * FROM mfa_recoveries WHERE id=?', [recoveryId]);
    const user = row ? await one<UserRow>('SELECT * FROM users WHERE id=?', [row.user_id]) : null;
    if (!row || !await eligible(user) || !user?.password_hash || sha256(user.password_hash) !== row.password_hash_snapshot || user.mfa_secret !== row.mfa_secret_snapshot || user.mfa_method !== row.mfa_method_snapshot || user.mfa_generation !== row.mfa_generation_snapshot || user.mobile !== row.mobile || !user.mobile_verified || !user.email_verified || user.email?.toLowerCase() !== row.email) throw badRequest('اطلاعات امنیتی حساب تغییر کرده است؛ درخواست تازه لازم است.');
    await run('UPDATE users SET mfa_secret=NULL, mfa_enabled=0, mfa_generation=mfa_generation+1, mfa_deferrals=5, updated_at=? WHERE id=?', [nowIso(), user.id]);
    await run('UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL', [nowIso(), user.id]);
    await run("UPDATE mfa_recoveries SET status='cancelled' WHERE user_id=? AND id<>? AND status IN ('sending','issued','verified')", [user.id, recoveryId]);
    await writeAudit({ actorId: adminId, action: 'auth.mfa_recovery_approved', entityType: 'user', entityId: user.id, after: { recoveryId }, ip });
  });
  return { approved: true };
}
