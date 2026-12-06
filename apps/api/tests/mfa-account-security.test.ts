import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, createStaff } from './helpers.js';
import { one } from '../src/db/index.js';
import { totp } from '../src/modules/auth/totp.js';
import { resetSuperAdminMfaFromConsole } from '../src/modules/auth/console-recovery.js';
import { ADMIN } from './helpers.js';

describe('personal MFA enrollment and profile security', () => {
  it('requires the password, preserves active secrets, invalidates old sessions and verifies login', async () => {
    const server = await app();
    const password = 'ExampleMfa#12345';
    const session = await createStaff('service_expert', { username: 'mfa_security_case', password, fullName: 'کارمند امنیت' });
    const me = await request(server).get('/api/auth/me').set('Cookie', session.cookie).expect(200);
    const userId = me.body.data.id;
    const otherLogin = await request(server).post('/api/auth/staff/login').send({ identifier: 'mfa_security_case', password }).expect(200);
    const otherCookie = otherLogin.headers['set-cookie'] as unknown as string[];
    await request(server).post('/api/auth/mfa/setup').set('Cookie', session.cookie).send({ password: 'wrong' }).expect(400);
    const setup = await request(server).post('/api/auth/mfa/setup').set('Cookie', session.cookie).send({ password }).expect(200);
    expect(setup.headers['cache-control']).toBe('no-store');
    const secret = setup.body.data.secret as string;
    await request(server).post('/api/auth/mfa/enable').set('Cookie', session.cookie).send({ code: '000000' === totp(secret) ? '111111' : '000000' }).expect(400);
    await request(server).post('/api/auth/mfa/enable').set('Cookie', session.cookie).send({ code: totp(secret) }).expect(200);
    await request(server).get('/api/auth/me').set('Cookie', otherCookie).expect(401);
    const before = await one<{mfa_secret: string}>('SELECT mfa_secret FROM users WHERE id = ?', [userId]);
    await request(server).post('/api/auth/mfa/setup').set('Cookie', session.cookie).send({ password }).expect(400);
    expect(await one('SELECT mfa_secret FROM users WHERE id = ?', [userId])).toEqual(before);
    await request(server).post('/api/auth/otp/request').send({ mobile: me.body.data.mobile, kind: 'staff', purpose: 'register' }).expect(403);
    await request(server).post('/api/auth/otp/verify').send({ mobile: me.body.data.mobile, kind: 'staff', purpose: 'register', code: '12345' }).expect(403);
    const admin = await adminSession();
    await request(server).patch(`/api/staff/${userId}`).set('Cookie', admin.cookie).send({ mfaRequired: false }).expect(400);
    const challenge = await request(server).post('/api/auth/staff/login').send({ identifier: 'mfa_security_case', password }).expect(200);
    expect(challenge.body.data.mfaRequired).toBe(true);
    await request(server).post('/api/auth/mfa/verify').send({ ticket: challenge.body.data.mfaToken, code: totp(secret), mode: 'totp' }).expect(200);
    await request(server).post('/api/auth/mfa/disable').set('Cookie', session.cookie).send({ password, code: totp(secret) }).expect(200);
  });

  it('requires the current password to change staff email and clears verification', async () => {
    const server = await app();
    const password = 'ExampleProfile#12345';
    const session = await createStaff('service_expert', { username: 'profile_security_case', password, fullName: 'کارمند آزمایشی' });
    await request(server).patch('/api/auth/profile').set('Cookie', session.cookie).send({ email: 'case@example.com' }).expect(400);
    await request(server).patch('/api/auth/profile').set('Cookie', session.cookie).send({ email: 'case@example.com', currentPassword: 'wrong' }).expect(400);
    await request(server).patch('/api/auth/profile').set('Cookie', session.cookie).send({ email: 'case@example.com', currentPassword: password }).expect(200);
    const me = await request(server).get('/api/auth/me').set('Cookie', session.cookie).expect(200);
    expect(me.body.data.email).toBe('case@example.com');
    expect(me.body.data.emailVerified).toBe(false);
    const admin = await adminSession();
    await request(server).patch(`/api/staff/${me.body.data.id}`).set('Cookie', admin.cookie).send({ mfaRequired: true }).expect(400);
  });
  it('console recovery is restricted to active super admins and revokes every session', async () => {
    const server = await app();
    const admin = await adminSession();
    const setup = await request(server).post('/api/auth/mfa/setup').set('Cookie', admin.cookie).send({ password: ADMIN.password }).expect(200);
    await request(server).post('/api/auth/mfa/enable').set('Cookie', admin.cookie).send({ code: totp(setup.body.data.secret) }).expect(200);
    await expect(resetSuperAdminMfaFromConsole('profile_security_case')).rejects.toThrow();
    await resetSuperAdminMfaFromConsole(ADMIN.username);
    await request(server).get('/api/auth/me').set('Cookie', admin.cookie).expect(401);
    const row = await one<{mfa_enabled: number; mfa_secret: string | null; mfa_deferrals: number}>('SELECT mfa_enabled, mfa_secret, mfa_deferrals FROM users WHERE username = ?', [ADMIN.username]);
    expect(row).toMatchObject({ mfa_enabled: 0, mfa_secret: null, mfa_deferrals: 5 });
  });

});

describe('staff avatar', () => {
  it('accepts only own uploaded avatars and displays chosen preset or photo', async () => {
    const server = await app();
    const staff = await createStaff('service_expert', {username:'avatar_owner',password:'Avatar#12345',fullName:'کارمند تصویر'});
    const other = await createStaff('service_expert', {username:'avatar_other',password:'Avatar#12345',fullName:'کارمند دوم'});
    await request(server).put('/api/auth/avatar/preset').set('Cookie',staff.cookie).send({preset:25}).expect(400);
    await request(server).put('/api/auth/avatar/preset').set('Cookie',staff.cookie).send({preset:2}).expect(200);
    expect((await request(server).get('/api/auth/me').set('Cookie',staff.cookie).expect(200)).body.data.avatar.preset).toBe(2);
    const file = await request(server).post('/api/files/upload?purpose=avatar').set('Cookie',staff.cookie).attach('file','../web/public/images/avatars/preset-01.webp').expect(201);
    const id = file.body.data.id;
    await request(server).put('/api/auth/avatar/photo').set('Cookie',other.cookie).send({fileId:id}).expect(403);
    await request(server).put('/api/auth/avatar/photo').set('Cookie',staff.cookie).send({fileId:id}).expect(200);
    await request(server).get(`/api/files/${id}`).set('Cookie',staff.cookie).expect(200);
    await request(server).get(`/api/files/${id}`).set('Cookie',other.cookie).expect(403);
    expect((await request(server).get('/api/auth/me').set('Cookie',staff.cookie).expect(200)).body.data.avatar.photoUrl).toBe(`/api/files/${id}`);
  }, 30000);
});
