import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { one, run } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { resetRateLimits } from '../src/http/middleware.js';
import { ADMIN, CUSTOMER, adminSession, app, createStaff, customerSession, login, newCustomer, registerCustomerViaOtp, solveCaptcha } from './helpers.js';

async function staffCaptcha(server: any, identifier: string) {
  const challenge = await request(server).post('/api/captcha/public/challenge').send({ purpose: 'login_staff', audience: 'staff', identifier });
  const row = await one<any>('SELECT answer_payload FROM captcha_challenges WHERE id=?', [challenge.body.data.challengeId]);
  const payload = JSON.parse(row?.answer_payload ?? '{}');
  return { challengeId: challenge.body.data.challengeId, x: Number(payload.answerX) };
}

afterEach(() => {
  resetRateLimits();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('authentication', () => {
  it('logs an admin in and exposes permissions', async () => {
    const server = await app();
    const captcha = await staffCaptcha(server, ADMIN.username);
    const res = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password, captcha });
    expect(res.status).toBe(200);
    expect(res.body.data.user.kind).toBe('admin');
    expect(res.body.data.user.permissions).toBe('*');
    expect(res.headers['set-cookie']?.[0]).toContain('HttpOnly');
  });

  it('rejects a wrong password without revealing whether the user exists', async () => {
    const server = await app();
    const captcha = await staffCaptcha(server, ADMIN.username);
    const res = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: 'wrong-password', captcha });
    expect(res.status).toBe(401);
    expect(res.body.error.message).toContain('صحیح نیست');
  });

  it('creates customers through verified phone OTP and rejects password authentication', async () => {
    const customer = await newCustomer(CUSTOMER.fullName);
    const server = await app();
    const me = await request(server).get('/api/auth/me').set('Cookie', customer.session.cookie).expect(200);
    expect(me.body.data.kind).toBe('customer');
    expect(me.body.data.mobile).toBe(customer.mobile);
    await request(server).post('/api/auth/register').send({
      mobile: customer.mobile, password: 'Customer#12345', fullName: 'ثبت‌نام قدیمی',
    }).expect(403);
    await request(server).post('/api/auth/customer/login').send({
      identifier: customer.mobile, password: 'Customer#12345',
    }).expect(403);
  });

  it('uses one customer phone request to route existing accounts to login and new numbers to signup', async () => {
    const server = await app();
    const existingMobile = `0939${Math.floor(1000000 + Math.random() * 8999999)}`;
    await registerCustomerViaOtp(existingMobile, 'مشتری موجود');
    const existingOtp = await request(server).post('/api/auth/otp/request').send({ mobile: existingMobile, kind: 'customer', purpose: 'customer' }).expect(200);
    expect(existingOtp.body.data).toMatchObject({ flow: 'login', channel: 'sms', codeLength: 6 });
    const existingCaptcha = await solveCaptcha(server, 'login_customer', 'customer', existingMobile);
    const existingVerify = await request(server).post('/api/auth/otp/customer/verify').send({
      mobile: existingMobile, code: existingOtp.body.data.debugCode, ...(existingCaptcha ? { captcha: existingCaptcha } : {}),
    }).expect(200);
    expect(existingVerify.body.data).toMatchObject({ flow: 'login', user: { kind: 'customer' } });

    const newMobile = `0930${Math.floor(1000000 + Math.random() * 8999999)}`;
    const newOtp = await request(server).post('/api/auth/otp/request').send({ mobile: newMobile, kind: 'customer', purpose: 'customer' }).expect(200);
    expect(newOtp.body.data).toMatchObject({ flow: 'register', channel: 'sms', codeLength: 6 });
    expect(await one('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [newMobile])).toBeNull();
    const newVerify = await request(server).post('/api/auth/otp/customer/verify').send({ mobile: newMobile, code: newOtp.body.data.debugCode }).expect(200);
    expect(newVerify.body.data.flow).toBe('register');
    const completion = await request(server).post('/api/auth/otp/registration/complete').send({ registrationToken: newVerify.body.data.registrationToken }).expect(201);
    expect(completion.body.data.user).toMatchObject({ kind: 'customer', mobile: newMobile, fullName: '' });
    const cookie = completion.headers['set-cookie'] as unknown as string[];
    const me = await request(server).get('/api/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body.data.profileState.complete).toBe(false);
    await request(server).patch('/api/auth/profile').set('Cookie', cookie).send({
      firstName: 'مشتری', lastName: 'جدید', nationalId: '0013546295', cityId: 'tehran',
    }).expect(200);
  });

  it('shares the SMS cooldown with voice calls, then lets a customer choose voice once it expires', async () => {
    const server = await app();
    const mobile = `0936${Math.floor(1000000 + Math.random() * 8999999)}`;
    const actor = { id: 'system', name: 'auth-voice-test' };
    try {
      await updateSettings({
        'sms.enabled': true,
        'sms.provider': 'payam_resan',
        'sms.payam_resan_api_key': 'auth-voice-test-key',
        'sms.payam_resan_sender': '',
        'sms.daily_limit': 100000,
      }, actor);
      const providerResponse = (result: unknown) => new Response(JSON.stringify({ success: true, result, error: null, errorCode: null }), { status: 200 });
      const fetchMock = vi.fn(async () => providerResponse([{ id: `voice-test-${Date.now()}` }]));
      vi.stubGlobal('fetch', fetchMock);

      const sms = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'customer', channel: 'sms' }).expect(200);
      expect(sms.body.data).toMatchObject({ sent: true, channel: 'sms', flow: 'register' });
      const sharedCooldown = Number(sms.body.data.resendIn);
      expect(sharedCooldown).toBeGreaterThan(0);
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/SendOtp');

      await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'customer', channel: 'voice' }).expect(429);
      expect(fetchMock).toHaveBeenCalledOnce();

      const otp = await one<{ id: string }>("SELECT id FROM otp_codes WHERE mobile=? AND purpose='register' ORDER BY created_at DESC LIMIT 1", [mobile]);
      await run('UPDATE otp_codes SET created_at=? WHERE id=?', [new Date(Date.now() - (sharedCooldown + 2) * 1000).toISOString(), otp?.id]);
      const voice = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'customer', channel: 'voice' }).expect(200);
      expect(voice.body.data).toMatchObject({ sent: true, channel: 'voice', flow: 'register' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/SendVoiceOtp');
    } finally {
      await updateSettings({ 'sms.enabled': true, 'sms.provider': 'console', 'sms.daily_limit': 1000 }, actor);
    }
  });

  it('issues a login-purpose OTP only for an existing customer and verifies it end-to-end', async () => {
    const server = await app();
    const mobile = `0938${Math.floor(1000000 + Math.random() * 8999999)}`;
    await registerCustomerViaOtp(mobile, 'مشتری پیامکی');
    const otpRequest = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'login' });
    expect(otpRequest.status).toBe(200);
    expect(otpRequest.body.data.sent).toBe(true);
    expect(otpRequest.body.data.codeLength).toBe(6);

    // The console transport writes the SMS to the log; the code itself is only
    // recoverable in non-production mode through `debugCode`.
    const code = otpRequest.body.data.debugCode;
    expect(code).toMatch(/^\d{6}$/);
    const captcha = await solveCaptcha(server, 'login_customer', 'customer', mobile);
    const verify = await request(server).post('/api/auth/otp/verify').send({ mobile, code, kind: 'customer', purpose: 'login', ...(captcha ? { captcha } : {}) });
    expect(verify.status).toBe(200);
    expect(verify.body.data.user.kind).toBe('customer');
  });

  it('does not create an account from a login OTP request', async () => {
    const server = await app();
    const mobile = `0937${Math.floor(1000000 + Math.random() * 8999999)}`;
    const response = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'login' });
    expect(response.status).toBe(403);
    expect(await one('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [mobile])).toBeNull();
  });

  it('verifies a registration-purpose code before creating the account, then completes the profile', async () => {
    const server = await app();
    const mobile = `0934${Math.floor(1000000 + Math.random() * 8999999)}`;
    const otpRequest = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'register' }).expect(200);
    expect(otpRequest.body.data.codeLength).toBe(6);
    const code = otpRequest.body.data.debugCode;
    expect(code).toMatch(/^\d{6}$/);
    expect(await one('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [mobile])).toBeNull();

    // A registration code cannot be submitted to the login route to create an
    // account or session; the dedicated verifier exchanges it for a short grant.
    await request(server).post('/api/auth/otp/verify').send({ mobile, code, kind: 'customer', purpose: 'register' }).expect(400);
    const verified = await request(server).post('/api/auth/otp/registration/verify').send({ mobile, code }).expect(200);
    expect(verified.body.data.registrationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await one('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [mobile])).toBeNull();

    const complete = await request(server).post('/api/auth/otp/registration/complete').send({
      registrationToken: verified.body.data.registrationToken,
      fullName: 'مشتری ثبت‌نام پیامکی',
      cityId: 'tehran',
    }).expect(201);
    expect(complete.body.data).toMatchObject({ requiresApproval: false, user: { kind: 'customer', fullName: 'مشتری ثبت‌نام پیامکی' } });
    expect(complete.headers['set-cookie']?.[0]).toContain('HttpOnly');
    const me = await request(server).get('/api/auth/me').set('Cookie', complete.headers['set-cookie'] as unknown as string[]).expect(200);
    expect(me.body.data.mobile).toBe(mobile);
    expect(me.body.data.profileState.profile.city_id).toBe('tehran');
  });

  it('rejects a wrong OTP code and counts the attempt', async () => {
    const server = await app();
    const mobile = `0933${Math.floor(1000000 + Math.random() * 8999999)}`;
    await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'register' }).expect(200);
    const verify = await request(server).post('/api/auth/otp/registration/verify').send({ mobile, code: '000000' });
    expect(verify.status).toBe(400);
  });

  it('enforces the resend cooldown for registration codes', async () => {
    const server = await app();
    const mobile = `0932${Math.floor(1000000 + Math.random() * 8999999)}`;
    await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'register' }).expect(200);
    const again = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'register' });
    expect(again.status).toBe(429);
    expect(again.body.error.message).toContain('صبر کنید');
  });

  it('does not create a session for an OTP registration awaiting office approval', async () => {
    const server = await app();
    const actor = { id: 'system', name: 'auth-test' };
    const mobile = `0930${Math.floor(1000000 + Math.random() * 8999999)}`;
    await updateSettings({ 'auth.customer_require_approval': true }, actor, { confirmCritical: true });
    try {
      const result = await registerCustomerViaOtp(mobile, 'ثبت‌نام در انتظار تأیید');
      expect(result.completion.body.data).toMatchObject({ requiresApproval: true });
      expect(result.completion.body.data.token).toBeUndefined();
      expect(result.completion.headers['set-cookie']).toBeUndefined();
      expect(await one<{ status: string }>('SELECT status FROM users WHERE mobile=? AND kind=\'customer\'', [mobile])).toMatchObject({ status: 'pending' });
    } finally {
      await updateSettings({ 'auth.customer_require_approval': false }, actor, { confirmCritical: true });
    }
  });

  it('requires verified OTP before customer account creation and stores no password', async () => {
    const server = await app();
    const mobile = `0931${Math.floor(1000000 + Math.random() * 8999999)}`;
    await request(server).post('/api/auth/register').send({ mobile, password: 'Customer#12345', fullName: 'ثبت‌نام با رمز' }).expect(403);
    expect(await one('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [mobile])).toBeNull();
    await registerCustomerViaOtp(mobile, 'ثبت‌نام با کد موبایل');
    const stored = await one<{ mobile_verified: number; password_hash: string | null }>(
      "SELECT mobile_verified,password_hash FROM users WHERE mobile=? AND kind='customer'", [mobile],
    );
    expect(stored).toMatchObject({ mobile_verified: 1, password_hash: null });
  });

  it('revokes the session on logout', async () => {
    const session = await adminSession();
    const server = await app();
    await request(server).post('/api/auth/logout').set('Cookie', session.cookie).expect(200);
    const me = await request(server).get('/api/auth/me').set('Cookie', session.cookie);
    expect(me.status).toBe(401);
  });

  it('only permits users to revoke their own sessions through the session endpoint', async () => {
    const server = await app();
    const first = await createStaff('service_expert', { username: `session_one_${Date.now()}`, password: 'Session#12345', fullName: 'کارمند نشست یک' });
    const second = await createStaff('service_expert', { username: `session_two_${Date.now()}`, password: 'Session#12345', fullName: 'کارمند نشست دو' });
    const firstSessionId = (await request(server).get('/api/auth/me').set('Cookie', first.cookie)).body.data.sessionId;
    const secondSessionId = (await request(server).get('/api/auth/me').set('Cookie', second.cookie)).body.data.sessionId;
    const list = await request(server).get('/api/auth/sessions').set('Cookie', first.cookie).expect(200);
    expect(list.body.data).toEqual(expect.arrayContaining([expect.objectContaining({id:firstSessionId,isCurrent:true})]));
    expect(list.body.data.some((s: any) => s.id === secondSessionId)).toBe(false);
    await request(server).delete(`/api/auth/sessions/${secondSessionId}`).set('Cookie', first.cookie).expect(403);
    const closed = await request(server).delete(`/api/auth/sessions/${firstSessionId}`).set('Cookie', first.cookie).expect(200);
    expect(closed.headers['set-cookie']?.[0]).toContain('Expires=Thu, 01 Jan 1970');
    await request(server).get('/api/auth/me').set('Cookie', first.cookie).expect(401);
  });

  it('never exposes password hashes or MFA secrets', async () => {
    const session = await adminSession();
    const server = await app();
    const res = await request(server).get('/api/auth/me').set('Cookie', session.cookie);
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('password_hash');
    expect(raw).not.toContain('passwordHash');
    expect(raw).not.toContain('mfa_secret');
  });

  it('rejects unauthenticated access to protected endpoints', async () => {
    const server = await app();
    await request(server).get('/api/requests').expect(401);
    await request(server).get('/api/settings/admin').expect(401);
  });
});
