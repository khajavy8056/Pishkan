import { one, run } from '../src/db/index.js';
import fs from 'node:fs';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/http/app.js';
import { migrate } from '../src/db/migrate.js';
import { runSeed } from '../src/modules/catalog/seed.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { resetRateLimits } from '../src/http/middleware.js';
import { closeDb } from '../src/db/index.js';
import { env } from '../src/env.js';
import { createSession } from '../src/modules/auth/service.js';

let appPromise: Promise<Express> | null = null;
let seeded = false;

export const ADMIN = { username: 'testadmin', password: 'TestAdmin#12345' };
export const CUSTOMER = { mobile: '09121112233', fullName: 'مشتری آزمایشی' };
export const ACCOUNTANT = { username: 'acc_test', password: 'Accountant#12345', fullName: 'حسابدار آزمایشی' };
export const EXPERT = { username: 'expert_test', password: 'Expert#12345', fullName: 'کارشناس آزمایشی' };

/** Fresh database + seeded catalogue for the whole test run (single fork). */
export async function setup() {
  if (!seeded) {
    // Mirror the production startup's media-root provisioning. Backup tests
    // can then remove it explicitly to exercise the fail-closed path.
    fs.mkdirSync(env.uploadDir, { recursive: true });
    if (env.dbDriver === 'sqlite') {
      // start from an empty file so repeated local runs are deterministic
      for (const suffix of ['', '-wal', '-shm']) {
        const file = `${env.sqliteFile}${suffix}`;
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
    } else {
      // The SQLite path gets a brand-new file per process. PostgreSQL is a
      // real server with a persistent database, so without this reset the
      // second run starts on top of the first one's rows: `createStaff` hits
      // a duplicate username, and a setting changed by an earlier test file
      // stays changed for every file after it.
      //
      // This is why the suite never caught a dialect difference: the SQLite
      // runs were always clean, so they could not show what a dirty database
      // does.
      await resetPostgresSchema();
    }
    await migrate();
    await runSeed({
      admin: { ...ADMIN, fullName: 'مدیر آزمایشی' },
      log: () => undefined,
    });

    // Customer authentication is fixed to phone OTP; tests use the console SMS transport.
    await updateSettings({
      'auth.customer_otp_enabled': true,
      'auth.staff_otp_enabled': true,
      'sms.enabled': true,
      'sms.provider': 'console',
      'sms.otp_template_id': '',
      'services.auto_assign': true,
      'services.auto_assign_strategy': 'least_loaded',
    }, { id: 'system', name: 'test-bootstrap' }, { confirmCritical: true });
    seeded = true;
  }
  if (!appPromise) appPromise = createApp();
  return appPromise;
}

/**
 * Drop and recreate `public`. Only ever called by the test harness, and only
 * when the driver is postgres — a guard is cheap insurance against a future
 * refactor that copies this import somewhere it does not belong.
 */
async function resetPostgresSchema(): Promise<void> {
  if (env.dbDriver !== 'postgres') {
    throw new Error('resetPostgresSchema is only valid for the postgres driver');
  }
  const { q } = await import('../src/db/index.js');
  await q('DROP SCHEMA IF EXISTS public CASCADE');
  await q('CREATE SCHEMA public');
}

export async function app() {
  return setup();
}

export async function resetDb() {
  await closeDb();
}

export interface Session { cookie: string[] }

/** Log in through one of the two separated doors and return a cookie jar. */
export async function solveCaptcha(server: Express, purpose: 'login_staff' | 'login_customer', audience: 'customer' | 'staff', identifier: string) {
  const res = await request(server).post('/api/captcha/public/challenge').send({ purpose, audience, identifier });
  if (!res.body?.ok) throw new Error(`captcha challenge failed: ${JSON.stringify(res.body)}`);
  const data = res.body.data;
  if (!data?.required) return null;
  if (data.provider === 'basic_slider') {
    const row = await one<any>('SELECT answer_payload FROM captcha_challenges WHERE id=?', [data.challengeId]);
    const payload = JSON.parse(row?.answer_payload ?? '{}');
    return { challengeId: data.challengeId, x: Number(payload.answerX) };
  }
  throw new Error(`Unsupported captcha provider in tests: ${data.provider}`);
}

export async function staffCaptcha(server: Express, identifier: string) {
  return solveCaptcha(server, 'login_staff', 'staff', identifier);
}


export async function customerOtpLogin(server: Express, mobile: string) {
  const requested = await request(server).post('/api/auth/otp/request').send({
    mobile, kind: 'customer', purpose: 'login',
  });
  if (requested.status !== 200 || !requested.body?.data?.debugCode) {
    throw new Error(`customer OTP request failed: ${JSON.stringify(requested.body)}`);
  }
  const captcha = await solveCaptcha(server, 'login_customer', 'customer', mobile);
  const response = await request(server).post('/api/auth/otp/verify').send({
    mobile, code: requested.body.data.debugCode, kind: 'customer', purpose: 'login', ...(captcha ? { captcha } : {}),
  });
  if (!response.body?.ok) throw new Error(`customer OTP verification failed: ${JSON.stringify(response.body)}`);
  const cookie = response.headers['set-cookie'] as unknown as string[];
  return { response, session: { cookie } as Session };
}

/** Create a new customer through the same verified-phone registration contract used by the app. */
export async function registerCustomerViaOtp(
  mobile: string,
  fullName: string,
  options: { referralCode?: string; cityId?: string; email?: string; nationalId?: string } = {},
) {
  // Shared fixture databases often create many customers in one test file.
  // Reset only the process-local HTTP throttles before this one setup request;
  // per-mobile OTP cooldown and verification semantics still run normally.
  resetRateLimits();
  const server = await app();
  const requested = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'customer' });
  if (requested.status !== 200 || !requested.body?.data?.debugCode) {
    throw new Error(`customer registration OTP request failed: ${JSON.stringify(requested.body)}`);
  }
  const verified = await request(server).post('/api/auth/otp/registration/verify').send({
    mobile, code: requested.body.data.debugCode,
  });
  if (verified.status !== 200 || !verified.body?.data?.registrationToken) {
    throw new Error(`customer registration OTP verification failed: ${JSON.stringify(verified.body)}`);
  }
  const completion = await request(server).post('/api/auth/otp/registration/complete').send({
    registrationToken: verified.body.data.registrationToken,
    fullName,
    ...(options.cityId ? { cityId: options.cityId } : {}),
    ...(options.referralCode ? { referralCode: options.referralCode } : {}),
    ...(options.email ? { email: options.email } : {}),
    ...(options.nationalId ? { nationalId: options.nationalId } : {}),
  });
  if (completion.status !== 201 || !completion.body?.ok) {
    throw new Error(`customer registration completion failed: ${JSON.stringify(completion.body)}`);
  }
  return { completion, session: { cookie: completion.headers['set-cookie'] as unknown as string[] } as Session };
}

