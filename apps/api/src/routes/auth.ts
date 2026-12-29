import { Router } from 'express';
import { z } from 'zod';
import { env } from '../env.js';
import { asyncRoute, rateLimit, requireAuth } from '../http/middleware.js';
import { badRequest, forbidden, unauthorized } from '../http/errors.js';
import {
  activeSessions, authContextFor, changePassword, completeMfaLogin, createSession, findUserById,
  passwordLogin, permissionsOf, publicUser, requestOtp,
  revokeAllSessions, revokeSession, verifyOtpAndLogin,
  verifyOtpRegistration, completeOtpRegistration, customerOtpVerificationPurpose, verifyCustomerOtp,
} from '../modules/auth/service.js';
import { assertCaptchaForLogin } from '../modules/captcha/service.js';
import { generateSecret, otpauthUrl, verifyTotp } from '../modules/auth/totp.js';
import { sendMfaSms, consumeMfaSms } from '../modules/auth/mfa-sms.js';
import { encryptSecret, decryptSecret, verifyPassword } from '../lib/crypto.js';
import { run, nowIso, one, tx } from '../db/index.js';
import { getBool, getString } from '../modules/settings/service.js';
import { writeAudit } from '../modules/audit/service.js';
import { param } from '../http/params.js';
import { cooperationType } from '../modules/payroll/compensation.js';
import { normalizeMobile, isValidMobile } from '../modules/sms/provider.js';
import { requestMfaRecovery, proveMfaRecovery, listMfaRecoveries, approveMfaRecovery } from '../modules/auth/mfa-recovery.js';
import { closeAttendance } from '../modules/workforce/attendance.js';
import { ok } from '../http/respond.js';

import { profileState, validNationalId } from '../modules/profiles/service.js';
import { profileAutofill, validIban } from '../modules/profiles/autofill.js';
import { requestPasswordResetByEmail, confirmPasswordResetByEmail, requestEmailVerification, confirmEmailVerification } from '../modules/auth/email-flows.js';

export const authRouter = Router();

function setSessionCookie(res: any, token: string, expiresAt: string) {
  res.cookie(env.sessionCookie, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.cookieSecure,
    expires: new Date(expiresAt),
    path: '/',
  });
}

function clearSessionCookie(res: any) {
  res.clearCookie(env.sessionCookie, { path: '/', httpOnly: true, sameSite: 'lax', secure: env.cookieSecure });
}

/** Session payload shared by login responses. */
async function sessionPayload(context: any, token: string, expiresAt: string) {
  const user = await findUserById(context.user.id);
  return {
    user: {
      ...publicUser(user!),
      cooperationType: user!.kind === 'customer' ? 'none' : await cooperationType(user!.id),
      kind: context.user.kind,
      roleCode: context.user.roleCode,
      roleName: context.user.roleName,
      permissions: context.permissions,
    },
    expiresAt,
    token,
  };
}

/* ---------------------------------- OTP ----------------------------------- */

authRouter.post('/otp/request',
  rateLimit({ windowMs: 60_000, max: 8, message: 'تعداد درخواست کد زیاد است. یک دقیقه دیگر تلاش کنید.' }),
  asyncRoute(async (req, res) => {
    const body = z.object({
      mobile: z.string().min(10).max(20),
      kind: z.enum(['customer', 'staff']),
      purpose: z.enum(['login', 'register', 'reset', 'customer']).optional(),
      channel: z.enum(['sms', 'voice']).optional(),
      captcha: z.object({ challengeId: z.string().min(1).max(120), x: z.number().optional(), token: z.string().max(4096).optional() }).optional(),
    }).parse(req.body);
    const purpose = body.purpose ?? 'login';
    // For OTP login, enforce captcha at session-issuing verification step.
    // Keep SMS request protected by rate limiting; requiring captcha here too would double-solve.
    const result = await requestOtp(
      body.mobile,
      purpose,
      { ip: req.ip, userAgent: req.header('user-agent') },
      body.kind,
      { channel: body.channel },
    );
    res.json({ ok: true, data: result });
  }));

authRouter.post('/otp/verify',
  rateLimit({ windowMs: 60_000, max: 15 }),
  asyncRoute(async (req, res) => {
    // Staff/admin accounts are created and authenticated with their username
    // and password; reject the forbidden OTP-registration door before code
    // shape validation so it cannot look like a supported staff OTP flow.
    if (req.body?.kind === 'staff' && req.body?.purpose === 'register') {
      throw forbidden('ثبت‌نام کارکنان از طریق کد یک‌بارمصرف مجاز نیست.');
    }
    const body = z.object({
      mobile: z.string().min(10).max(20),
      code: z.string().length(6),
      kind: z.enum(['customer', 'staff']),
      purpose: z.enum(['login', 'register', 'reset']).optional(),
      captcha: z.object({ challengeId: z.string().min(1).max(120), x: z.number().optional(), token: z.string().max(4096).optional() }).optional(),
    }).strict().parse(req.body);
    const purpose = body.purpose ?? 'login';
    if (purpose === 'login') {
      await assertCaptchaForLogin({
        purpose: body.kind === 'staff' ? 'login_staff' : 'login_customer',
        audience: body.kind,
        identifier: body.mobile,
        ip: req.ip,
        captcha: body.captcha,
      });
    }
    const result = await verifyOtpAndLogin(body.mobile, body.code, { ip: req.ip, userAgent: req.header('user-agent') }, { purpose, kind: body.kind });
    if (result.requiresApproval) return res.json({ ok: true, data: { requiresApproval: true } });
    if(result.mfaRequired)return res.json({ok:true,data:{mfaRequired:true,mfaToken:result.mfaToken,mfaMode:result.mfaMode}});
    setSessionCookie(res, result.token, result.expiresAt);
    res.json({ ok: true, data: { ...(await sessionPayload(result.context, result.token, result.expiresAt)), isNewUser: result.isNewUser } });
  }));

