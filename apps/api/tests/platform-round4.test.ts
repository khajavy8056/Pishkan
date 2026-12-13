import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { ADMIN, CUSTOMER, adminSession, app, customerSession, login, customerOtpLogin, staffCaptcha } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { ensureSettingDefaults } from '../src/modules/settings/service.js';

/**
 * Round 4 — fixed customer phone OTP policy + editable landing.
 *
 * Customers enter only through the phone OTP flow. Password-login and reset
 * compatibility routes are closed for customers, while staff keep their
 * separate password door and email recovery path.
 */

async function createStaffWithMobile(username: string, mobile: string, password = 'Expert#12345') {
  const server = await app();
  const admin = await adminSession();
  const res = await request(server)
    .post('/api/staff')
    .set('Cookie', admin.cookie)
    .send({
      fullName: 'کارشناس آزمون درها',
      mobile,
      username,
      password,
      roleCode: 'service_expert',
      employeeCode: `R4-${Math.floor(Math.random() * 9000 + 1000)}`,
    });
  if (!res.body.ok) throw new Error(`createStaffWithMobile failed: ${JSON.stringify(res.body)}`);
  await run('UPDATE users SET mobile_verified=1 WHERE id=?', [res.body.data.id]);
  return { id: res.body.data.id as string, username, password, mobile };
}

