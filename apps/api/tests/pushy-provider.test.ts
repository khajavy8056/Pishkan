import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import { one, q, run } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { dispatchNotification, engineOverview, listDevices, providerStatus } from '../src/modules/notifications/engine/index.js';
import { pushyConfig, resultFromPushy } from '../src/modules/notifications/engine/providers/pushy.js';
import { adminSession, app, newCustomer } from './helpers.js';

/**
 * The Pushy transport — the path for phones Google cannot reach.
 *
 * Everything here runs against a local stub of pushy.me. What is being pinned
 * down is not "does HTTP work" but the four things that decide whether a customer
 * on a filtered network gets a real notification:
 *
 *  - the request carries the data-only payload our own renderer needs, and the
 *    secret key never appears anywhere a customer or a log can see;
 *  - each answer Pushy gives means something specific: accepted, retry later, this
 *    token is gone, or this credential is wrong (which is not the phone's fault
 *    and must not be retried forever);
 *  - one phone is one ping: a Pushy token replaces the feed row for the same
 *    installation, and a later FCM token replaces the Pushy row;
 *  - the admin centre can see the channel's state, and the app can tell whether
 *    asking for a token is worth it.
 */

process.env.PISHKAN_PUSH_RATE_LIMIT = 'off';

const SECRET = 'pushy-secret-key-for-tests';
let stub: http.Server;
let base = '';
let behaviour: { status: number; body: unknown } = { status: 200, body: { success: true, id: 'push-1', sent: 1 } };
let received: { url: string; body: any }[] = [];

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && (req.url ?? '').startsWith('/push')) {
        let parsed: any = {};
        try { parsed = JSON.parse(raw || '{}'); } catch { parsed = {}; }
        received.push({ url: String(req.url), body: parsed });
        res.statusCode = behaviour.status;
        res.end(JSON.stringify(behaviour.body));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const address = stub.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

async function enable(overrides: Record<string, unknown> = {}) {
  await updateSettings({
    'push.pushy_enabled': true,
    'push.pushy_secret_key': SECRET,
    'push.pushy_endpoint': base,
    ...overrides,
  }, { id: 'test-admin', name: 'مدیر آزمون' });
}

beforeEach(async () => {
  received = [];
  behaviour = { status: 200, body: { success: true, id: 'push-1', sent: 1 } };
  await app();
  await enable();
});

let seq = 0;
/** One installation registered on the Pushy network, through the real endpoint. */
async function pushyPhone() {
  seq += 1;
  const customer = await newCustomer(`مشتری پوشی ${seq}`);
  const token = `pushy-token-${seq}-${Date.now()}-abcdefabcdefabcdef`;
  const response = await request(await app())
    .post('/api/push/devices')
    .set('Cookie', customer.session.cookie)
    .send({
      token,
      transport: 'pushy',
      installId: `pushy-${seq}-${Date.now()}`,
      platform: 'android',
      permission: 'granted',
      appVersion: '1.0.1273',
    });
  expect(response.status).toBe(200);
  expect(response.body.data.transport).toBe('pushy');
  return { customer, token };
}

async function notify(customer: any, eventType = 'request_stage') {
  seq += 1;
  const notificationId = `pushy-notice-${seq}-${Date.now()}`;
  await run(
    `INSERT INTO notifications (id, user_id, title, body, kind, link, created_at, dedupe_key, event_type)
     VALUES (?, ?, 'پروندهٔ شما به‌روز شد', 'مرحلهٔ تازه', 'info', '/app/requests/r1', ?, ?, ?)`,
    [notificationId, customer.id, new Date().toISOString(), notificationId, eventType],
  ).catch(() => undefined);
  const summary = await dispatchNotification(customer.id, {
    title: 'پروندهٔ شما به‌روز شد',
    body: 'مرحلهٔ تازه',
    link: '/app/requests/r1',
    tag: `stage:${notificationId}`,
    kind: 'info',
    notificationId,
  }, { notificationId, only: ['pushy'] });
  return summary;
}

describe('pushy: the push network for phones without Google', () => {
  it('delivers the data-only payload our own renderer needs, and keeps the key secret', async () => {
    const admin = await adminSession();
    const { customer } = await pushyPhone();
    const summary = await notify(customer);
    expect(summary.sent).toBe(1);
    expect(summary.failed).toBe(0);

    expect(received).toHaveLength(1);
    // The key travels in the query string, as Pushy's API requires — and nowhere
    // else.
    expect(received[0].url).toContain('api_key=');
    expect(JSON.stringify(received[0].body)).not.toContain(SECRET);
    // Data only: a `notification` block would hand rendering to Pushy and bring
    // back the white square on vendor ROMs.
    expect(received[0].body).not.toHaveProperty('notification');
    expect(received[0].body.data).toMatchObject({
      title: 'پروندهٔ شما به‌روز شد',
      link: '/app/requests/r1',
      kind: 'info',
    });
    expect(received[0].body.to).toMatch(/^pushy-token-/);
    // The category's sound, chosen in the panel, rides along.
    expect(typeof received[0].body.data.sound).toBe('string');

    // Nothing the customer or an operator can open may contain the key.
    const response = await request(await app()).get('/api/notification-engine/overview').set('Cookie', admin.cookie).expect(200);
    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    const settings = await request(await app()).get('/api/settings/admin').set('Cookie', admin.cookie).expect(200);
    expect(JSON.stringify(settings.body)).not.toContain(SECRET);
    const overview = await engineOverview();
    expect(JSON.stringify(overview)).not.toContain(SECRET);
  });

  it('reports a wrong credential as a configuration problem, not a device failure', async () => {
    const { customer } = await pushyPhone();
    behaviour = { status: 401, body: { error: 'Invalid API key', success: false } };
    const summary = await notify(customer);
    expect(summary.sent).toBe(0);

    const job = await one<any>("SELECT * FROM notification_jobs WHERE provider = 'pushy' ORDER BY created_at DESC LIMIT 1");
    expect(job.status).toBe('dead');
    expect(job.last_error_code).toBe('PUSHY_AUTH');
    // The phone is untouched: a bad key is the office's problem, not the device's.
    const device = await one<any>('SELECT active, failure_count FROM customer_devices WHERE token LIKE ?', ['pushy-token-%']);
    expect(Number(device.active)).toBe(1);
  });

  it('retires a token Pushy says does not exist, and retries a provider that is merely busy', async () => {
    const { customer, token } = await pushyPhone();
    behaviour = { status: 404, body: { error: 'Device token not found', success: false } };
    await notify(customer);
    const device = await one<any>('SELECT active, revoked_at, token_state FROM customer_devices WHERE token = ?', [token]);
    expect(Number(device.active)).toBe(0);
    expect(device.revoked_at).toBeTruthy();

    const second = await pushyPhone();
    behaviour = { status: 429, body: { error: 'Rate limit exceeded', success: false } };
    const summary = await notify(second.customer);
    expect(summary.sent).toBe(0);
    expect(summary.retried).toBeGreaterThanOrEqual(1);
    const job = await one<any>(
      "SELECT * FROM notification_jobs WHERE provider = 'pushy' AND device_id = ? ORDER BY created_at DESC LIMIT 1",
      [`cd:${(await one<any>('SELECT id FROM customer_devices WHERE token = ?', [second.token]))!.id}`],
    );
    expect(job.status).toBe('failed');
    expect(job.next_attempt_at).toBeTruthy();
  });

  it('answers "not configured" instead of failing, and says so where the panel looks', async () => {
    await updateSettings({ 'push.pushy_enabled': false }, { id: 'test-admin', name: 'مدیر آزمون' });
    expect((await pushyConfig()).problem).toContain('خاموش');
    const providers = await providerStatus();
    expect(providers.pushy.ok).toBe(false);
    const { customer } = await pushyPhone();
    const summary = await notify(customer);
    expect(summary).toMatchObject({ sent: 0, failed: 0, notAttempted: true });
    expect(received).toHaveLength(0);

    // An empty value in the settings form means "keep the stored secret", so the
    // key is cleared the way a fresh install looks: no row value at all.
    await updateSettings({ 'push.pushy_enabled': true }, { id: 'test-admin', name: 'مدیر آزمون' });
    await run("UPDATE settings SET value = '' WHERE key = 'push.pushy_secret_key'");
    expect((await pushyConfig()).problem).toContain('کلید');
  });

  it('keeps one phone to one ping when its transport changes', async () => {
    const installId = `swap-${Date.now()}`;
    const customer = await newCustomer('مشتری تغییر مسیر');
    const server = await app();
    // First the feed row (no token at all), then a Pushy token for the same install.
    await request(server).post('/api/push/devices').set('Cookie', customer.session.cookie)
      .send({ token: `feed:${installId}`, transport: 'feed', installId, platform: 'android' }).expect(200);
    await request(server).post('/api/push/devices').set('Cookie', customer.session.cookie)
      .send({ token: `pushy-swap-${Date.now()}-abcdefabcdefabcdef`, transport: 'pushy', installId, platform: 'android' }).expect(200);
    const rows = await q<any>('SELECT token, transport FROM customer_devices WHERE user_id = ?', [customer.id]);
    expect(rows.filter((row) => row.transport === 'feed')).toHaveLength(0);
    expect(rows.some((row) => row.transport === 'pushy')).toBe(true);

    // And the other direction: a working FCM token replaces the Pushy row.
    await request(server).post('/api/push/devices').set('Cookie', customer.session.cookie)
      .send({ token: `fcm-swap-${Date.now()}-ffffffffffffffff`, transport: 'fcm', installId, platform: 'android' }).expect(200);
    const after = await q<any>('SELECT transport FROM customer_devices WHERE user_id = ?', [customer.id]);
    expect(after.some((row) => row.transport === 'pushy')).toBe(false);
    expect(after.some((row) => row.transport === 'fcm')).toBe(true);
  });

  it('shows the transport in the admin device list and tells the app whether to ask for a token', async () => {
    const { customer } = await pushyPhone();
    const devices = await listDevices(customer.id);
    const pushy = devices.find((device) => device.provider === 'pushy');
    expect(pushy).toBeTruthy();
    const response = await request(await app()).get('/api/push/devices/status').set('Cookie', customer.session.cookie).expect(200);
    expect(response.body.data.pushyDevices).toBeGreaterThanOrEqual(1);
    expect(response.body.data.devices).toBeGreaterThanOrEqual(1);

    const config = await request(await app()).get('/api/app/config').expect(200);
    expect(config.body.data.pushy).toMatchObject({ enabled: true });
    expect(config.body.data.pushy.appId).toBeTruthy();
    // The public config must never carry the secret.
    expect(JSON.stringify(config.body)).not.toContain(SECRET);
  });
});

describe('pushy answer mapping', () => {
  it('classifies each documented answer', () => {
    expect(resultFromPushy(200, { success: true })).toMatchObject({ accepted: true });
    expect(resultFromPushy(401, { error: 'Invalid API key' })).toMatchObject({ accepted: false, retryable: false, code: 'PUSHY_AUTH' });
    expect(resultFromPushy(403, {})).toMatchObject({ code: 'PUSHY_AUTH' });
    expect(resultFromPushy(429, {})).toMatchObject({ retryable: true, code: 'HTTP_429' });
    expect(resultFromPushy(503, {})).toMatchObject({ retryable: true, code: 'HTTP_503' });
    expect(resultFromPushy(404, {})).toMatchObject({ deadDevice: true });
    expect(resultFromPushy(400, { error: 'Invalid device token' })).toMatchObject({ deadDevice: true });
    expect(resultFromPushy(400, { error: 'Bad payload' })).toMatchObject({ retryable: false, deadDevice: false, code: 'HTTP_400' });
    // A provider that says "no" in a body but returns 200 is not an acceptance.
    expect(resultFromPushy(200, { success: false })).toMatchObject({ accepted: false });
    // Unknown answers are retried, because "unknown" is not "lost".
    expect(resultFromPushy(302, {})).toMatchObject({ retryable: true });
  });
});
