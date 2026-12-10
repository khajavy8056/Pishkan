import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app, adminSession, createStaff, ADMIN, staffCaptcha } from './helpers.js';
import { totp } from '../src/modules/auth/totp.js';

describe('staff MFA enrollment policy', () => {
  it('requires an enrolled super admin and limits each login to five atomic deferrals', async () => {
    const server = await app();
    const admin = await adminSession();
    const staff = await createStaff('service_expert', { username: 'grace_staff', password: 'GraceStaff#12345', fullName: 'کارمند آزمون' });
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({values:{'auth.staff_mfa_required':true},confirmCritical:true}).expect(400);
    const setup = await request(server).post('/api/auth/mfa/setup').set('Cookie', admin.cookie).send({ password: ADMIN.password }).expect(200);
    await request(server).post('/api/auth/mfa/enable').set('Cookie', admin.cookie).send({ code: totp(setup.body.data.secret) }).expect(200);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({values:{'auth.staff_mfa_required':true},confirmCritical:true}).expect(200);
    // Sessions predating the policy are gated too; the API cannot be bypassed.
    await request(server).get('/api/v1/staff').set('Cookie', staff.cookie).expect(403);
    for (let i = 0; i < 5; i++) {
      const captcha = await staffCaptcha(server, 'grace_staff');
      const login = await request(server).post('/api/auth/staff/login').send({ identifier: 'grace_staff', password: 'GraceStaff#12345', captcha }).expect(200);
      const cookie = login.headers['set-cookie'] as unknown as string[];
      const me = await request(server).get('/api/auth/me').set('Cookie', cookie).expect(200);
      expect(me.body.data.mfaEnrollmentPending).toBe(true);
      expect(me.body.data.mfaDeferralsRemaining).toBe(5 - i);
      await request(server).get('/api/staff').set('Cookie', cookie).expect(403);
      await request(server).post('/api/auth/mfa/defer').set('Cookie', cookie).expect(200);
      await request(server).post('/api/auth/mfa/defer').set('Cookie', cookie).expect(400);
      expect((await request(server).get('/api/auth/me').set('Cookie', cookie)).body.data.mfaEnrollmentPending).toBe(false);
      await request(server).post('/api/auth/logout').set('Cookie', cookie).expect(200);
    }
    const captcha6 = await staffCaptcha(server, 'grace_staff');
    const sixth = await request(server).post('/api/auth/staff/login').send({ identifier: 'grace_staff', password: 'GraceStaff#12345', captcha: captcha6 }).expect(200);
    const cookie = sixth.headers['set-cookie'] as unknown as string[];
    expect((await request(server).get('/api/auth/me').set('Cookie', cookie)).body.data.mfaDeferralsRemaining).toBe(0);
    await request(server).post('/api/auth/mfa/defer').set('Cookie', cookie).expect(403);
    await request(server).get('/api/staff').set('Cookie', cookie).expect(403);
    const staffSetup = await request(server).post('/api/auth/mfa/setup').set('Cookie', cookie).send({ password: 'GraceStaff#12345' }).expect(200);
    await request(server).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: totp(staffSetup.body.data.secret) }).expect(200);
    expect((await request(server).get('/api/auth/me').set('Cookie', cookie)).body.data.mfaEnrollmentPending).toBe(false);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'auth.staff_mfa_required': false }, confirmCritical: true }).expect(200);
    await request(server).post('/api/auth/mfa/disable').set('Cookie', admin.cookie).send({ password: ADMIN.password, code: totp(setup.body.data.secret) }).expect(200);
  }, 30000);
});
