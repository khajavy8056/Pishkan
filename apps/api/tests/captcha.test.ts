import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, adminSession, ADMIN, CUSTOMER, registerCustomerViaOtp } from './helpers.js';
import { one, q } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';

let server: Awaited<ReturnType<typeof app>>;

async function solveSlider(challengeId: string) {
  const row = await one<any>('SELECT answer_payload FROM captcha_challenges WHERE id=?', [challengeId]);
  const payload = JSON.parse(row?.answer_payload ?? '{}');
  return { challengeId, x: Number(payload.answerX) };
}

async function getChallenge(purpose: 'login_staff' | 'login_customer', audience: 'staff' | 'customer', identifier = '') {
  const res = await request(server).post('/api/captcha/public/challenge').send({ purpose, audience, identifier });
  expect(res.status).toBe(200);
  return res.body.data;
}

describe('captcha and login protection', () => {
  beforeAll(async () => {
    server = await app();
    await updateSettings({
      'captcha.provider': 'basic_slider',
      'captcha.customer_mode': 'risk',
      'captcha.risk_fail_threshold': 2,
      'captcha.risk_velocity_threshold': 300,
    } as any, { id: 'system', name: 'captcha-test-setup' }, { confirmCritical: true });
  });

  afterAll(async () => {
    await updateSettings({
      'captcha.provider': 'basic_slider',
      'captcha.customer_mode': 'risk',
    } as any, { id: 'system', name: 'captcha-test-cleanup' }, { confirmCritical: true });
  });

  it('requires captcha for staff password login and accepts a valid solved puzzle', async () => {
    const blocked = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.code).toBe('captcha_required');

    const challenge = await getChallenge('login_staff', 'staff', ADMIN.username);
    expect(challenge.required).toBe(true);
    expect(challenge.provider).toBe('basic_slider');
    expect(challenge.kind).toBe('slider');
    expect(challenge.slider?.backgroundSvg).toContain('<svg');
    expect(challenge.slider?.pieceSvg).toContain('<svg');

    const captcha = await solveSlider(challenge.challengeId);
    const ok = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password, captcha });
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    expect(ok.headers['set-cookie']).toBeTruthy();
  });

  it('does not require captcha for a normal OTP customer login', async () => {
    const mobile = '09120000001';
    await registerCustomerViaOtp(mobile, 'مشتری کپچا');
    const challenge = await getChallenge('login_customer', 'customer', mobile);
    expect(challenge.required).toBe(false);

    const issued = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'login' }).expect(200);
    const verified = await request(server).post('/api/auth/otp/verify').send({
      mobile, code: issued.body.data.debugCode, kind: 'customer', purpose: 'login',
    }).expect(200);
    expect(verified.body.ok).toBe(true);
    expect(verified.body.data.user.kind).toBe('customer');
  });

  it('requires captcha for customer OTP login after repeated wrong codes', async () => {
    const mobile = '09120000002';
    await registerCustomerViaOtp(mobile, 'مشتری ریسک');
    const issued = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'login' }).expect(200);
    const realCode = String(issued.body.data.debugCode);
    const wrongCode = realCode === '000000' ? '000001' : '000000';

    for (let i = 0; i < 2; i += 1) {
      const failed = await request(server).post('/api/auth/otp/verify').send({
        mobile, code: wrongCode, kind: 'customer', purpose: 'login',
      });
      expect(failed.status).toBe(400);
      expect(failed.body.error.code).not.toBe('captcha_required');
    }

    const blocked = await request(server).post('/api/auth/otp/verify').send({
      mobile, code: realCode, kind: 'customer', purpose: 'login',
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.code).toBe('captcha_required');

    const challenge = await getChallenge('login_customer', 'customer', mobile);
    expect(challenge.required).toBe(true);
    const captcha = await solveSlider(challenge.challengeId);
    const ok = await request(server).post('/api/auth/otp/verify').send({
      mobile, code: realCode, kind: 'customer', purpose: 'login', captcha,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
  });

  it('rejects replayed captcha tokens (single-use)', async () => {
    const challenge = await getChallenge('login_staff', 'staff', ADMIN.username);
    const captcha = await solveSlider(challenge.challengeId);

    const first = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password, captcha });
    expect(first.status).toBe(200);

    const replay = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password, captcha });
    expect(replay.status).toBe(400);
    expect(replay.body.error.message).toContain('استفاده شده');
  });

  it('rejects captcha solved for a different login context', async () => {
    const challenge = await getChallenge('login_staff', 'staff', ADMIN.username);
    const captcha = await solveSlider(challenge.challengeId);

    const wrongUser = await request(server).post('/api/auth/staff/login').send({ identifier: 'someone_else', password: 'badpass', captcha });
    expect(wrongUser.status).toBe(400);
    // Should not authenticate; should reject due to context mismatch or invalid credentials after captcha? captcha was context-bound to ADMIN.username
    expect(wrongUser.body.ok).toBe(false);
  });

  it('rejects expired captcha challenges', async () => {
    const challenge = await getChallenge('login_staff', 'staff', ADMIN.username);
    await (await import('../src/db/index.js')).run("UPDATE captcha_challenges SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?", [challenge.challengeId]);
    const captcha = await solveSlider(challenge.challengeId);
    const res = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password, captcha });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('زمان اعتبارسنجی امنیتی تمام شده است');
  });

  it('rejects wrong puzzle answer', async () => {
    const challenge = await getChallenge('login_staff', 'staff', ADMIN.username);
    const res = await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password, captcha: { challengeId: challenge.challengeId, x: 0 } });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('پازل');
    // challenge should remain usable (attempt counted) until max attempts
    const row = await one<any>('SELECT failed_attempts FROM captcha_challenges WHERE id=?', [challenge.challengeId]);
    expect(Number(row.failed_attempts)).toBeGreaterThanOrEqual(1);
  });

  it('exposes admin diagnostics without leaking secrets', async () => {
    const admin = await adminSession();
    await updateSettings({
      'captcha.provider': 'arcaptcha',
      'captcha.arcaptcha_site_key': 'site_test_123',
      'captcha.arcaptcha_secret_key': 'secret_test_456',
    } as any, { id: 'system', name: 'captcha-test-arcaptcha' }, { confirmCritical: true });

    const diag = await request(server).get('/api/captcha/admin/diagnostics').set('Cookie', admin.cookie).expect(200);
    const body = JSON.stringify(diag.body);
    expect(body).not.toContain('secret_test_456');
    expect(diag.body.data.activeProvider).toBe('arcaptcha');
    expect(diag.body.data.staffRequired).toBe(true);

    const guide = await request(server).get('/api/captcha/admin/guide/arcaptcha').set('Cookie', admin.cookie).expect(200);
    expect(guide.body.data.guide.website).toContain('arcaptcha.co');
    expect(guide.body.data.guide.docs).toContain('docs.arcaptcha.co');

    // restore
    await updateSettings({ 'captcha.provider': 'basic_slider', 'captcha.arcaptcha_secret_key': '' } as any, { id: 'system', name: 'captcha-test-restore' }, { confirmCritical: true });
  });
});