async function customerFixtureSession(userId: string): Promise<Session> {
  const session = await createSession(userId, { ip: '127.0.0.1', userAgent: 'pishkan-test-fixture' });
  return { cookie: [`${env.sessionCookie}=${session.token}`] };
}

export async function login(identifier: string, password: string, audience: 'customer' | 'staff' = 'staff'): Promise<Session> {
  const server = await app();
  if (audience === 'customer') return (await customerOtpLogin(server, identifier)).session;
  const res = await request(server).post(`/api/auth/${audience}/login`).send({ identifier, password });
  if (res.body.ok) return { cookie: res.headers['set-cookie'] as unknown as string[] };
  if (res.body?.error?.code !== 'captcha_required') throw new Error(`login failed for ${identifier}: ${JSON.stringify(res.body)}`);
  const captcha = await solveCaptcha(server, 'login_staff', 'staff', identifier);
  const retry = await request(server).post(`/api/auth/${audience}/login`).send({ identifier, password, ...(captcha ? { captcha } : {}) });
  if (!retry.body.ok) throw new Error(`login failed for ${identifier}: ${JSON.stringify(retry.body)}`);
  return { cookie: retry.headers['set-cookie'] as unknown as string[] };
}

export async function adminSession() {
  return login(ADMIN.username, ADMIN.password);
}