authRouter.post('/otp/customer/verify',
  rateLimit({ windowMs: 60_000, max: 15 }),
  asyncRoute(async (req, res) => {
    const body = z.object({
      mobile: z.string().min(10).max(20),
      code: z.string().length(6),
      captcha: z.object({ challengeId: z.string().min(1).max(120), x: z.number().optional(), token: z.string().max(4096).optional() }).optional(),
    }).strict().parse(req.body);
    const purpose = await customerOtpVerificationPurpose(body.mobile);
    if (purpose === 'login') {
      await assertCaptchaForLogin({
        purpose: 'login_customer',
        audience: 'customer',
        identifier: body.mobile,
        ip: req.ip,
        captcha: body.captcha,
      });
    }
    const result = await verifyCustomerOtp(body.mobile, body.code, { ip: req.ip, userAgent: req.header('user-agent') });
    if (result.flow === 'register') return res.json({ ok: true, data: { flow: 'register', registrationToken: result.registrationToken, expiresIn: result.expiresIn, maskedMobile: result.maskedMobile } });
    if (result.requiresApproval) return res.json({ ok: true, data: { flow: 'login', requiresApproval: true } });
    if (result.mfaRequired) return res.json({ ok: true, data: { flow: 'login', mfaRequired: true, mfaToken: result.mfaToken, mfaMode: result.mfaMode } });
    setSessionCookie(res, result.token, result.expiresAt);
    return res.json({ ok: true, data: { flow: 'login', ...(await sessionPayload(result.context, result.token, result.expiresAt)) } });
  }));

authRouter.post('/otp/registration/verify',
  rateLimit({ windowMs: 60_000, max: 15 }),
  asyncRoute(async (req, res) => {
    const body = z.object({ mobile: z.string().min(10).max(20), code: z.string().length(6) }).parse(req.body);
    const result = await verifyOtpRegistration(body.mobile, body.code, { ip: req.ip, userAgent: req.header('user-agent') });
    res.json({ ok: true, data: result });
  }));

authRouter.post('/otp/registration/complete',
  rateLimit({ windowMs: 600_000, max: 10 }),
  asyncRoute(async (req, res) => {
    const body = z.object({
      registrationToken: z.string().min(30).max(120),
      fullName: z.string().min(3).max(120).optional(),
      email: z.string().email().max(254).optional().or(z.literal('')),
      nationalId: z.string().max(20).optional().or(z.literal('')),
      cityId: z.string().max(80).optional().or(z.literal('')),
      referralCode: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).optional(),
    }).parse(req.body);
    const result = await completeOtpRegistration({
      registrationToken: body.registrationToken,
      fullName: body.fullName,
      email: body.email || undefined,
      nationalId: body.nationalId || undefined,
      cityId: body.cityId || undefined,
      referralCode: body.referralCode,
    }, { ip: req.ip, userAgent: req.header('user-agent') });
    if (result.requiresApproval) {
      return res.status(201).json({ ok: true, data: { userId: result.userId, requiresApproval: true } });
    }
    setSessionCookie(res, result.token!, result.expiresAt!);
    return res.status(201).json({
      ok: true,
      data: { ...(await sessionPayload(result.context, result.token!, result.expiresAt!)), requiresApproval: false },
    });
  }));

/* ------------------------------ password login ----------------------------- */

const loginLimiter = rateLimit({ windowMs: 300_000, max: Number(process.env.AUTH_LOGIN_RATE_LIMIT ?? 15), message: 'تلاش‌های ورود بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.' });

async function runPasswordLogin(req: any, res: any, audience: 'customer' | 'staff') {
  if (audience === 'customer') throw forbidden('ورود مشتریان فقط با شماره موبایل و کد یک‌بارمصرف شش‌رقمی انجام می‌شود.');
  const body = z.object({
    identifier: z.string().min(3).max(120),
    password: z.string().min(1).max(200),
    captcha: z.object({ challengeId: z.string().min(1).max(120), x: z.number().optional(), token: z.string().max(4096).optional() }).optional(),
  }).parse(req.body);
  await assertCaptchaForLogin({
    purpose: audience === 'staff' ? 'login_staff' : 'login_customer',
    audience,
    identifier: body.identifier,
    ip: req.ip,
    captcha: body.captcha,
  });
  const result = await passwordLogin(body.identifier, body.password, { ip: req.ip, userAgent: req.header('user-agent') }, audience);
  if (result.mfaRequired) {
    return res.json({
      ok: true,
      data: {
        mfaRequired: true,
        mfaToken: result.mfaToken,
        ...(result.mfaDebugCode ? { debugCode: result.mfaDebugCode } : {}),
        mode: result.mfaMode ?? 'totp',
        message: result.mfaMode === 'otp'
          ? 'کد تأیید به شماره موبایل شما ارسال شد.'
          : 'کد ۶ رقمی برنامه Authenticator را وارد کنید.',
      },
    });
  }
  setSessionCookie(res, result.token, result.expiresAt);
  res.json({ ok: true, data: await sessionPayload(result.context, result.token, result.expiresAt) });
}