describe('separated login doors', () => {
  it('customer password login is unavailable while staff password login remains functional', async () => {
    const server = await app();
    const customerPassword = await request(server).post('/api/auth/customer/login')
      .send({ identifier: ADMIN.username, password: ADMIN.password });
    expect(customerPassword.status).toBe(403);
    expect(customerPassword.headers['set-cookie']).toBeUndefined();

    const rightDoorCaptcha = await staffCaptcha(server, ADMIN.username);
    const rightDoor = await request(server).post('/api/auth/staff/login')
      .send({ identifier: ADMIN.username, password: ADMIN.password, captcha: rightDoorCaptcha });
    expect(rightDoor.status).toBe(200);
    expect(rightDoor.body.data.user.kind).toBe('admin');
  });

  it('customers sign in with OTP and cannot use passwords at either login door', async () => {
    await customerSession();
    const server = await app();
    const wrongStaffCaptcha = await staffCaptcha(server, CUSTOMER.mobile);
    const wrongStaffDoor = await request(server).post('/api/auth/staff/login')
      .send({ identifier: CUSTOMER.mobile, password: 'Customer#12345', ...(wrongStaffCaptcha ? { captcha: wrongStaffCaptcha } : {}) });
    expect(wrongStaffDoor.status).toBe(401);

    await request(server).post('/api/auth/customer/login')
      .send({ identifier: CUSTOMER.mobile, password: 'Customer#12345' }).expect(403);
    const otp = await customerOtpLogin(server, CUSTOMER.mobile);
    expect(otp.response.body.data.user.kind).toBe('customer');
  });

  it('the closed customer-password door does not count as a staff credential failure', async () => {
    const server = await app();
    const staff = await createStaffWithMobile('r4_door_expert', '09129990001');
    const before = await one<any>('SELECT failed_attempts FROM users WHERE username=?', [staff.username]);
    for (let i = 0; i < 3; i += 1) {
      const res = await request(server).post('/api/auth/customer/login')
        .send({ identifier: staff.username, password: staff.password });
      expect(res.status).toBe(403);
    }
    const after = await one<any>('SELECT failed_attempts FROM users WHERE username=?', [staff.username]);
    expect(Number(after?.failed_attempts)).toBe(Number(before?.failed_attempts));
    const session = await login(staff.username, staff.password, 'staff');
    const me = await request(server).get('/api/auth/me').set('Cookie', session.cookie);
    expect(me.status).toBe(200);
    expect(me.body.data.kind).toBe('staff');
  });

  it('the legacy /login shim requires an explicit audience and blocks customer passwords', async () => {
    const server = await app();
    const missing = await request(server).post('/api/auth/login')
      .send({ identifier: ADMIN.username, password: ADMIN.password });
    expect(missing.status).toBe(400);

    const captcha = await staffCaptcha(server, ADMIN.username);
    const explicit = await request(server).post('/api/auth/login')
      .send({ identifier: ADMIN.username, password: ADMIN.password, audience: 'staff', captcha });
    expect(explicit.status).toBe(200);

    const customerDoor = await request(server).post('/api/auth/login')
      .send({ identifier: ADMIN.username, password: ADMIN.password, audience: 'customer' });
    expect(customerDoor.status).toBe(403);
  });

  it('customer OTP login rejects a staff-only mobile instead of auto-creating a customer', async () => {
    const server = await app();
    const staff = await createStaffWithMobile('r4_shared_mobile', '09129998877');

    const otpRequest = await request(server).post('/api/auth/otp/request')
      .send({ mobile: staff.mobile, kind: 'customer', purpose: 'login' });
    expect(otpRequest.status).toBe(403);
    expect(await one('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [staff.mobile])).toBeNull();

    const staffSession = await login(staff.username, staff.password, 'staff');
    const me = await request(server).get('/api/auth/me').set('Cookie', staffSession.cookie).expect(200);
    expect(me.body.data.kind).toBe('staff');
    expect(me.body.data.id).toBe(staff.id);
  });

  it('password reset at the customer door cannot touch a staff-only mobile', async () => {
    const server = await app();
    const staff = await createStaffWithMobile('r4_reset_target', '09129998866');

    const reset = await request(server).post('/api/auth/otp/request')
      .send({ mobile: staff.mobile, kind: 'customer', purpose: 'reset' });
    expect(reset.status).toBe(403);

    // The staff password is untouched.
    const session = await login(staff.username, staff.password, 'staff');
    expect(session.cookie?.length).toBeGreaterThan(0);
  });

  it('OTP endpoints require the door to be named', async () => {
    const server = await app();
    const res = await request(server).post('/api/auth/otp/request').send({ mobile: '09129990002' });
    expect(res.status).toBe(400);
  });
});

describe('editable landing surface', () => {
  it('bootstrap exposes landing settings and real counters', async () => {
    const server = await app();
    const res = await request(server).get('/api/public/bootstrap');
    expect(res.status).toBe(200);
    const { settings, stats } = res.body.data;
    expect(settings['landing.hero_subtitle']).toContain('همراه شما');
    expect(settings['landing.app_android_url']).toBe('/downloads/pishkan-android-latest.apk');
    // Round-2 install surface: three destinations, all unpublished by default,
    // and the coming-soon cards switched on so the page can ship before release.
    expect(settings['landing.app_bazaar_url']).toBe('');
    expect(settings['landing.app_myket_url']).toBe('');
    expect(settings['landing.app_coming_soon']).toBe(true);
    expect(settings['site.name_en']).toBeTruthy();
    expect(JSON.parse(settings['landing.features'])).toHaveLength(6);
    expect(stats.services).toBeGreaterThanOrEqual(190);
    expect(stats.customers).toBeGreaterThanOrEqual(1);
    expect(stats.completedRequests).toBeGreaterThanOrEqual(0);
  });

  it('rewrites a legacy install label exactly once, and never after release', async () => {
    await app();
    const read = () => one<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'landing.app_button_label'",
    );

    // The pre-split value named the only button; it now labels the APK card.
    await run("UPDATE settings SET value='دریافت اپلیکیشن' WHERE key='landing.app_button_label'");
    await run("UPDATE settings SET value='' WHERE key='landing.app_android_url'");
    await ensureSettingDefaults();
    expect((await read())?.value).toBe('دانلود مستقیم');

    // Wording the office chose is never touched.
    await run("UPDATE settings SET value='از بازار بگیرید' WHERE key='landing.app_button_label'");
    await ensureSettingDefaults();
    expect((await read())?.value).toBe('از بازار بگیرید');

    // And once a real APK link exists, the migration stops firing entirely.
    await run("UPDATE settings SET value='دریافت اپلیکیشن' WHERE key='landing.app_button_label'");
    await run("UPDATE settings SET value='https://example.ir/app.apk' WHERE key='landing.app_android_url'");
    await ensureSettingDefaults();
    expect((await read())?.value).toBe('دریافت اپلیکیشن');

    await run("UPDATE settings SET value='' WHERE key='landing.app_android_url'");
  });

  it('an admin edit to landing settings is served to the public immediately', async () => {
    const server = await app();
    const admin = await adminSession();
    const marker = 'زیرعنوان آزمایشی دور چهارم';
    const put = await request(server).put('/api/settings/admin')
      .set('Cookie', admin.cookie)
      .send({ values: { 'landing.hero_subtitle': marker } });
    expect(put.status).toBe(200);

    const res = await request(server).get('/api/public/bootstrap');
    expect(res.body.data.settings['landing.hero_subtitle']).toBe(marker);

    // Restore the default copy for the rest of the suite.
    await request(server).put('/api/settings/admin')
      .set('Cookie', admin.cookie)
      .send({ values: { 'landing.hero_subtitle': 'همراه شما در انجام امور اداری و خدمات دولتی' } })
      .expect(200);
  });

  it('brand logo asset is 404 until a logo file is configured', async () => {
    const server = await app();
    const res = await request(server).get('/api/public/brand-asset/logo');
    expect(res.status).toBe(404);
  });
});