export async function customerSession() {
  const server = await app();
  let customer = await one<{ id: string }>("SELECT id FROM users WHERE mobile=? AND kind='customer'", [CUSTOMER.mobile]);
  let session: Session;
  if (!customer) {
    const created = await registerCustomerViaOtp(CUSTOMER.mobile, CUSTOMER.fullName);
    customer = await one<{ id: string }>("SELECT id FROM users WHERE mobile=? AND kind='customer'", [CUSTOMER.mobile]);
    if (!customer) throw new Error('OTP registration completed but the fixture customer was not created');
    session = created.session;
  } else {
    session = await customerFixtureSession(customer.id);
  }
  await request(server).patch('/api/auth/profile').set('Cookie', session.cookie).send({
    firstName: 'مشتری', lastName: 'آزمایشی', nationalId: '0013546295', cityId: 'tehran',
  }).expect(200);
  return session;
}

/** A brand-new phone-verified customer, for isolation and wallet-scope tests. */
export async function newCustomer(name = 'مشتری دوم', options: { referralCode?: string; cityId?: string; email?: string; nationalId?: string } = {}) {
  const mobile = `0935${Math.floor(1000000 + Math.random() * 8999999)}`;
  const created = await registerCustomerViaOtp(mobile, name, options);
  if (created.completion.body.data.requiresApproval) throw new Error('newCustomer fixture requires an active account');
  const server = await app();
  const session = created.session;
  await request(server).patch('/api/auth/profile').set('Cookie', session.cookie).send({
    firstName: 'مشتری', lastName: 'دوم', nationalId: options.nationalId ?? '0013546295', cityId: options.cityId ?? 'tehran',
  }).expect(200);
  const me = await request(server).get('/api/auth/me').set('Cookie', session.cookie).expect(200);
  return { session, id: me.body.data.id as string, mobile };
}

export async function createStaff(roleCode: string, user: { username: string; password: string; fullName: string }) {
  const admin = await adminSession();
  const server = await app();
  const res = await request(server)
    .post('/api/staff')
    .set('Cookie', admin.cookie)
    .send({
      fullName: user.fullName,
      mobile: `0912${Math.floor(1000000 + Math.random() * 8999999)}`,
      username: user.username,
      password: user.password,
      roleCode,
      employeeCode: `T-${Math.floor(Math.random() * 9000 + 1000)}`,
    });
  if (!res.body.ok) throw new Error(`createStaff failed: ${JSON.stringify(res.body)}`);
  // A controlled verified fixture, not an implicit production ownership claim.
  await run('UPDATE users SET mobile_verified=1 WHERE id=?',[res.body.data.id]);
  return login(user.username, user.password);
}

export async function firstServiceId(): Promise<{ id: string; title: string; required: boolean }> {
  const server = await app();
  const res = await request(server).get('/api/public/services?pageSize=1');
  const service = res.body.data[0];
  return { id: service.id, title: service.title, required: true };
}

export function auth(session: Session) {
  return { Cookie: session.cookie };
}

/**
 * True when the suite is running against SQLite.
 *
 * Some features are *defined* in terms of the SQLite database file: the
 * one-file restore package stores a literal `database.sqlite` inside a zip, and
 * the backup/restore round trip swaps that file. They are not portability bugs,
 * they are SQLite-only by design, and the production route rejects them on
 * PostgreSQL with an explicit message. Guard those suites with this flag so a
 * PostgreSQL run reports "skipped" instead of "failed" — a red test that means
 * "wrong engine" trains people to ignore red tests.
 */
export const isSqlite = env.dbDriver === 'sqlite';