/** Customer door — customer accounts only, whatever the credentials say. */
authRouter.post('/customer/login', loginLimiter, asyncRoute(async (req, res) => runPasswordLogin(req, res, 'customer')));

/** Staff door — staff/admin accounts only. The web page for it lives at /login-admin and is not linked publicly. */
authRouter.post('/staff/login', loginLimiter, asyncRoute(async (req, res) => runPasswordLogin(req, res, 'staff')));

/** Compatibility shim: the audience must be stated explicitly; there is no mixed door anymore. */
authRouter.post('/login', loginLimiter, asyncRoute(async (req, res) => {
  const { audience } = z.object({ audience: z.enum(['customer', 'staff']) }).passthrough().parse(req.body);
  return runPasswordLogin(req, res, audience);
}));

authRouter.post('/mfa/verify',
  rateLimit({ windowMs: 300_000, max: 20 }),
  asyncRoute(async (req, res) => {
    const body = z.object({
      ticket: z.string().min(10),
      code: z.string().length(6),
      mode: z.enum(['totp', 'otp']).default('totp'),
    }).parse(req.body);
    const result = await completeMfaLogin(body.ticket, body.code, { ip: req.ip, userAgent: req.header('user-agent') }, body.mode);
    setSessionCookie(res, result.token, result.expiresAt);
    res.json({ ok: true, data: await sessionPayload(result.context, result.token, result.expiresAt) });
  }));

/* Password + two independently delivered proofs, then super-admin approval. */
authRouter.post('/mfa/recovery/request', rateLimit({ windowMs: 300_000, max: 10 }), asyncRoute(async (req, res) => {
  const body = z.object({ identifier: z.string().min(3).max(120), password: z.string().min(1).max(200) }).parse(req.body);
  res.json({ ok: true, data: await requestMfaRecovery(body.identifier, body.password, req.ip) });
}));
authRouter.post('/mfa/recovery/prove', rateLimit({ windowMs: 300_000, max: 20 }), asyncRoute(async (req, res) => {
  const body = z.object({ token: z.string().min(20).max(100), smsCode: z.string().regex(/^\d{6}$/), emailCode: z.string().regex(/^\d{6}$/) }).parse(req.body);
  res.json({ ok: true, data: await proveMfaRecovery(body.token, body.smsCode, body.emailCode, req.ip) });
}));
authRouter.get('/mfa/recovery/pending', requireAuth, asyncRoute(async (req, res) => {
  if (req.auth!.user.roleCode !== 'super_admin') throw forbidden();
  const user = await findUserById(req.auth!.user.id);
  if (!user?.mfa_enabled) throw forbidden('برای تأیید درخواست‌ها ابتدا ورود دومرحله‌ای خود را فعال کنید.');
  res.json({ ok: true, data: await listMfaRecoveries() });
}));
authRouter.post('/mfa/recovery/:id/approve', requireAuth, asyncRoute(async (req, res) => {
  if (req.auth!.user.roleCode !== 'super_admin') throw forbidden();
  const body = z.object({ confirm: z.literal(true) }).parse(req.body);
  void body;
  res.json({ ok: true, data: await approveMfaRecovery(param(req, 'id'), req.auth!.user.id, req.ip) });
}));

/* ------------------------------- registration ------------------------------ */

authRouter.post('/register',
  rateLimit({ windowMs: 600_000, max: Number(process.env.AUTH_REGISTER_RATE_LIMIT ?? 10) }),
  asyncRoute(async (req) => {
    z.object({
      mobile: z.string().min(10).max(20),
      password: z.string().min(8).max(200),
      fullName: z.string().min(3).max(120),
    }).passthrough().parse(req.body);
    throw forbidden('ثبت‌نام مشتری فقط پس از تأیید کد شش‌رقمی موبایل انجام می‌شود.');
  }));

authRouter.post('/password/reset',
  rateLimit({ windowMs: 600_000, max: 10 }),
  asyncRoute(async () => {
    throw forbidden('مشتریان رمز عبور ندارند؛ ورود فقط با کد یک‌بارمصرف انجام می‌شود.');
  }));

/* ------------------------- email reset / verification --------------------- */

// Password reset by a one-time emailed link for staff and administrators.
// Customer identifiers get the same generic response but never receive a token.
authRouter.post('/password/reset-email/request',
  rateLimit({ windowMs: 600_000, max: 10 }),
  asyncRoute(async (req, res) => {
    const body = z.object({ identifier: z.string().min(3).max(120) }).parse(req.body);
    const result = await requestPasswordResetByEmail(body.identifier, { ip: req.ip, userAgent: req.header('user-agent') });
    res.json({ ok: true, data: { ...result, message: 'اگر حسابی با این مشخصات و ایمیل ثبت‌شده وجود داشته باشد، لینک بازیابی ارسال شد.' } });
  }));

authRouter.post('/password/reset-email/confirm',
  rateLimit({ windowMs: 600_000, max: 10 }),
  asyncRoute(async (req, res) => {
    const body = z.object({
      token: z.string().min(20).max(200),
      newPassword: z.string().min(8).max(200),
    }).parse(req.body);
    await confirmPasswordResetByEmail(body.token, body.newPassword, { ip: req.ip, userAgent: req.header('user-agent') });
    res.json({ ok: true, data: { message: 'رمز عبور با موفقیت تعیین شد. اکنون می‌توانید وارد شوید.' } });
  }));

