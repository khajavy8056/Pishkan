import { one, q, run, nowIso, addHours, tx } from '../../db/index.js';
import { setDiagnosticReason } from '../../lib/request-context.js';
import {
  encryptSecret, decryptSecret, hashPassword, id, randomToken,
  sha256, verifyPassword,
} from '../../lib/crypto.js';
import { DEFAULT_ROLES, expandPermissions, hasPermission } from '../../lib/permissions.js';
import { getBool, getNumber, getString, getJson } from '../settings/service.js';
import { sendOtpSms, isValidMobile, maskMobile, normalizeMobile } from '../sms/provider.js';
import { badRequest, conflict, forbidden, tooMany, unauthorized } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import { logEvent } from '../logging/service.js';
import type { AuthContext, AuthUser } from './types.js';
import { env } from '../../env.js';
import { verifyTotp } from './totp.js';
import { createOtpCode } from './otp-code.js';
import { sendMfaSms, consumeMfaSms } from './mfa-sms.js';
import { recordAttribution, qualifyInvitation, validateReferral } from '../referrals/service.js';
import { validNationalId } from '../profiles/service.js';

/* -------------------------------------------------------------------------- */
/*                                   types                                    */
/* -------------------------------------------------------------------------- */

export interface UserRow {
  id: string;
  kind: 'customer' | 'staff' | 'admin';
  role_id: string | null;
  mobile: string | null;
  mobile_verified: number;
  sms_marketing_opt_out: number;
  email_verified?: number;
  email: string | null;
  username: string | null;
  password_hash: string | null;
  full_name: string;
  national_id: string | null;
  status: string;
  avatar_file_id: string | null;
  avatar_preset: number | null;
  mfa_secret: string | null;
  mfa_enabled: number;
  mfa_deferrals: number;
  mfa_method: 'totp' | 'sms';
  mfa_generation: number;
  must_change_password: number;
  last_login_at: string | null;
  failed_attempts: number;
  locked_until: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClientInfo { ip?: string; userAgent?: string }

/* -------------------------------------------------------------------------- */
/*                                 user helpers                               */
/* -------------------------------------------------------------------------- */

export async function findUserById(userId: string): Promise<UserRow | null> {
  return one<UserRow>('SELECT * FROM users WHERE id = ?', [userId]);
}

export async function findUserByMobile(mobile: string, kind: 'customer' | 'staff' | 'admin' = 'customer'): Promise<UserRow | null> {
  return one<UserRow>('SELECT * FROM users WHERE kind = ? AND mobile = ?', [kind, normalizeMobile(mobile)]);
}

export async function findUserByUsername(username: string, kinds?: ('customer' | 'staff' | 'admin')[]): Promise<UserRow | null> {
  const value = String(username ?? '').trim().toLowerCase();
  if (!value) return null;
  if (kinds?.length) {
    const marks = kinds.map(() => '?').join(', ');
    return one<UserRow>(`SELECT * FROM users WHERE (LOWER(username) = ? OR LOWER(email) = ?) AND kind IN (${marks})`, [value, value, ...kinds]);
  }
  return one<UserRow>('SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?', [value, value]);
}

async function roleOf(user: UserRow): Promise<{ code: string; name: string; permissions: string[] | '*' } | null> {
  if (!user.role_id) return null;
  const role = await one<{ code: string; name: string; permissions: string }>(
    'SELECT code, name, permissions FROM roles WHERE id = ?', [user.role_id],
  );
  if (!role) return null;
  let perms: string[] | '*' = [];
  try {
    const parsed = JSON.parse(role.permissions || '[]');
    perms = parsed === '*' ? '*' : expandPermissions(Array.isArray(parsed) ? parsed : []);
  } catch {
    perms = [];
  }
  // A modified role row (including a wildcard) must never widen the technical
  // role beyond its reviewed capabilities. Changes to defaults are intentional.
  if (role.code === 'technical_lead') {
    const allowed = DEFAULT_ROLES.find((r) => r.code === 'technical_lead')!.permissions as string[];
    perms = perms === '*' ? allowed : perms.filter((p) => allowed.includes(p));
  }
  return { code: role.code, name: role.name, permissions: perms };
}

export async function authContextFor(user: UserRow, sessionId: string): Promise<AuthContext> {
  const role = await roleOf(user);
  const permissions = user.kind === 'customer' ? [] : role?.permissions ?? [];
  return {
    sessionId,
    permissions,
    user: {
      id: user.id,
      kind: user.kind,
      roleCode: role?.code ?? null,
      roleName: role?.name ?? null,
      fullName: user.full_name,
      mobile: user.mobile,
      email: user.email,
      username: user.username,
    },
  };
}

export function publicUser(user: UserRow) {
  return {
    id: user.id,
    kind: user.kind,
    fullName: user.full_name,
    mobile: user.mobile,
    mobileVerified: Boolean(user.mobile_verified),
    ...(user.kind === 'customer' ? { smsMarketingOptOut: Boolean(user.sms_marketing_opt_out) } : {}),
    email: user.email,
    emailVerified: Boolean(user.email_verified),
    username: user.username,
    nationalId: user.national_id,
    status: user.status,
    mfaEnabled: Boolean(user.mfa_enabled),
    mustChangePassword: Boolean(user.must_change_password),
    lastLoginAt: user.last_login_at,
    createdAt: user.created_at,
    // The app needs both halves of the face: an uploaded photo wins, and the
    // preset is what it draws when there is none. Neither was ever sent, which
    // is why every customer showed the same fallback face.
    avatar: {
      preset: Number(user.avatar_preset ?? 0),
      photoUrl: user.avatar_file_id ? `/api/files/${user.avatar_file_id}` : '',
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                  sessions                                  */
/* -------------------------------------------------------------------------- */

async function sessionTtlHours(kind: UserRow['kind']): Promise<number> {
  if (kind === 'customer') return (await getNumber('auth.session_ttl_hours')) || env.sessionTtlHours;
  return Math.min(24, Math.max(1, (await getNumber('auth.staff_session_ttl_hours')) || 24));
}

export async function createSession(userId: string, client: ClientInfo): Promise<{ token: string; sessionId: string; expiresAt: string }> {
  return tx(async () => {
    const token = randomToken(32);
    const sessionId = id('ses');
    const owner = await findUserById(userId);
    if (!owner) throw unauthorized();
    const now = nowIso();
    const expiresAt = addHours(await sessionTtlHours(owner.kind));

    // Enforce maximum concurrent sessions. Evict oldest active sessions first so
    // a new login always succeeds, while stale devices are signed out.
    const configuredMax = await getNumber('security.max_sessions_per_user');
    const maxSessions = Number.isFinite(configuredMax) ? Math.min(50, Math.max(1, Math.floor(configuredMax))) : 10;
    const active = await q<{ id: string }>(
      'SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at ASC',
      [userId, now],
    );
    if (active.length >= maxSessions) {
      const drop = active.slice(0, active.length - maxSessions + 1).map((s) => s.id);
      if (drop.length > 0) {
        const placeholders = drop.map(() => '?').join(', ');
        await run(`UPDATE sessions SET revoked_at = ? WHERE id IN (${placeholders}) AND revoked_at IS NULL`, [now, ...drop]);
      }
    }

    await run(
      `INSERT INTO sessions (id, user_id, token_hash, ip, user_agent, created_at, expires_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [sessionId, userId, sha256(token), client.ip ?? null, (client.userAgent ?? '').slice(0, 400), now, expiresAt, now],
    );
    await run('UPDATE users SET last_login_at = ? WHERE id = ?', [now, userId]);
    return { token, sessionId, expiresAt };
  });
}

/** Serialize first-factor-only staff login against MFA enrollment. */
async function createStaffFirstFactorSession(user: UserRow, client: ClientInfo, firstFactor: 'password' | 'otp') {
  return tx(async () => {
    // This conditional write takes the same row lock as enrollment on Postgres;
    // SQLite serializes writers. A login that observed stale MFA state cannot
    // create a new unrestricted session after enrollment revokes old ones.
    const eligible = firstFactor === 'password'
      ? await run("UPDATE users SET mfa_enabled=mfa_enabled WHERE id=? AND mfa_enabled=0 AND status='active' AND COALESCE(password_hash, '')=?", [user.id, user.password_hash ?? ''])
      : await run("UPDATE users SET mfa_enabled=mfa_enabled WHERE id=? AND mfa_enabled=0 AND status='active' AND mobile=? AND mobile_verified=1", [user.id, user.mobile]);
    if (!eligible.changes) throw unauthorized('وضعیت امنیتی حساب تغییر کرده است؛ دوباره وارد شوید.');
    return createSession(user.id, client);
  });
}

export async function resolveSession(token: string, client: ClientInfo = {}): Promise<AuthContext | null> {
  if (!token) return null;
  const session = await one<{ id: string; user_id: string; expires_at: string; created_at: string; revoked_at: string | null; ip: string | null; mfa_enrollment_state: number; last_seen_at: string | null }>(
    'SELECT id, user_id, expires_at, created_at, revoked_at, ip, mfa_enrollment_state, last_seen_at FROM sessions WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!session) { setDiagnosticReason('session_unknown'); return null; }
  if (session.revoked_at) { setDiagnosticReason('session_revoked'); return null; }
  if (new Date(session.expires_at).getTime() <= Date.now()) { setDiagnosticReason('session_expired'); return null; }

  const user = await findUserById(session.user_id);
  if (!user || user.status === 'suspended') { setDiagnosticReason('session_user_unavailable'); return null; }
  const createdAt = Date.parse(session.created_at);
  const policyExpires = createdAt + (await sessionTtlHours(user.kind)) * 3_600_000;
  if (!Number.isFinite(policyExpires)) { setDiagnosticReason('session_invalid'); return null; }
  const storedExpires = Date.parse(session.expires_at);
  if (!Number.isFinite(storedExpires)) { setDiagnosticReason('session_invalid'); return null; }
  if (policyExpires < storedExpires) {
    const shortened = new Date(policyExpires).toISOString();
    await run('UPDATE sessions SET expires_at=? WHERE id=? AND expires_at>?', [shortened, session.id, shortened]);
  }
  if (policyExpires <= Date.now()) { setDiagnosticReason('session_expired'); return null; }

  if (await getBool('security.bind_session_to_ip')) {
    if (session.ip && client.ip && session.ip !== client.ip) { setDiagnosticReason('session_ip_changed'); return null; }
  }

  // Cheap last-seen update (throttled to 5 minutes) to reduce write pressure.
  const lastSeen = session.last_seen_at ? Date.parse(session.last_seen_at) : NaN;
  if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > 300_000) {
    try { await run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', [nowIso(), session.id]); } catch { /* non-critical */ }
  }

  const context = await authContextFor(user, session.id);
  const policy = user.kind !== 'customer' && ((await getBool('auth.staff_mfa_required')) || ((await getBool('security.require_mfa_finance')) && ['super_admin', 'manager', 'accountant'].includes(context.user.roleCode ?? '')));
  context.mfaEnrollmentPending = Boolean(policy && !user.mfa_enabled && Number(session.mfa_enrollment_state) !== 2);
  return context;
}

export async function revokeSession(sessionId: string): Promise<void> {
  await run('UPDATE sessions SET revoked_at = ? WHERE id = ?', [nowIso(), sessionId]);
}

export async function revokeAllSessions(userId: string, exceptSessionId?: string): Promise<number> {
  const res = exceptSessionId
    ? await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', [nowIso(), userId, exceptSessionId])
    : await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [nowIso(), userId]);
  return res.changes;
}

export async function activeSessions(userId: string) {
  const rows = await q(
    `SELECT id, ip, user_agent, created_at, expires_at, last_seen_at
     FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
     ORDER BY last_seen_at DESC`,
    [userId, nowIso()],
  );
  return rows.map((r) => ({
    id: r.id, ip: r.ip, userAgent: r.user_agent, createdAt: r.created_at,
    expiresAt: r.expires_at, lastSeenAt: r.last_seen_at,
  }));
}

/* -------------------------------------------------------------------------- */
/*                                   login                                    */
/* -------------------------------------------------------------------------- */

async function logLogin(input: { userId?: string | null; actorName?: string | null; identifier: string; method: string; success: boolean; reason?: string; client: ClientInfo }) {
  // Routine successful authentication/OTP requests are not operational events.
  // Existing historical login_events are untouched; future success counts no
  // longer accumulate. Failure records still feed lockout/security diagnostics.
  if (input.success) return;
  // Sending an OTP does not establish a session. Never report it as a login.
  const otpRequest = input.method === 'otp-request';
  const action = otpRequest ? 'auth.otp.request.failure' : 'auth.login.failure';
  await logEvent({
    level: 'WARNING',
    category: 'auth', action,
    result: 'failure',
    actorId: input.userId ?? null, actorName: input.actorName ?? null,
    ip: input.client.ip ?? null,
    errorCode: otpRequest ? 'otp_delivery_failed' : (input.reason && /^[a-z_]{1,50}$/.test(input.reason) ? input.reason : 'auth_failed'),
    message: otpRequest ? 'OTP SMS delivery failed.' : 'Login attempt failed.',
    // Provider errors can contain arbitrary text; do not copy them into logs.
    details: { method: input.method, reason: otpRequest ? null : (input.reason ?? null) },
  });
  await run(
    `INSERT INTO login_events (id, user_id, identifier, method, success, reason, ip, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id('lg'), input.userId ?? null, String(input.identifier).slice(0, 100), input.method,
      input.success ? 1 : 0, input.reason ?? null, input.client.ip ?? null,
      (input.client.userAgent ?? '').slice(0, 400), nowIso(),
    ],
  );
  // Guard: failed credential attempts feed the brute-force detector. An
  // otp-request failure is an SMS delivery problem, not an attack signal.
  if (!input.success && input.method !== 'otp-request') {
    void import('../guard/detectors.js')
      .then(({ observeAuthFailure }) => observeAuthFailure(input.client.ip, input.identifier, input.method))
      .catch(() => undefined);
  }
}

async function registerFailure(user: UserRow | null) {
  if (!user) return;
  const attempts = Number(user.failed_attempts) + 1;
  const max = await getNumber('auth.max_login_attempts');
  const lockMinutes = await getNumber('auth.lockout_minutes');
  const lockedUntil = attempts >= max ? new Date(Date.now() + lockMinutes * 60_000).toISOString() : null;
  await run('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?', [lockedUntil ? 0 : attempts, lockedUntil, user.id]);
}

function assertNotLocked(user: UserRow) {
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    const minutes = Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 60000);
    throw tooMany(`حساب شما به دلیل تلاش‌های ناموفق تا ${minutes} دقیقه آینده قفل است.`);
  }
}

function assertActive(user: UserRow) {
  if (user.status === 'suspended') throw forbidden('حساب کاربری شما غیرفعال شده است. با دفتر تماس بگیرید.');
  if (user.status === 'pending') throw forbidden('حساب شما در انتظار تأیید توسط دفتر است.');
}

/** First factor for recovery, with the same account lockout as normal login. */
export async function verifyRecoveryPassword(identifier: string, password: string, client: ClientInfo): Promise<UserRow> {
  const user = await findUserByUsername(identifier, ['staff', 'admin']);
  if (!user) throw unauthorized('نام کاربری یا رمز عبور صحیح نیست.');
  assertNotLocked(user);
  assertActive(user);
  if (!await verifyPassword(password, user.password_hash)) {
    await registerFailure(user);
    await logLogin({ userId: user.id, actorName: user.full_name, identifier, method: 'mfa-recovery-password', success: false, reason: 'bad_password', client });
    throw unauthorized('نام کاربری یا رمز عبور صحیح نیست.');
  }
  await run('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?', [user.id]);
  return user;
}

/* --------------------------------- OTP ------------------------------------ */

export async function requestOtp(
  mobileRaw: string,
  purpose: 'login' | 'register' | 'reset' | 'verify' | 'customer',
  client: ClientInfo,
  requestedKind?: 'customer' | 'staff',
  options: { channel?: 'sms' | 'voice' } = {},
) {
  const mobile = normalizeMobile(mobileRaw);
  if (!isValidMobile(mobile)) throw badRequest('شماره موبایل را به شکل ۰۹۱۲۳۴۵۶۷۸۹ وارد کنید.');

  const staffAccount = await one<UserRow>("SELECT * FROM users WHERE mobile=? AND kind IN ('staff','admin')", [mobile]);
  // Audience separation: the entrance (customer vs staff door) decides which
  // account family an OTP may ever touch. We never "helpfully" switch doors.
  const kind = requestedKind ?? 'customer';
  if (kind === 'customer' && purpose === 'reset') throw forbidden('مشتریان رمز عبور ندارند؛ فقط با کد یک‌بارمصرف وارد می‌شوند.');
  if (kind === 'staff' && purpose !== 'login' && purpose !== 'verify') throw forbidden('برای کارکنان این روش ورود در دسترس نیست.');
  if (kind === 'staff' && (!staffAccount || (purpose !== 'verify' && !staffAccount.mobile_verified))) throw forbidden('ورود پیامکی کارکنان نیازمند حساب و شماره تأییدشده است.');

  const registrationOpen = await getBool('auth.customer_registration_open');
  const existing = await findUserByMobile(mobile, 'customer');
  // The public customer entrance sends one phone-first request. Account lookup
  // chooses the internal OTP purpose without exposing separate login/signup
  // forms to customers.
  const effectivePurpose = kind === 'customer' && purpose === 'customer'
    ? (existing ? 'login' : 'register')
    : purpose;
  const otpEnabled = kind === 'customer' || await getBool('auth.staff_otp_enabled');
  if (!otpEnabled && effectivePurpose !== 'verify') throw forbidden('ورود با کد یک‌بارمصرف در حال حاضر فعال نیست.');

  if (kind === 'customer' && effectivePurpose === 'register') {
    if (!registrationOpen) throw forbidden('ثبت‌نام عمومی در حال حاضر غیرفعال است.');
    if (existing) throw conflict('حسابی با این شماره موبایل قبلاً ثبت شده است؛ وارد شوید.');
  }
  if (kind === 'customer' && effectivePurpose === 'login' && !existing) {
    throw forbidden(registrationOpen
      ? 'حسابی با این شماره یافت نشد. برای ساخت حساب، از بخش ورود با شماره موبایل استفاده کنید.'
      : 'حسابی با این شماره یافت نشد. برای ایجاد حساب با دفتر تماس بگیرید.');
  }
  if (effectivePurpose === 'reset' && !existing) throw badRequest('حسابی برای بازیابی یافت نشد.');

  const resendSeconds = await getNumber('auth.otp_resend_seconds');
  const recent = await one<{ created_at: string; delivery_status: string | null }>(
    `SELECT o.created_at,
      (SELECT s.status FROM sms_logs s WHERE s.mobile=o.mobile AND s.purpose=o.purpose AND s.created_at>=o.created_at ORDER BY s.created_at DESC LIMIT 1) AS delivery_status
     FROM otp_codes o WHERE o.mobile=? AND o.purpose=? AND o.account_kind=? ORDER BY o.created_at DESC LIMIT 1`,
    [mobile, effectivePurpose, kind],
  );
  if (recent && !['failed', 'skipped'].includes(String(recent.delivery_status ?? ''))) {
    const elapsed = (Date.now() - new Date(recent.created_at).getTime()) / 1000;
    if (elapsed < resendSeconds) {
      throw tooMany(`برای ارسال مجدد کد، ${Math.ceil(resendSeconds - elapsed)} ثانیه دیگر صبر کنید.`);
    }
  }

  const dailyLimit = await getNumber('auth.otp_daily_limit');
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const todayCount = await one<{ c: number }>(
    'SELECT COUNT(*) AS c FROM otp_codes WHERE mobile = ? AND created_at >= ?',
    [mobile, dayStart.toISOString()],
  );
  if (Number(todayCount?.c ?? 0) >= dailyLimit) {
    throw tooMany('تعداد درخواست کد برای این شماره امروز به سقف رسیده است. فردا تلاش کنید.');
  }

  const { code, codeLength } = await createOtpCode();
  const ttl = await getNumber('auth.otp_ttl_seconds');
  const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
  const maxAttempts = await getNumber('auth.otp_max_attempts');

  // invalidate previous codes for the same purpose
  await run('UPDATE otp_codes SET consumed_at = ? WHERE mobile = ? AND purpose = ? AND account_kind = ? AND consumed_at IS NULL', [nowIso(), mobile, effectivePurpose, kind]);
  const otpId = id('otp');
  await run(
    `INSERT INTO otp_codes (id, mobile, code_hash, purpose, attempts, max_attempts, expires_at, ip, created_at, account_kind)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    [otpId, mobile, sha256(`${mobile}:${code}`), effectivePurpose, maxAttempts, expiresAt, client.ip ?? null, nowIso(), kind],
  );

  const result = await sendOtpSms(mobile, code, effectivePurpose, { channel: options.channel });
  await logLogin({ identifier: mobile, method: 'otp-request', success: result.ok, reason: result.error, client });

  // The code is only echoed when no real transport is configured (local dev and
  // the console/simulator provider). A live SMS provider never leaks it.
  const smsEnabled = await getBool('sms.enabled');
  const providerName = await getString('sms.provider');
  const debugCode = (!smsEnabled || providerName === 'console') && !env.isProd ? code : undefined;

  return {
    sent: result.ok,
    channel: result.channel ?? options.channel ?? 'sms',
    ...(kind === 'customer' && purpose === 'customer' ? { flow: effectivePurpose === 'register' ? 'register' : 'login' } : {}),
    smsEnabled,
    expiresIn: ttl,
    resendIn: result.ok ? resendSeconds : 0,
    codeLength,
    maskedMobile: maskMobile(mobile),
    error: result.ok ? undefined : result.error,
    debugCode,
  };
}

export async function verifyOtpAndLogin(
  mobileRaw: string,
  codeRaw: string,
  client: ClientInfo,
  options: { purpose?: 'login' | 'register' | 'reset' | 'verify'; kind?: 'customer' | 'staff'; staffKinds?: ('staff' | 'admin')[]; existingSession?: { userId: string; sessionId: string } } = {},
): Promise<{ context: AuthContext | null; token: string; expiresAt: string; isNewUser: boolean; requiresApproval?: boolean; mfaRequired?:boolean;mfaToken?:string;mfaMode?:'totp' }> {
  const mobile = normalizeMobile(mobileRaw);
  const purpose = options.purpose ?? 'login';
  if (!isValidMobile(mobile)) throw badRequest('شماره موبایل معتبر نیست.');
  const code = normalizeOtp(codeRaw);
  if (!/^\d{6}$/.test(code)) throw badRequest('کد تأیید باید دقیقاً شش رقم باشد.');

  const staffAccount = await one<UserRow>("SELECT * FROM users WHERE mobile=? AND kind IN ('staff','admin')", [mobile]);
  const customerAccount = await findUserByMobile(mobile, 'customer');
  const kind = options.kind ?? 'customer';
  // Register/reset codes are never staff login credentials, and customer
  // password recovery is not a supported flow under the phone-OTP-only policy.
  if (kind === 'staff' && purpose !== 'login' && purpose !== 'verify') throw forbidden('برای کارکنان این روش ورود در دسترس نیست.');
  if (kind === 'customer' && purpose === 'reset') throw forbidden('مشتریان رمز عبور ندارند؛ فقط با کد یک‌بارمصرف وارد می‌شوند.');
  if (purpose === 'register') throw badRequest('کد ثبت‌نام را فقط در مرحلهٔ تکمیل ثبت‌نام با OTP تأیید کنید.');
  if (kind === 'staff' && purpose !== 'verify' && !(await getBool('auth.staff_otp_enabled'))) throw forbidden('ورود با رمز یک‌بارمصرف غیرفعال است.');
  if (kind === 'customer' && purpose === 'login' && !customerAccount) {
    throw forbidden('حسابی با این شماره یافت نشد. برای ساخت حساب، از بخش ثبت‌نام استفاده کنید.');
  }

  const record = await one<{
    id: string; code_hash: string; attempts: number; max_attempts: number; expires_at: string; consumed_at: string | null;
  }>(
    'SELECT id, code_hash, attempts, max_attempts, expires_at, consumed_at FROM otp_codes WHERE mobile = ? AND purpose = ? AND account_kind = ? ORDER BY created_at DESC LIMIT 1',
    [mobile, purpose, kind],
  );
  if (!record) throw badRequest('کدی برای این شماره ثبت نشده است. ابتدا درخواست کد بدهید.');
  if (record.consumed_at) throw badRequest('این کد قبلاً استفاده شده است. کد جدید درخواست کنید.');
  if (new Date(record.expires_at).getTime() < Date.now()) throw badRequest('کد ارسال‌شده منقضی شده است. کد جدید درخواست کنید.');
  if (Number(record.attempts) >= Number(record.max_attempts)) throw tooMany('تعداد تلاش‌های این کد به پایان رسیده است. کد جدید درخواست کنید.');

  if (sha256(`${mobile}:${code}`) !== record.code_hash) {
    await run('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', [record.id]);
    await logLogin({ identifier: mobile, method: 'otp-verify', success: false, reason: 'wrong_code', client });
    throw badRequest('کد واردشده صحیح نیست.');
  }

  if (purpose === 'verify' && (!options.existingSession || (kind === 'staff' ? staffAccount : customerAccount)?.id !== options.existingSession.userId)) {
    throw forbidden('شماره متعلق به حساب جاری نیست.');
  }

  const consumed = await run('UPDATE otp_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts', [nowIso(), record.id]);
  if (!consumed.changes) throw conflict('کد قبلاً مصرف شده است.');

  let user = kind === 'staff' ? staffAccount : customerAccount;
  // Preserve the optional internal staff lookup for trusted callers, while a
  // public customer OTP can never create an empty account as a side effect.
  if (!user && kind === 'staff' && options.staffKinds?.length) {
    user = await one<UserRow>('SELECT * FROM users WHERE mobile = ? AND kind IN (?, ?)', [mobile, 'staff', 'admin']);
  }
  if (!user) throw unauthorized('حسابی با این شماره یافت نشد. برای ساخت حساب، از بخش ثبت‌نام استفاده کنید.');
  if (kind === 'staff' && (purpose !== 'verify' && !user.mobile_verified)) throw forbidden('شماره کارکنان تأیید نشده است.');

  const verified = purpose === 'verify'
    ? await run('UPDATE users SET mobile_verified = 1 WHERE id = ? AND mobile = ?', [user.id, mobile])
    : await run('UPDATE users SET mobile_verified = 1 WHERE id = ?', [user.id]);
  if (!verified.changes) throw conflict('شماره حساب تغییر کرده است؛ دوباره کد درخواست کنید.');
  const isNewUser = false;

  if (!user) throw unauthorized('ورود ناموفق بود.');
  if (purpose === 'verify' && (!options.existingSession || options.existingSession.userId !== user.id)) throw forbidden('شماره متعلق به حساب جاری نیست.');
  if (user.kind === 'customer') {
    try { await qualifyInvitation(user.id); } catch (error) { console.error('Referral qualification/payment needs retry'); }
  }
  assertNotLocked(user);
  assertActive(user);
  // A mobile ownership proof is not a login credential. Never mint another
  // session from a previously authenticated (possibly concurrently revoked) one.
  if (purpose === 'verify' && options.existingSession) {
    return { context: await authContextFor(user, options.existingSession.sessionId), token: '', expiresAt: '', isNewUser: false };
  }

  if(user.kind!=='customer' && purpose==='login' && user.mfa_enabled){
    if (user.mfa_method === 'sms') throw forbidden('برای ورود با تأیید دومرحله‌ای پیامکی، از نام کاربری و رمز عبور استفاده کنید.');
    if(!user.mfa_secret)throw forbidden('ثبت‌نام تأیید دومرحله‌ای لازم است.');
    return {context:null as any,token:'',expiresAt:'',isNewUser:false,mfaRequired:true,mfaToken:mfaTicket(user, 'totp'),mfaMode:'totp'};
  }
  await run('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
  const session = user.kind === 'customer' ? await createSession(user.id, client) : await createStaffFirstFactorSession(user, client, 'otp');
  await logLogin({ userId: user.id, actorName: user.full_name, identifier: mobile, method: 'otp', success: true, client });
  const fresh = await findUserById(user.id);
  return { context: await authContextFor(fresh!, session.sessionId), token: session.token, expiresAt: session.expiresAt, isNewUser };
}

/** Verify an OTP issued with purpose=register and return a short-lived,
 * single-use grant. No account or session is created until profile completion. */
export async function verifyOtpRegistration(mobileRaw: string, codeRaw: string, client: ClientInfo) {
  const mobile = normalizeMobile(mobileRaw);
  const code = normalizeOtp(codeRaw);
  if (!isValidMobile(mobile)) throw badRequest('شماره موبایل معتبر نیست.');
  if (!/^\d{6}$/.test(code)) throw badRequest('کد تأیید باید دقیقاً شش رقم باشد.');
  if (!(await getBool('auth.customer_registration_open'))) throw forbidden('ثبت‌نام عمومی در حال حاضر غیرفعال است.');
  if (await findUserByMobile(mobile, 'customer')) throw conflict('حسابی با این شماره موبایل قبلاً ثبت شده است؛ وارد شوید.');

  const record = await one<{ id: string; code_hash: string; attempts: number; max_attempts: number; expires_at: string; consumed_at: string | null }>(
    "SELECT id, code_hash, attempts, max_attempts, expires_at, consumed_at FROM otp_codes WHERE mobile=? AND purpose='register' AND account_kind='customer' ORDER BY created_at DESC LIMIT 1",
    [mobile],
  );
  if (!record) throw badRequest('کد ثبت‌نامی برای این شماره ثبت نشده است. ابتدا کد را درخواست کنید.');
  if (record.consumed_at) throw badRequest('این کد قبلاً استفاده شده است. کد جدید درخواست کنید.');
  if (new Date(record.expires_at).getTime() < Date.now()) throw badRequest('کد ثبت‌نام منقضی شده است. کد جدید درخواست کنید.');
  if (Number(record.attempts) >= Number(record.max_attempts)) throw tooMany('تعداد تلاش‌های این کد به پایان رسیده است. کد جدید درخواست کنید.');
  if (sha256(`${mobile}:${code}`) !== record.code_hash) {
    await run('UPDATE otp_codes SET attempts=attempts+1 WHERE id=? AND consumed_at IS NULL', [record.id]);
    await logLogin({ identifier: mobile, method: 'otp-register-verify', success: false, reason: 'wrong_code', client });
    throw badRequest('کد واردشده صحیح نیست.');
  }

  const registrationToken = randomToken(32);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  await tx(async () => {
    const consumed = await run('UPDATE otp_codes SET consumed_at=? WHERE id=? AND consumed_at IS NULL AND attempts<max_attempts', [now, record.id]);
    if (!consumed.changes) throw conflict('کد قبلاً مصرف شده است.');
    await run('UPDATE auth_registration_tickets SET consumed_at=? WHERE mobile=? AND consumed_at IS NULL', [now, mobile]);
    await run('DELETE FROM auth_registration_tickets WHERE expires_at<? OR consumed_at<?', [now, new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString()]);
    await run('INSERT INTO auth_registration_tickets(id,token_hash,mobile,expires_at,ip,created_at) VALUES(?,?,?,?,?,?)', [
      id('art'), sha256(registrationToken), mobile, expiresAt, client.ip ?? null, now,
    ]);
  });
  await logLogin({ identifier: mobile, method: 'otp-register-verify', success: true, client });
  return { registrationToken, expiresIn: 900, maskedMobile: maskMobile(mobile) };
}

/** Latest server-side intent associated with a unified customer phone flow. */
export async function customerOtpVerificationPurpose(mobileRaw: string): Promise<'login' | 'register'> {
  const mobile = normalizeMobile(mobileRaw);
  if (!isValidMobile(mobile)) throw badRequest('شماره موبایل معتبر نیست.');
  const latest = await one<{ purpose: string }>(
    "SELECT purpose FROM otp_codes WHERE mobile=? AND account_kind='customer' AND purpose IN ('login','register') ORDER BY created_at DESC LIMIT 1",
    [mobile],
  );
  if (latest?.purpose !== 'login' && latest?.purpose !== 'register') throw badRequest('کدی برای این شماره ثبت نشده است. ابتدا درخواست کد بدهید.');
  return latest.purpose;
}

/** The single customer verifier routes an issued code to login or signup. */
export async function verifyCustomerOtp(mobile: string, code: string, client: ClientInfo) {
  const purpose = await customerOtpVerificationPurpose(mobile);
  if (purpose === 'register') {
    return { flow: 'register' as const, ...await verifyOtpRegistration(mobile, code, client) };
  }
  return { flow: 'login' as const, ...await verifyOtpAndLogin(mobile, code, client, { purpose: 'login', kind: 'customer' }) };
}

/** Finish a phone-verified customer registration with profile fields only —
 * this contract intentionally has no username or password. */
export async function completeOtpRegistration(input: {
  registrationToken: string;
  fullName?: string;
  email?: string;
  nationalId?: string;
  cityId?: string;
  referralCode?: string;
}, client: ClientInfo) {
  if (!(await getBool('auth.customer_registration_open'))) throw forbidden('ثبت‌نام عمومی در حال حاضر غیرفعال است.');
  const ticket = await one<{ mobile: string; expires_at: string; consumed_at: string | null }>(
    'SELECT mobile, expires_at, consumed_at FROM auth_registration_tickets WHERE token_hash=?', [sha256(input.registrationToken)],
  );
  if (!ticket || ticket.consumed_at || new Date(ticket.expires_at).getTime() <= Date.now()) {
    throw unauthorized('مهلت تأیید شماره تمام شده است؛ دوباره کد ثبت‌نام درخواست کنید.');
  }
  const mobile = normalizeMobile(ticket.mobile);
  const fullName = String(input.fullName ?? '').trim().replace(/\s+/g, ' ');
  const email = String(input.email ?? '').trim().toLowerCase() || undefined;
  const nationalId = normalizeOtp(String(input.nationalId ?? '').trim()) || undefined;
  if ((fullName && fullName.length < 3) || fullName.length > 120) throw badRequest('نام و نام خانوادگی را کامل وارد کنید.');
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw badRequest('ایمیل معتبر وارد کنید.');
  if (nationalId && !validNationalId(nationalId)) throw badRequest('کد ملی معتبر نیست. اعتبار قالب، اثبات هویت نیست.');
  const cityId = String(input.cityId ?? '').trim() || undefined;
  const city = cityId ? await one<{ id: string; name: string; province: string }>(
    'SELECT id, name, province FROM cities WHERE id=? AND is_active=1', [cityId],
  ) : null;
  if (cityId && !city) throw badRequest('شهر را از فهرست انتخاب کنید.');
  if (input.referralCode) await validateReferral(input.referralCode, mobile);

  const userId = id('usr');
  const ts = nowIso();
  const requireApproval = await getBool('auth.customer_require_approval');
  await tx(async () => {
    const consumed = await run(
      'UPDATE auth_registration_tickets SET consumed_at=? WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?',
      [ts, sha256(input.registrationToken), ts],
    );
    if (!consumed.changes) throw conflict('این مرحلهٔ ثبت‌نام قبلاً تکمیل شده یا مهلت آن تمام شده است.');
    if (await findUserByMobile(mobile, 'customer')) throw conflict('حسابی با این شماره موبایل قبلاً ثبت شده است؛ وارد شوید.');
    if (email && await one('SELECT id FROM users WHERE LOWER(email)=?', [email])) throw conflict('این ایمیل قبلاً برای حساب دیگری ثبت شده است.');
    await run(
      `INSERT INTO users (id,kind,mobile,mobile_verified,email,full_name,national_id,status,created_at,updated_at)
       VALUES(?,'customer',?,1,?,?,?,?,?,?)`,
      [userId, mobile, email ?? null, fullName, nationalId ?? null, requireApproval ? 'pending' : 'active', ts, ts],
    );
    await run(
      'INSERT INTO customer_profiles (user_id,city_id,city,province,extra,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      [userId, city?.id ?? null, city?.name ?? null, city?.province ?? null, '{}', ts, ts],
    );
    await recordAttribution(input.referralCode, userId, mobile);
  });

  await writeAudit({ actorId: userId, actorName: fullName, action: 'customer.self_register', entityType: 'user', entityId: userId, ip: client.ip });
  try { await qualifyInvitation(userId); } catch { console.error('Referral qualification/payment needs retry'); }
  if (requireApproval) return { userId, requiresApproval: true };

  const user = await findUserById(userId);
  const session = await createSession(userId, client);
  return {
    userId,
    requiresApproval: false,
    context: await authContextFor(user!, session.sessionId),
    token: session.token,
    expiresAt: session.expiresAt,
  };
}

function normalizeOtp(value: string): string {
  return String(value ?? '').replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/\D/g, '');
}

/* ------------------------------ password login ----------------------------- */

export async function passwordLogin(
  identifier: string,
  password: string,
  client: ClientInfo,
  audience: 'customer' | 'staff',
): Promise<{ context: AuthContext; token: string; expiresAt: string; mfaRequired?: boolean; mfaToken?: string; mfaMode?: 'totp' | 'otp'; mfaDebugCode?: string }> {
  if (audience === 'customer') throw forbidden('ورود مشتریان فقط با شماره موبایل و کد یک‌بارمصرف شش‌رقمی انجام می‌شود.');
  const ident = String(identifier ?? '').trim();
  if (!ident || !password) throw badRequest('نام کاربری و رمز عبور الزامی است.');

  // Customer credentials have been rejected above; the remaining password
  // audience is exclusively staff/admin.
  const kinds: ('staff' | 'admin')[] = ['staff', 'admin'];
  const byMobile = isValidMobile(ident)
    ? await one<UserRow>("SELECT * FROM users WHERE mobile = ? AND kind IN ('staff','admin')", [normalizeMobile(ident)])
    : null;
  let user = byMobile;
  if (!user) {
    user = await findUserByUsername(ident, kinds);
    if (!user) {
      const otherDoor = await findUserByUsername(ident);
      if (otherDoor) {
        await logLogin({ userId: otherDoor.id, actorName: otherDoor.full_name, identifier: ident, method: 'password', success: false, reason: 'wrong_audience', client });
      }
    }
  }
  if (!user) {
    await logLogin({ identifier: ident, method: 'password', success: false, reason: 'unknown_user', client });
    throw unauthorized('نام کاربری یا رمز عبور صحیح نیست.');
  }

  const recoveryRole=user.role_id?await one<any>('SELECT code FROM roles WHERE id=?',[user.role_id]):null;
  if (user.kind !== 'customer' && recoveryRole?.code!=='super_admin' && !(await getBool('auth.staff_password_login'))) {
    throw forbidden('ورود کارکنان با رمز عبور غیرفعال شده است. با مدیر سامانه تماس بگیرید.');
  }

  assertNotLocked(user);
  assertActive(user);

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    await registerFailure(user);
    await logLogin({ userId: user.id, actorName: user.full_name, identifier: ident, method: 'password', success: false, reason: 'bad_password', client });
    await writeAudit({ actorId: user.id, actorName: user.full_name, action: 'auth.failed_login', entityType: 'user', entityId: user.id, ip: client.ip });
    throw unauthorized('نام کاربری یا رمز عبور صحیح نیست.');
  }

  // MFA for staff/admin when enabled by policy or per-account.
  if (user.mfa_enabled && user.kind !== 'customer') {
    if (user.mfa_method === 'sms') {
      const challenge = await sendMfaSms(user, 'login');
      mfaTicket(user, 'otp', challenge.token);
      return { context: null as any, token: '', expiresAt: '', mfaRequired: true, mfaToken: challenge.token, mfaMode: 'otp', mfaDebugCode: challenge.debugCode };
    }
    if (!user.mfa_secret) throw forbidden('ورود دومرحله‌ای حساب قابل استفاده نیست؛ با مدیر کل تماس بگیرید.');
    return { context: null as any, token: '', expiresAt: '', mfaRequired: true, mfaToken: mfaTicket(user, 'totp'), mfaMode: 'totp' };
  }

  await run('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
  const session = user.kind === 'customer' ? await createSession(user.id, client) : await createStaffFirstFactorSession(user, client, 'password');
  await logLogin({ userId: user.id, actorName: user.full_name, identifier: ident, method: 'password', success: true, client });
  return { context: await authContextFor(user, session.sessionId), token: session.token, expiresAt: session.expiresAt };
}

/* ------------------------------- MFA tickets ------------------------------- */

interface MfaTicketEntry { userId: string; expiresAt: number; mode: 'totp' | 'otp'; passwordHash: string | null; secret: string | null; method: string; mobile: string | null; generation: number }
const ticketStore = new Map<string, MfaTicketEntry>();

function mfaTicket(user: UserRow, mode: 'totp' | 'otp', suppliedToken?: string): string {
  const ticket = suppliedToken ?? randomToken(24);
  ticketStore.set(ticket, { userId: user.id, expiresAt: Date.now() + 5 * 60_000, mode, passwordHash: user.password_hash, secret: user.mfa_secret, method: user.mfa_method, mobile: user.mobile, generation: user.mfa_generation });
  if (ticketStore.size > 1000) {
    for (const [k, v] of ticketStore) if (v.expiresAt < Date.now()) ticketStore.delete(k);
  }
  return ticket;
}

export async function completeMfaLogin(
  ticket: string,
  code: string,
  client: ClientInfo,
  mode: 'totp' | 'otp' = 'totp',
): Promise<{ context: AuthContext; token: string; expiresAt: string }> {
  const entry = ticketStore.get(String(ticket ?? ''));
  if (!entry || entry.expiresAt < Date.now()) throw unauthorized('زمان تأیید دومرحله‌ای به پایان رسیده است. دوباره وارد شوید.');
  ticketStore.delete(ticket); // consume before the first await: no parallel replay
  const user = await findUserById(entry.userId);
  if (!user) throw unauthorized();
  assertNotLocked(user);

  assertActive(user);
  if (mode !== entry.mode || user.password_hash !== entry.passwordHash || user.mobile !== entry.mobile || (user.kind !== 'customer' && (!user.mfa_enabled || user.mfa_method !== entry.method || user.mfa_generation !== entry.generation || user.mfa_secret !== entry.secret))) throw forbidden('وضعیت امنیتی حساب تغییر کرده است؛ دوباره وارد شوید.');
  if (mode === 'totp') {
    const secret = decryptSecret(user.mfa_secret);
    if (!secret || !verifyTotp(secret, code)) {
      await registerFailure(user);
      await logLogin({ userId: user.id, actorName: user.full_name, identifier: user.username ?? '', method: 'mfa', success: false, reason: 'bad_totp', client });
      throw unauthorized('کد تأیید دومرحله‌ای صحیح نیست.');
    }
  } else if (user.kind !== 'customer' && user.mfa_method === 'sms') {
    await consumeMfaSms(ticket, code, user.id, 'login');
  } else if (user.kind === 'customer') {
    const result = await verifyOtpAndLogin(user.mobile ?? '', code, client, { purpose: 'login' });
    ticketStore.delete(ticket);
    if (!result.context) throw unauthorized('ورود دومرحله‌ای کامل نشد؛ دوباره تلاش کنید.');
    return { context: result.context, token: result.token, expiresAt: result.expiresAt };
  } else { throw forbidden('روش تأیید با حساب سازگار نیست.'); }

  ticketStore.delete(ticket);
  const session = await tx(async () => {
    // Serialize against factor reset/password change and refuse stale tickets.
    const locked = await run('UPDATE users SET updated_at=updated_at WHERE id=? AND mfa_enabled=1 AND mfa_method=? AND password_hash=?', [user.id, entry.method, entry.passwordHash]);
    if (!locked.changes) throw unauthorized('وضعیت امنیتی حساب تغییر کرده است؛ دوباره وارد شوید.');
    const fresh = await findUserById(user.id);
    if (!fresh || fresh.status !== 'active' || fresh.mfa_secret !== entry.secret || fresh.mfa_generation !== entry.generation || fresh.mobile !== entry.mobile) throw unauthorized('وضعیت امنیتی حساب تغییر کرده است؛ دوباره وارد شوید.');
    return createSession(user.id, client);
  });
  await logLogin({ userId: user.id, actorName: user.full_name, identifier: user.username ?? '', method: 'mfa', success: true, client });
  return { context: await authContextFor(user, session.sessionId), token: session.token, expiresAt: session.expiresAt };
}

/* ------------------------------ password policy ---------------------------- */

export async function validatePasswordAgainstPolicy(password: string): Promise<void> {
  const min = await getNumber('auth.password_min_length');
  if (password.length < min) throw badRequest(`رمز عبور باید حداقل ${min} کاراکتر باشد.`);
  if (await getBool('auth.password_require_mixed')) {
    if (!/[A-Za-z\u0600-\u06FF]/.test(password) || !/\d/.test(password)) {
      throw badRequest('رمز عبور باید ترکیبی از حرف و رقم باشد.');
    }
  }
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string, client: ClientInfo) {
  const user = await findUserById(userId);
  if (!user) throw unauthorized();
  if (user.kind === 'customer') throw forbidden('مشتریان رمز عبور ندارند؛ ورود با کد یک‌بارمصرف انجام می‌شود.');
  if (user.password_hash) {
    const ok = await verifyPassword(currentPassword, user.password_hash);
    if (!ok) throw badRequest('رمز عبور فعلی صحیح نیست.');
  }
  await validatePasswordAgainstPolicy(newPassword);
  await run(
    'UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?',
    [await hashPassword(newPassword), nowIso(), userId],
  );
  await revokeAllSessions(userId);
  await writeAudit({ actorId: userId, actorName: user.full_name, action: 'auth.password_changed', entityType: 'user', entityId: userId, ip: client.ip });
}

/* --------------------------------- helpers -------------------------------- */

export async function permissionsOf(user: UserRow): Promise<string[] | '*'> {
  if (user.kind === 'customer') return [];
  const role = await roleOf(user);
  return role?.permissions ?? [];
}

export async function ensureRoleAssignment(userId: string, roleCode: string) {
  const role = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', [roleCode]);
  if (!role) throw badRequest('نقش انتخابی وجود ندارد.');
  await run('UPDATE users SET role_id = ?, updated_at = ? WHERE id = ?', [role.id, nowIso(), userId]);
}

export { hasPermission };
export { getJson };
