import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { ADMIN, app, adminSession, createStaff, staffCaptcha } from './helpers.js';
import { totp } from '../src/modules/auth/totp.js';
import { one, run } from '../src/db/index.js';

describe('SMS second factor', () => {
  it('is opt-in by super-admin, requires verified phone and password, and cannot use SMS for both factors', async () => {
    const server = await app();
    const admin = await adminSession();
    const staff = await createStaff('service_expert', { username: 'mfa_sms_test', password: 'SmsStaff#12345', fullName: 'کارمند پیامک' });
    const me = await request(server).get('/api/auth/me').set('Cookie', staff.cookie).expect(200);
    const uid = me.body.data.id;
    await request(server).post('/api/auth/mfa/sms/challenge').set('Cookie', staff.cookie).send({ password: 'SmsStaff#12345' }).expect(403);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'auth.staff_sms_mfa_enabled': true } }).expect(400);
    const setup = await request(server).post('/api/auth/mfa/setup').set('Cookie', admin.cookie).send({ password: ADMIN.password }).expect(200);
    await request(server).post('/api/auth/mfa/enable').set('Cookie', admin.cookie).send({ code: totp(setup.body.data.secret) }).expect(200);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'auth.staff_sms_mfa_enabled': true } }).expect(200);
    await run('UPDATE users SET mobile_verified=0 WHERE id=?', [uid]);
    await request(server).post('/api/auth/mfa/sms/challenge').set('Cookie', staff.cookie).send({ password: 'SmsStaff#12345' }).expect(403);
    await run('UPDATE users SET mobile_verified=1 WHERE id=?', [uid]);
    const challenge = await request(server).post('/api/auth/mfa/sms/challenge').set('Cookie', staff.cookie).send({ password: 'SmsStaff#12345' }).expect(200);
    expect(challenge.body.data.debugCode).toMatch(/^\d{6}$/);
    await request(server).post('/api/auth/mfa/sms/enable').set('Cookie', staff.cookie).send({ ticket:challenge.body.data.token, code:challenge.body.data.debugCode }).expect(200);
    expect(await one('SELECT mfa_enabled,mfa_method,mfa_secret FROM users WHERE id=?', [uid])).toMatchObject({mfa_enabled:1,mfa_method:'sms',mfa_secret:null});
    const otp = await request(server).post('/api/auth/otp/request').send({ mobile:me.body.data.mobile, kind:'staff' }).expect(200);
    const otpCaptcha = await staffCaptcha(server, me.body.data.mobile);
    await request(server).post('/api/auth/otp/verify').send({ mobile:me.body.data.mobile, code:otp.body.data.debugCode, kind:'staff', captcha: otpCaptcha }).expect(403);
    // Turning off new SMS enrollment does not lock out enrolled accounts.
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'auth.staff_sms_mfa_enabled': false } }).expect(200);
    const captcha1 = await staffCaptcha(server, 'mfa_sms_test');
    const login = await request(server).post('/api/auth/staff/login').send({identifier:'mfa_sms_test',password:'SmsStaff#12345',captcha:captcha1}).expect(200);
    expect(login.body.data.mode).toBe('otp');
    const ticket = login.body.data.mfaToken, code = login.body.data.debugCode;
    await request(server).post('/api/auth/mfa/verify').send({ticket, code, mode:'totp'}).expect(403);
    const captcha2 = await staffCaptcha(server, 'mfa_sms_test');
    const login2 = await request(server).post('/api/auth/staff/login').send({identifier:'mfa_sms_test',password:'SmsStaff#12345',captcha:captcha2}).expect(200);
    const verified = await request(server).post('/api/auth/mfa/verify').send({ticket:login2.body.data.mfaToken, code:login2.body.data.debugCode, mode:'otp'}).expect(200);
    const cookie = verified.headers['set-cookie'] as unknown as string[];
    await request(server).post('/api/auth/mfa/verify').send({ticket:login2.body.data.mfaToken, code:login2.body.data.debugCode, mode:'otp'}).expect(401);
    const disable = await request(server).post('/api/auth/mfa/sms/challenge').set('Cookie',cookie).send({password:'SmsStaff#12345'}).expect(200);
    await request(server).post('/api/auth/mfa/disable').set('Cookie',cookie).send({password:'SmsStaff#12345', ticket:disable.body.data.token, code:disable.body.data.debugCode}).expect(200);
    await request(server).post('/api/auth/mfa/disable').set('Cookie',admin.cookie).send({password:ADMIN.password,code:totp(setup.body.data.secret)}).expect(200);
  }, 30000);
});