authRouter.post('/email/verify/request', requireAuth, asyncRoute(async (req, res) => {
  const result = await requestEmailVerification(req.auth!.user.id, { ip: req.ip, userAgent: req.header('user-agent') });
  res.json({ ok: true, data: { ...result, message: 'کد و لینک تأیید به ایمیل شما ارسال شد.' } });
}));

authRouter.post('/email/verify/confirm', requireAuth,
  rateLimit({ windowMs: 600_000, max: 15 }),
  asyncRoute(async (req, res) => {
    const body = z.object({ proof: z.string().min(6).max(200) }).parse(req.body);
    const result = await confirmEmailVerification(req.auth!.user.id, body.proof, { ip: req.ip, userAgent: req.header('user-agent') });
    res.json({ ok: true, data: result });
  }));

/* --------------------------------- session -------------------------------- */

authRouter.get('/me', requireAuth, asyncRoute(async (req, res) => {
  const user = await findUserById(req.auth!.user.id);
  if (!user) throw unauthorized();
  const permissions = await permissionsOf(user);
  res.json({
    ok: true,
    data: {
      ...publicUser(user),
      cooperationType: user.kind === 'customer' ? 'none' : await cooperationType(user.id),
      kind: user.kind,
      roleCode: req.auth!.user.roleCode,
      roleName: req.auth!.user.roleName,
      permissions,
      sessionId: req.auth!.sessionId,
      mfaEnrollmentPending: Boolean(req.auth!.mfaEnrollmentPending),
      mfaDeferralsRemaining: Math.max(0, 5 - Number(user.mfa_deferrals ?? 0)),
      profileState: user.kind === 'customer' ? await profileState(user.id) : null,
    },
  });
}));

/**
 * Signing out ends the shift.
 *
 * A staff member who signed out left the office; the row they opened when they
 * arrived stayed open forever, so their day showed no exit, the hours were never
 * computed, and the next morning the check-in button refused with «قبلاً ثبت
 * شده». The rule lives here rather than in the browser because a client can be
 * old, cached or bypassed — and because the exit that matters is the one the
 * server saw.
 *
 * The opposite case is just as deliberate: **closing the tab, losing the network
 * or backgrounding the phone must not close anything.** Nothing here runs unless
 * a request actually reaches this endpoint, so a dropped connection can never
 * invent hours for someone who is still at work.
 */
async function endShiftOnSignOut(req: any, reason: 'خروج از حساب' | 'خروج از همهٔ دستگاه‌ها') {
  if (!req.auth || req.auth.user.kind === 'customer') return null;
  return closeAttendance({
    userId: req.auth.user.id,
    at: new Date(),
    source: 'auto_logout',
    reason,
    actorId: req.auth.user.id,
    actorName: req.auth.user.fullName,
    ip: req.ip,
  }).catch(() => null);
}

authRouter.post('/logout', asyncRoute(async (req, res) => {
  const shift = await endShiftOnSignOut(req, 'خروج از حساب');
  if (req.auth) await revokeSession(req.auth.sessionId);
  clearSessionCookie(res);
  res.json({
    ok: true,
    data: {
      message: 'از حساب خارج شدید.',
      // The client shows this instead of letting the person discover a closed
      // shift the next morning.
      shiftClosed: Boolean(shift?.closed),
      workedMinutes: shift?.minutes ?? null,
      earlyExit: Boolean(shift?.early),
    },
  });
}));

authRouter.post('/logout-all', requireAuth, asyncRoute(async (req, res) => {
  const shift = await endShiftOnSignOut(req, 'خروج از همهٔ دستگاه‌ها');
  const count = await revokeAllSessions(req.auth!.user.id);
  clearSessionCookie(res);
  res.json({ ok: true, data: { revoked: count, shiftClosed: Boolean(shift?.closed), workedMinutes: shift?.minutes ?? null } });
}));

authRouter.get('/sessions', requireAuth, asyncRoute(async (req, res) => {
  const sessions = await activeSessions(req.auth!.user.id);
  res.json({ ok: true, data: sessions.map((session) => ({ ...session, isCurrent: session.id === req.auth!.sessionId })) });
}));

authRouter.delete('/sessions/:id', requireAuth, asyncRoute(async (req, res) => {
  const session = await one<{ user_id: string }>('SELECT user_id FROM sessions WHERE id = ?', [param(req, 'id')]);
  if (!session || session.user_id !== req.auth!.user.id) throw forbidden();
  await revokeSession(param(req, 'id'));
  // Signing out *this* device from the session list is a sign-out like any other.
  if (param(req, 'id') === req.auth!.sessionId) {
    await endShiftOnSignOut(req, 'خروج از حساب');
    clearSessionCookie(res);
  }
  res.json({ ok: true, data: { message: 'نشست بسته شد.' } });
}));

// Staff may add or correct an unverified number. A verified number cannot be
// replaced here: it is a recovery factor and needs an administrative process.
authRouter.put('/mobile', requireAuth, rateLimit({ windowMs: 300_000, max: 10 }), asyncRoute(async (req, res) => {
  const body = z.object({ mobile: z.string().min(1).max(30), password: z.string().min(1).max(200) }).parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.kind === 'customer') throw forbidden();
  if (!user.password_hash || !(await verifyPassword(body.password, user.password_hash))) throw badRequest('رمز عبور صحیح نیست.');
  if (user.mobile_verified) throw forbidden('برای تغییر شماره تأییدشده با مدیر سامانه تماس بگیرید.');
  const mobile = normalizeMobile(body.mobile);
  if (!isValidMobile(mobile)) throw badRequest('شماره موبایل را به شکل ۰۹۱۲۳۴۵۶۷۸۹ وارد کنید.');
  const duplicate = await one("SELECT id FROM users WHERE mobile=? AND kind IN ('staff','admin') AND id<>?", [mobile, user.id]);
  if (duplicate) throw badRequest('این شماره برای حساب دیگری از کارکنان ثبت شده است.');
  const updated = await run('UPDATE users SET mobile=?, mobile_verified=0, updated_at=? WHERE id=? AND COALESCE(mobile_verified,0)=0', [mobile, nowIso(), user.id]);
  if (!updated.changes) throw badRequest('وضعیت شماره تغییر کرده است؛ صفحه را تازه کنید.');
  await writeAudit({ actorId: user.id, action: 'auth.mobile_register', entityType: 'user', entityId: user.id, ip: req.ip });
  res.json({ ok: true, data: { mobile, verified: false } });
}));

