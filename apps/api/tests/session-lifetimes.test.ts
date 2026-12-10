import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, createStaff, newCustomer, staffCaptcha } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { totp } from '../src/modules/auth/totp.js';

describe('separate absolute session lifetimes', () => {
  it('uses staff and customer settings for new sessions and limits existing sessions', async () => {
    const server = await app();
    const staff = await createStaff('service_expert',{username:'ttl_staff',password:'StaffTtl#12345',fullName:'کارمند زمان'});
    const customer = await newCustomer('مشتری زمان');
    const staffMe = (await request(server).get('/api/auth/me').set('Cookie',staff.cookie).expect(200)).body.data;
    const customerMe = (await request(server).get('/api/auth/me').set('Cookie',customer.session.cookie).expect(200)).body.data;
    const staffSession = await one<{created_at:string;expires_at:string}>('SELECT created_at,expires_at FROM sessions WHERE id=?',[staffMe.sessionId]);
    const customerSession = await one<{created_at:string;expires_at:string}>('SELECT created_at,expires_at FROM sessions WHERE id=?',[customerMe.sessionId]);
    expect((Date.parse(staffSession!.expires_at)-Date.parse(staffSession!.created_at))/3600000).toBeCloseTo(24,1);
    expect((Date.parse(customerSession!.expires_at)-Date.parse(customerSession!.created_at))/3600000).toBeCloseTo(168,1);
    const actor = {id:'system',name:'test'};
    await expect(updateSettings({'auth.staff_session_ttl_hours':25},actor)).rejects.toThrow();
    await updateSettings({'auth.staff_session_ttl_hours':2,'auth.session_ttl_hours':336},actor);
    const old = new Date(Date.now()-3*3600000).toISOString();
    await run('UPDATE sessions SET created_at=? WHERE id=?',[old,staffMe.sessionId]);
    await request(server).get('/api/auth/me').set('Cookie',staff.cookie).expect(401);
    // A session that has been restricted cannot revive after raising the setting.
    await updateSettings({'auth.staff_session_ttl_hours':24},actor);
    await request(server).get('/api/auth/me').set('Cookie',staff.cookie).expect(401);
    await request(server).get('/api/auth/me').set('Cookie',customer.session.cookie).expect(200);
    const next = await request(server).post('/api/auth/customer/login').send({identifier:customer.mobile,password:'Customer#12345'}).expect(200);
    const nextMe = (await request(server).get('/api/auth/me').set('Cookie',next.headers['set-cookie'] as unknown as string[]).expect(200)).body.data;
    const newCustomerSession = await one<{created_at:string;expires_at:string}>('SELECT created_at,expires_at FROM sessions WHERE id=?',[nextMe.sessionId]);
    expect((Date.parse(newCustomerSession!.expires_at)-Date.parse(newCustomerSession!.created_at))/3600000).toBeCloseTo(336,1);
    await updateSettings({'auth.session_ttl_hours':168},actor);
  },30000);
  it('enforces the staff limit on MFA bearer sessions too', async () => {
    const server=await app(), password='BearerTtl#12345';
    const staff=await createStaff('service_expert',{username:'ttl_bearer',password,fullName:'کارمند دومرحله‌ای'});
    const setup=(await request(server).post('/api/auth/mfa/setup').set('Cookie',staff.cookie).send({password}).expect(200)).body.data;
    await request(server).post('/api/auth/mfa/enable').set('Cookie',staff.cookie).send({code:totp(setup.secret)}).expect(200);
    const captcha = await staffCaptcha(server, 'ttl_bearer');
    const login=(await request(server).post('/api/auth/staff/login').send({identifier:'ttl_bearer',password,captcha}).expect(200)).body.data;
    const verified=(await request(server).post('/api/auth/mfa/verify').send({ticket:login.mfaToken,code:totp(setup.secret),mode:'totp'}).expect(200)).body.data;
    const me=(await request(server).get('/api/auth/me').set('Authorization',`Bearer ${verified.token}`).expect(200)).body.data;
    await run('UPDATE sessions SET created_at=? WHERE id=?',[new Date(Date.now()-25*3600000).toISOString(),me.sessionId]);
    await request(server).get('/api/auth/me').set('Authorization',`Bearer ${verified.token}`).expect(401);
  },30000);

});
