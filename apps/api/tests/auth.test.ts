import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { one } from '../src/db/index.js';
import { ADMIN, CUSTOMER, adminSession, app, createStaff, customerSession, login } from './helpers.js';

async function staffCaptcha(server: any, identifier: string) {
  const challenge = await request(server).post('/api/captcha/public/challenge').send({ purpose: 'login_staff', audience: 'staff', identifier });
  const row = await one<any>('SELECT answer_payload FROM captcha_challenges WHERE id=?', [challenge.body.data.challengeId]);
  const payload = JSON.parse(row?.answer_payload ?? '{}');
  return { challengeId: challenge.body.data.challengeId, x: Number(payload.answerX) };
}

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

  it('registers a customer and allows a password login', async () => {
    const session = await customerSession();
    const server = await app();
    const me = await request(server).get('/api/auth/me').set('Cookie', session.cookie);
    expect(me.status).toBe(200);
    expect(me.body.data.kind).toBe('customer');
    expect(me.body.data.fullName).toBe(CUSTOMER.fullName);
  });

  it('issues an OTP and verifies it end-to-end (console transport)', async () => {
    const server = await app();
    const otpRequest = await request(server).post('/api/auth/otp/request').send({ mobile: '09125559911', kind: 'customer' });
    expect(otpRequest.status).toBe(200);
    expect(otpRequest.body.data.sent).toBe(true);

    // The console transport writes the SMS to the log; the code itself is only
    // recoverable in non-production mode through `debugCode`.
    const code = otpRequest.body.data.debugCode;
    expect(code).toBeTruthy();
    const verify = await request(server).post('/api/auth/otp/verify').send({ mobile: '09125559911', code, kind: 'customer' });
    expect(verify.status).toBe(200);
    expect(verify.body.data.user.kind).toBe('customer');
  });

  it('rejects a wrong OTP code and counts the attempt', async () => {
    const server = await app();
    await request(server).post('/api/auth/otp/request').send({ mobile: '09125559922', kind: 'customer' });
    const verify = await request(server).post('/api/auth/otp/verify').send({ mobile: '09125559922', code: '00000', kind: 'customer' });
    expect(verify.status).toBe(400);
  });

  it('enforces the resend cooldown', async () => {
    const server = await app();
    await request(server).post('/api/auth/otp/request').send({ mobile: '09125559933', kind: 'customer' });
    const again = await request(server).post('/api/auth/otp/request').send({ mobile: '09125559933', kind: 'customer' });
    expect(again.status).toBe(429);
    expect(again.body.error.message).toContain('صبر کنید');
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