authRouter.post('/mobile/verify/request',requireAuth,asyncRoute(async(req,res)=>{
 const mobile=req.auth!.user.mobile;
 if(!mobile)throw badRequest('شماره موبایل حساب ثبت نشده است.');
 const body=z.object({confirm:z.literal(true)}).parse(req.body);
 const result=await requestOtp(mobile,'verify',{ip:req.ip,userAgent:req.header('user-agent')},req.auth!.user.kind==='customer'?'customer':'staff');
 res.json({ok:true,data:result});
}));
authRouter.post('/mobile/verify/confirm',requireAuth,asyncRoute(async(req,res)=>{
 const b=z.object({code:z.string().length(6)}).parse(req.body);
 await verifyOtpAndLogin(req.auth!.user.mobile ?? '',b.code,{ip:req.ip,userAgent:req.header('user-agent')},{purpose:'verify',kind:req.auth!.user.kind==='customer'?'customer':'staff',existingSession:{userId:req.auth!.user.id,sessionId:req.auth!.sessionId}});
 res.json({ok:true,data:{verified:true}});
}));

/* ------------------------- personal staff avatar --------------------------- */
authRouter.put('/avatar/preset', requireAuth, asyncRoute(async (req, res) => {
  if (req.auth!.user.kind === 'customer') throw forbidden();
  const body = z.object({ preset: z.number().int().min(1).max(24) }).parse(req.body);
  await run('UPDATE users SET avatar_preset = ?, avatar_file_id = NULL, updated_at = ? WHERE id = ?', [body.preset, nowIso(), req.auth!.user.id]);
  await writeAudit({ actorId: req.auth!.user.id, action: 'auth.avatar_preset', entityType: 'user', entityId: req.auth!.user.id, after: { preset: body.preset } });
  res.json({ ok: true, data: { preset: body.preset, photoUrl: '' } });
}));

authRouter.put('/avatar/photo', requireAuth, asyncRoute(async (req, res) => {
  if (req.auth!.user.kind === 'customer') throw forbidden();
  const body = z.object({ fileId: z.string().min(4).max(80) }).parse(req.body);
  const file = await one<{ owner_id: string | null; mime: string; purpose: string | null }>('SELECT owner_id, mime, purpose FROM files WHERE id = ?', [body.fileId]);
  if (!file || file.owner_id !== req.auth!.user.id || file.purpose !== 'avatar' || !file.mime.startsWith('image/')) throw forbidden('فقط تصویر پروفایل بارگذاری‌شده توسط خودتان قابل انتخاب است.');
  await run('UPDATE users SET avatar_file_id = ?, updated_at = ? WHERE id = ?', [body.fileId, nowIso(), req.auth!.user.id]);
  await writeAudit({ actorId: req.auth!.user.id, action: 'auth.avatar_photo', entityType: 'user', entityId: req.auth!.user.id, after: { fileId: body.fileId } });
  res.json({ ok: true, data: { photoUrl: `/api/files/${body.fileId}` } });
}));

authRouter.delete('/avatar/photo', requireAuth, asyncRoute(async (req, res) => {
  if (req.auth!.user.kind === 'customer') throw forbidden();
  await run('UPDATE users SET avatar_file_id = NULL, updated_at = ? WHERE id = ?', [nowIso(), req.auth!.user.id]);
  res.json({ ok: true, data: { photoUrl: '' } });
}));

authRouter.put('/sms-marketing-preference', requireAuth, asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden();
  const body = z.object({ optOut: z.boolean() }).parse(req.body);
  await run("UPDATE users SET sms_marketing_opt_out=?, updated_at=? WHERE id=? AND kind='customer'", [body.optOut ? 1 : 0, nowIso(), req.auth!.user.id]);
  await writeAudit({actorId:req.auth!.user.id, action:'customer.sms_marketing_preference', entityType:'user', entityId:req.auth!.user.id, after:{optOut:body.optOut}, ip:req.ip});
  res.json({ok:true,data:{optOut:body.optOut}});
}));

/* --------------------------------- profile -------------------------------- */

authRouter.patch('/profile', requireAuth, rateLimit({ windowMs: 300_000, max: 30, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({
    firstName: z.string().max(60).optional().or(z.literal('')),
    lastName: z.string().max(60).optional().or(z.literal('')),
    cityId: z.string().max(80).optional().or(z.literal('')),
    fullName: z.string().max(120).optional().or(z.literal('')),
    email: z.string().email().optional().or(z.literal('')),
    currentPassword: z.string().max(200).optional(),
    nationalId: z.string().length(10).optional().or(z.literal('')),
    address: z.string().max(500).optional().or(z.literal('')),
    postalCode: z.string().max(10).optional().or(z.literal('')),
    birthDate: z.string().max(20).optional().or(z.literal('')),
    jobTitle: z.string().max(120).optional().or(z.literal('')),
    province: z.string().max(60).optional().or(z.literal('')),
    city: z.string().max(60).optional().or(z.literal('')),
    fatherName: z.string().max(80).optional().or(z.literal('')),
    birthCertificateNo: z.string().max(20).optional().or(z.literal('')),
    birthPlace: z.string().max(60).optional().or(z.literal('')),
    landline: z.string().max(20).optional().or(z.literal('')),
    iban: z.string().max(34).optional().or(z.literal('')),
    bankName: z.string().max(80).optional().or(z.literal('')),
    cardNumber: z.string().max(24).optional().or(z.literal('')),
  }).parse(req.body);

  const user = await findUserById(req.auth!.user.id);
  if (!user) throw unauthorized();
  if (body.nationalId && !validNationalId(body.nationalId)) throw badRequest('کد ملی معتبر نیست. اعتبار قالب اثبات هویت نیست.');
  if (body.iban && !validIban(body.iban)) throw badRequest('شماره شبا معتبر نیست.');
  const city = body.cityId ? await one<any>('SELECT * FROM cities WHERE id=? AND is_active=1', [body.cityId]) : null;
  if (body.cityId && !city) throw badRequest('شهر را از فهرست انتخاب کنید.');
  const firstName = String(body.firstName ?? '').trim();
  const lastName = String(body.lastName ?? '').trim();
  const rawFullName = String(body.fullName ?? '').trim();
  // Single-field name is the primary UX. Legacy split fields are accepted for compatibility.
  const composedFullName = rawFullName
    || ((firstName && lastName) ? `${firstName} ${lastName}` : (firstName || lastName || undefined));

  const nextEmail = body.email !== undefined ? (body.email || null) : user.email;
  const emailChanged = String(nextEmail ?? '').toLowerCase() !== String(user.email ?? '').toLowerCase();
  if (emailChanged && user.kind !== 'customer') {
    if (!await verifyPassword(body.currentPassword ?? '', user.password_hash)) throw badRequest('برای تغییر ایمیل، رمز عبور فعلی را وارد کنید.');
  }
  if (nextEmail && emailChanged) {
    const dupe = await one('SELECT id FROM users WHERE LOWER(email) = ? AND id <> ?', [String(nextEmail).toLowerCase(), user.id]);
    if (dupe) throw badRequest('این ایمیل قبلاً برای کاربر دیگری ثبت شده است.');
  }

  // A changed address is unverified until proven again; computed in JS so the
  // statement stays identical on SQLite and PostgreSQL.
  const updatedProfile = await run(
    `UPDATE users SET full_name = ?, email = ?, national_id = ?, email_verified = ?, updated_at = ? WHERE id = ? AND COALESCE(password_hash, '') = ? AND COALESCE(email, '') = ? AND COALESCE(email_verified, 0) = ?`,
    [
      composedFullName ?? user.full_name,
      nextEmail,
      body.nationalId !== undefined ? (body.nationalId || null) : user.national_id,
      emailChanged ? 0 : Number((user as any).email_verified ?? 0),
      nowIso(), user.id, user.password_hash ?? '', user.email ?? '', Number(user.email_verified ?? 0),
    ],
  );
  if (!updatedProfile.changes) throw badRequest('اطلاعات حساب همزمان تغییر کرده است؛ دوباره تلاش کنید.');

  if (user.kind === 'customer') {
    const profile = await one('SELECT user_id FROM customer_profiles WHERE user_id = ?', [user.id]);
    if (profile) {
      const current = await one<any>('SELECT * FROM customer_profiles WHERE user_id = ?', [user.id]);
      await run(
        `UPDATE customer_profiles SET address = ?, postal_code = ?, birth_date = ?, job_title = ?, province = ?, city = ?,
           father_name = ?, birth_certificate_no = ?, birth_place = ?, landline = ?, iban = ?, bank_name = ?, card_number = ?, updated_at = ?
         WHERE user_id = ?`,
        [
          body.address ?? current.address, body.postalCode ?? current.postal_code,
          body.birthDate ?? current.birth_date, body.jobTitle ?? current.job_title,
          body.province ?? current.province, body.city ?? current.city,
          body.fatherName ?? current.father_name, body.birthCertificateNo ?? current.birth_certificate_no,
          body.birthPlace ?? current.birth_place, body.landline ?? current.landline,
          body.iban ? body.iban.toUpperCase().replace(/[\s-]/g, '') : current.iban,
          body.bankName ?? current.bank_name,
          body.cardNumber ? body.cardNumber.replace(/[\s-]/g, '') : current.card_number,
          nowIso(), user.id,
        ],
      );
    } else {
      await run(
        `INSERT INTO customer_profiles (user_id, address, postal_code, birth_date, job_title, province, city, extra,
           father_name, birth_certificate_no, birth_place, landline, iban, bank_name, card_number, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [user.id, body.address ?? null, body.postalCode ?? null, body.birthDate ?? null, body.jobTitle ?? null, body.province ?? null, body.city ?? null,
          body.fatherName ?? null, body.birthCertificateNo ?? null, body.birthPlace ?? null, body.landline ?? null,
          body.iban ? body.iban.toUpperCase().replace(/[\s-]/g, '') : null, body.bankName ?? null,
          body.cardNumber ? body.cardNumber.replace(/[\s-]/g, '') : null, nowIso(), nowIso()],
      );
    }
  }

  if (user.kind === 'customer') {
    await run('UPDATE customer_profiles SET first_name=COALESCE(?,first_name), last_name=COALESCE(?,last_name), city_id=COALESCE(?,city_id), city=COALESCE(?,city), province=COALESCE(?,province) WHERE user_id=?', [firstName || null, lastName || null, body.cityId || null, city?.name ?? null, city?.province ?? null, user.id]);
  }
  await writeAudit({ actorId: user.id, actorName: user.full_name, action: 'profile.update', entityType: 'user', entityId: user.id, ip: req.ip });
  const fresh = await findUserById(user.id);
  res.json({ ok: true, data: publicUser(fresh!) });
}));

/** Profile values the service checkout can offer as one-click autofill. */
authRouter.get('/profile/autofill', requireAuth, asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden('این بخش برای مشتریان است.');
  ok(res, await profileAutofill(req.auth!.user.id));
}));

authRouter.post('/password/change', requireAuth, asyncRoute(async (req, res) => {
  const body = z.object({
    currentPassword: z.string().max(200).optional(),
    newPassword: z.string().min(8).max(200),
  }).parse(req.body);
  await changePassword(req.auth!.user.id, body.currentPassword ?? '', body.newPassword, { ip: req.ip, userAgent: req.header('user-agent') });
  clearSessionCookie(res);
  res.json({ ok: true, data: { message: 'رمز عبور تغییر کرد. لطفاً دوباره وارد شوید.' } });
}));

/* ----------------------------------- MFA ---------------------------------- */

authRouter.get('/mfa/status', requireAuth, asyncRoute(async (req, res) => {
  const user = await findUserById(req.auth!.user.id);
  const policyRequired = user?.kind !== 'customer' && ((await getBool('auth.staff_mfa_required')) || ((await getBool('security.require_mfa_finance')) && ['super_admin', 'manager', 'accountant'].includes(req.auth!.user.roleCode ?? '')));
  res.json({ ok: true, data: { enabled: Boolean(user?.mfa_enabled), method: user?.mfa_method ?? 'totp', smsAvailable: await getBool('auth.staff_sms_mfa_enabled'), policyRequired, kind: user?.kind } });
}));

// One deferral is charged exactly once per session; concurrent retries cannot
// consume extra opportunities or let a sixth session through.
authRouter.post('/mfa/defer', requireAuth, asyncRoute(async (req, res) => {
  if (!req.auth!.mfaEnrollmentPending) throw badRequest('این نشست نیازی به رد کردن ندارد.');
  const userId = req.auth!.user.id;
  await tx(async () => {
    const session = await run('UPDATE sessions SET mfa_enrollment_state = 2 WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND mfa_enrollment_state <> 2', [req.auth!.sessionId, userId]);
    if (!session.changes) throw badRequest('این فرصت قبلاً استفاده شده است.');
    const updated = await run('UPDATE users SET mfa_deferrals = mfa_deferrals + 1 WHERE id = ? AND mfa_enabled = 0 AND mfa_deferrals < 5', [userId]);
    if (!updated.changes) throw forbidden('فرصت رد تمام شده است؛ فعال‌سازی ورود دومرحله‌ای الزامی است.');
  });
  await writeAudit({ actorId: userId, action: 'auth.mfa_deferred', entityType: 'user', entityId: userId, ip: req.ip });
  res.json({ ok: true, data: { message: 'این بار رد شد.' } });
}));

authRouter.post('/mfa/setup', requireAuth, rateLimit({ windowMs: 300_000, max: 8, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user) throw unauthorized();
  if (user.kind === 'customer') throw forbidden('ورود دومرحله‌ای برای مشتریان از طریق کد پیامک انجام می‌شود.');
  if (user.mfa_enabled) throw badRequest('ورود دومرحله‌ای از قبل فعال است. برای تغییر آن ابتدا باید با روش امن غیرفعال شود.');
  if (!await verifyPassword(body.password, user.password_hash)) throw badRequest('رمز عبور صحیح نیست.');
  const secret = generateSecret();
  const updated = await run('UPDATE users SET mfa_secret = ?, updated_at = ? WHERE id = ? AND mfa_enabled = 0', [encryptSecret(secret), nowIso(), user.id]);
  if (!updated.changes) throw badRequest('وضعیت ورود دومرحله‌ای تغییر کرده است.');
  const issuer = await getString('site.name');
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    data: {
      secret,
      otpauthUrl: otpauthUrl(secret, user.username ?? user.mobile ?? user.id, issuer),
      instructions: 'کد QR را با اپلیکیشن Authenticator اسکن کنید، سپس کد ۶ رقمی را برای فعال‌سازی وارد کنید.',
    },
  });
}));

authRouter.post('/mfa/enable', requireAuth, rateLimit({ windowMs: 300_000, max: 8, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({ code: z.string().min(6).max(6) }).parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.kind === 'customer' || !user.mfa_secret || user.mfa_enabled) throw badRequest('ابتدا مرحله راه‌اندازی را انجام دهید.');
  const secret = decryptSecret(user.mfa_secret);
  if (!verifyTotp(secret, body.code)) throw badRequest('کد واردشده صحیح نیست.');
  await tx(async () => {
    const enabled = await run("UPDATE users SET mfa_enabled = 1, mfa_method = 'totp', mfa_generation = mfa_generation + 1, updated_at = ? WHERE id = ? AND mfa_secret = ? AND mfa_enabled = 0", [nowIso(), user.id, user.mfa_secret]);
    if (!enabled.changes) throw badRequest('اطلاعات راه‌اندازی تغییر کرده است؛ دوباره تلاش کنید.');
    // Old sessions were issued without this second factor. Keep only the session
    // which completed enrollment, atomically with enabling the factor.
    await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', [nowIso(), user.id, req.auth!.sessionId]);
  });
  await writeAudit({ actorId: user.id, actorName: user.full_name, action: 'auth.mfa_enabled', entityType: 'user', entityId: user.id, ip: req.ip });
  res.json({ ok: true, data: { message: 'ورود دومرحله‌ای فعال شد.' } });
}));

// Enrollment and disable challenges both require the current password and a
// verified phone; an SMS login itself always uses password as first factor.
authRouter.post('/mfa/sms/challenge', requireAuth, rateLimit({ windowMs: 300_000, max: 8, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.kind === 'customer') throw forbidden();
  if (!await verifyPassword(body.password, user.password_hash)) throw badRequest('رمز عبور صحیح نیست.');
  if (user.mfa_enabled && user.mfa_method !== 'sms') throw badRequest('ابتدا روش فعلی را غیرفعال کنید.');
  if (!user.mfa_enabled && req.auth!.user.roleCode !== 'super_admin' && !(await getBool('auth.staff_password_login'))) throw forbidden('برای انتخاب این روش، ورود کارکنان با رمز عبور باید فعال باشد.');
  const result = await sendMfaSms(user, user.mfa_enabled ? 'disable' : 'enroll');
  res.json({ ok: true, data: result });
}));

authRouter.post('/mfa/sms/enable', requireAuth, rateLimit({ windowMs: 300_000, max: 8, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({ ticket: z.string().min(20).max(100), code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.kind === 'customer' || user.mfa_enabled || !(await getBool('auth.staff_sms_mfa_enabled'))) throw forbidden('فعال‌سازی پیامکی مجاز نیست.');
  await consumeMfaSms(body.ticket, body.code, user.id, 'enroll');
  await tx(async () => {
    const enabled = await run("UPDATE users SET mfa_enabled=1, mfa_method='sms', mfa_secret=NULL, mfa_generation=mfa_generation+1, updated_at=? WHERE id=? AND mfa_enabled=0 AND mobile=? AND mobile_verified=1 AND status='active'", [nowIso(), user.id, user.mobile]);
    if (!enabled.changes) throw badRequest('وضعیت حساب تغییر کرده است؛ دوباره تلاش کنید.');
    await run('UPDATE sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL', [nowIso(), user.id, req.auth!.sessionId]);
    await writeAudit({ actorId: user.id, action: 'auth.mfa_sms_enabled', entityType: 'user', entityId: user.id, ip: req.ip });
  });
  res.json({ ok: true, data: { message: 'ورود دومرحله‌ای پیامکی فعال شد.' } });
}));

authRouter.post('/mfa/disable', requireAuth, rateLimit({ windowMs: 300_000, max: 8, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({ password: z.string().min(1).max(200), code: z.string().min(6).max(6), ticket: z.string().min(20).max(100).optional() }).parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user?.mfa_enabled) throw badRequest('ورود دومرحله‌ای فعال نیست.');
  if (await getBool('auth.staff_mfa_required') || (await getBool('security.require_mfa_finance') && ['super_admin', 'manager', 'accountant'].includes(req.auth!.user.roleCode ?? ''))) {
    throw forbidden('ورود دومرحله‌ای برای کارکنان توسط مدیر سامانه الزامی شده است.');
  }
  if (!user.password_hash || !(await verifyPassword(body.password, user.password_hash))) {
    throw badRequest('رمز عبور صحیح نیست.');
  }
  if (user.mfa_method === 'sms') {
    if (!body.ticket) throw badRequest('ابتدا کد پیامک را درخواست کنید.');
    await consumeMfaSms(body.ticket, body.code, user.id, 'disable');
  } else if (!user.mfa_secret || !verifyTotp(decryptSecret(user.mfa_secret), body.code)) throw badRequest('کد تأیید صحیح نیست.');
  const disabled = await run("UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_generation = mfa_generation + 1, updated_at = ? WHERE id = ? AND mfa_enabled = 1 AND mfa_method = ? AND mfa_generation = ? AND COALESCE(password_hash, '') = ?", [nowIso(), user.id, user.mfa_method, user.mfa_generation, user.password_hash ?? '']);
  if (!disabled.changes) throw badRequest('وضعیت ورود دومرحله‌ای تغییر کرده است.');
  await writeAudit({ actorId: user.id, actorName: user.full_name, action: 'auth.mfa_disabled', entityType: 'user', entityId: user.id, ip: req.ip });
  res.json({ ok: true, data: { message: 'ورود دومرحله‌ای غیرفعال شد.' } });
}));

/** Bootstrap info for the login screen (no session needed). */
authRouter.get('/login-info', asyncRoute(async (_req, res) => {
  res.json({
    ok: true,
    data: {
      customerOtp: true,
      customerPassword: false,
      passwordReset: false,
      registrationOpen: await getBool('auth.customer_registration_open'),
      staffPassword: await getBool('auth.staff_password_login'),
      staffOtp: await getBool('auth.staff_otp_enabled'),
      siteName: await getString('site.name'),
    },
  });
}));

/** Internal helper used by the client to build the current session context. */
export async function contextForUser(userId: string, sessionId = '') {
  const user = await findUserById(userId);
  if (!user) throw unauthorized();
  return authContextFor(user, sessionId);
}

export { createSession };
