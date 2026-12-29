import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { one, q, run } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { resetAccessTokenCache } from '../src/modules/notifications/fcm.js';
import { signApnsJwt, resultFromReason, apnsHost } from '../src/modules/notifications/engine/providers/apns.js';
import {
  dispatchNotification, drain, engineOverview, providerStatus, testDevice, listDevices,
} from '../src/modules/notifications/engine/index.js';
import { claimDue, enqueue, queueStats } from '../src/modules/notifications/engine/queue.js';
import { adminSession, app, newCustomer } from './helpers.js';

/**
 * The notification engine, against a local stub of Google.
 *
 * What is pinned down here is the contract the rest of the system relies on:
 *
 *  - one notice becomes one job per device, and enqueueing it twice is a no-op
 *    (a retry, a resend and the sweeper can all fire at once);
 *  - a provider that refuses for now leaves a retryable job with a backoff,
 *    a provider that says the token is gone retires the device, and neither
 *    case throws into the business flow;
 *  - an account with only a feed identity is *not* deviceless;
 *  - the admin surface reports device state from the server's side and never
 *    leaks a token.
 */

let server: Awaited<ReturnType<typeof app>>;
let admin: any;
let calls = { token: 0, send: 0 };
let sendBehaviour: { status: number; body: unknown } = { status: 200, body: { name: 'projects/p/messages/1' } };
let google: http.Server;
let googleBase = '';

/**
 * A real (throwaway) RSA key, because the engine actually signs the assertion.
 *
 * A placeholder key would "enable" the channel and then fail at signing time,
 * which is a NETWORK code — the kind of false diagnosis these tests exist to
 * catch, not to reproduce.
 */
const fakeAccount = () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return JSON.stringify({
    type: 'service_account',
    project_id: 'pishkan-engine-test',
    private_key_id: 'abc',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    client_email: 'notifier@pishkan-engine-test.iam.gserviceaccount.com',
    // The OAuth exchange is stubbed too: reaching the real endpoint is impossible
    // from this sandbox and irrelevant to what is being tested.
    token_uri: `${googleBase}/token`,
  });
};

async function configurePush(overrides: Record<string, unknown> = {}) {
  const actor = await one<any>(
    "SELECT u.id, u.full_name FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'super_admin' LIMIT 1",
  );
  await updateSettings(
    {
      'push.fcm_enabled': true,
      'push.fcm_service_account': fakeAccount(),
      'push.fcm_endpoint': googleBase,
      ...overrides,
    },
    { id: actor!.id as string, name: (actor!.full_name ?? 'admin') as string },
    { confirmCritical: true },
  );
  resetAccessTokenCache();
}

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
  google = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/token') {
        calls.token += 1;
        res.end(JSON.stringify({ access_token: 'ya29.engine', expires_in: 3600 }));
        return;
      }
      if (req.url?.endsWith('/messages:send')) {
        calls.send += 1;
        res.statusCode = sendBehaviour.status;
        res.end(JSON.stringify(sendBehaviour.body));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve));
  const address = google.address();
  googleBase = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => google.close(() => resolve()));
  await q('DELETE FROM notification_jobs').catch(() => undefined);
  await q('DELETE FROM customer_devices').catch(() => undefined);
});

/** A fresh notice row, because a job always points at a stored notice. */
async function seedNotice(userId: string, key: string): Promise<string> {
  const notificationId = `ntf-engine-${key}`;
  await run(
    `INSERT INTO notifications (id, user_id, title, body, kind, link, created_at, dedupe_key, event_type)
     VALUES (?, ?, ?, ?, 'info', '/app/notifications', ?, ?, 'test')
     ON CONFLICT(dedupe_key) DO NOTHING`,
    [notificationId, userId, 'مرحلهٔ پرونده به‌روز شد', 'بررسی کارشناس', new Date().toISOString(), `engine-${key}`],
  ).catch(async () => {
    // Some drivers reject ON CONFLICT on a nullable unique column; a plain insert
    // is enough because these keys are unique per test.
    await run(
      `INSERT INTO notifications (id, user_id, title, body, kind, link, created_at, dedupe_key, event_type)
       VALUES (?, ?, ?, ?, 'info', '/app/notifications', ?, ?, 'test')`,
      [notificationId, userId, 'مرحلهٔ پرونده به‌روز شد', 'بررسی کارشناس', new Date().toISOString(), `engine-${key}`],
    );
  });
  return notificationId;
}

describe('the queue: one job per device, never two', () => {
  it('enqueueing the same notice to the same device twice queues it once', async () => {
    const created = await newCustomer('مشتری تست صف اعلان');
    const notificationId = await seedNotice(created.id, 'queue-idem');
    const first = await enqueue({
      notificationId, userId: created.id, deviceId: 'cd:dev-1', provider: 'fcm', channel: 'fcm',
    });
    const second = await enqueue({
      notificationId, userId: created.id, deviceId: 'cd:dev-1', provider: 'fcm', channel: 'fcm',
    });
    expect(first.inserted).toBe(true);
    // The retry, the resend button and the sweeper must not produce a second tray
    // entry for a notice the customer already has.
    expect(second.inserted).toBe(false);
    const rows = await q<any>('SELECT * FROM notification_jobs WHERE notification_id = ?', [notificationId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('queued');
  });

  it('claims a due job exactly once, so two workers cannot send it twice', async () => {
    const created = await newCustomer('مشتری تست قفل صف');
    const notificationId = await seedNotice(created.id, 'queue-claim');
    const queued = await enqueue({
      notificationId, userId: created.id, deviceId: 'cd:dev-2', provider: 'fcm', channel: 'fcm',
    });
    const firstClaim = await claimDue(200);
    const secondClaim = await claimDue(200);
    expect(firstClaim.some((job) => job.id === queued.id)).toBe(true);
    expect(secondClaim.some((job) => job.id === queued.id)).toBe(false);
  });

  it('counts what is waiting, what failed and what gave up', async () => {
    const stats = await queueStats();
    expect(stats.queued + stats.processing + stats.accepted + stats.failed + stats.dead + stats.skipped)
      .toBeGreaterThan(0);
  });
});

describe('dispatching a notice', () => {
  it('reports an account with no device as deviceless — and one with a feed identity as reachable', async () => {
    const created = await newCustomer('مشتری تست فید موتور');
    const first = await seedNotice(created.id, 'dispatch-empty');
    const empty = await dispatchNotification(created.id, {
      title: 't', body: 'b', link: '', tag: 'tag', kind: 'info',
    }, { notificationId: first });
    expect(empty.withoutDevice).toBe(1);

    // A phone Google cannot reach still receives notices from the feed; it is
    // registered under `feed:<install id>` and must never be counted as missing.
    const installId = `and-${created.id.slice(0, 8)}-feed`;
    const registered = await request(server)
      .post('/api/push/devices')
      .set('Cookie', created.session.cookie)
      .send({ token: `feed:${installId}`, transport: 'feed', installId, platform: 'android' });
    expect(registered.status).toBe(200);

    const second = await seedNotice(created.id, 'dispatch-feed');
    const result = await dispatchNotification(created.id, {
      title: 't', body: 'b', link: '', tag: 'tag', kind: 'info',
    }, { notificationId: second });
    expect(result.withoutDevice).toBe(0);
    expect(result.feed).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);
  });

  it('sends an FCM device through the provider and records acceptance, not delivery', async () => {
    await configurePush();
    const created = await newCustomer('مشتری تست ارسال موتور');
    sendBehaviour = { status: 200, body: { name: 'projects/p/messages/9' } };
    const token = `fcm-engine-${Date.now()}-aaaaaaaaaaaaaaaa`;
    const registered = await request(server)
      .post('/api/push/devices')
      .set('Cookie', created.session.cookie)
      .send({ token, transport: 'fcm', installId: `and-${Date.now()}-engine1`, platform: 'android', permission: 'granted' });
    expect(registered.status).toBe(200);

    const notificationId = await seedNotice(created.id, 'dispatch-fcm');
    const result = await dispatchNotification(created.id, {
      title: 'مرحلهٔ تازه', body: 'بررسی کارشناس', link: '/app/requests/r1', tag: 'stage:r1', kind: 'info',
    }, { notificationId });
    expect(result.sent).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);

    const job = await one<any>('SELECT * FROM notification_jobs WHERE notification_id = ?', [notificationId]);
    expect(job.status).toBe('provider_accepted');
    expect(job.accepted_at).toBeTruthy();
    // Delivery is the device's word, not Google's: nothing here may set
    // `delivered_at` on the notice.
    const notice = await one<any>('SELECT delivered_at FROM notifications WHERE id = ?', [notificationId]);
    expect(notice.delivered_at).toBeNull();
  });

  it('keeps a retryable failure in the queue with a backoff instead of dropping the notice', async () => {
    await configurePush();
    const created = await newCustomer('مشتری تست خطای گذرا');
    sendBehaviour = { status: 503, body: { error: { status: 'UNAVAILABLE' } } };
    const token = `fcm-engine-${Date.now()}-bbbbbbbbbbbbbbbb`;
    await request(server)
      .post('/api/push/devices')
      .set('Cookie', created.session.cookie)
      .send({ token, transport: 'fcm', installId: `and-${Date.now()}-engine2`, platform: 'android' });

    const notificationId = await seedNotice(created.id, 'dispatch-retry');
    const result = await dispatchNotification(created.id, {
      title: 't', body: 'b', link: '', tag: 't', kind: 'info',
    }, { notificationId });
    expect(result.failed).toBeGreaterThanOrEqual(1);

    const job = await one<any>('SELECT * FROM notification_jobs WHERE notification_id = ?', [notificationId]);
    expect(job.status).toBe('failed');
    expect(job.attempts).toBe(1);
    // A future attempt time is what makes the sweeper pick it up again.
    expect(job.next_attempt_at).toBeTruthy();
    expect(new Date(job.next_attempt_at).getTime()).toBeGreaterThan(Date.now());

    // The device survives: a 503 is Google's outage, not this phone's fault.
    const device = await one<any>('SELECT * FROM customer_devices WHERE token = ?', [token]);
    expect(Number(device.active)).toBe(1);
    expect(Number(device.failure_count)).toBeGreaterThanOrEqual(1);
    sendBehaviour = { status: 200, body: { name: 'ok' } };
  });

  it('retires a device whose token Google says is gone, without throwing', async () => {
    await configurePush();
    const created = await newCustomer('مشتری تست توکن مرده');
    sendBehaviour = {
      status: 404,
      body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } },
    };
    const token = `fcm-engine-${Date.now()}-cccccccccccccccc`;
    await request(server)
      .post('/api/push/devices')
      .set('Cookie', created.session.cookie)
      .send({ token, transport: 'fcm', installId: `and-${Date.now()}-engine3`, platform: 'android' });

    const notificationId = await seedNotice(created.id, 'dispatch-dead');
    const result = await dispatchNotification(created.id, {
      title: 't', body: 'b', link: '', tag: 't', kind: 'info',
    }, { notificationId });
    expect(result.failed).toBeGreaterThanOrEqual(1);

    const device = await one<any>('SELECT * FROM customer_devices WHERE token = ?', [token]);
    // Retired, not deleted: the row is the record that this account had a phone,
    // and the next registration brings it back.
    expect(Number(device.active)).toBe(0);
    expect(device.revoked_at).toBeTruthy();
    const job = await one<any>('SELECT * FROM notification_jobs WHERE notification_id = ?', [notificationId]);
    expect(job.status).toBe('dead');
    expect(job.next_attempt_at).toBeNull();
    sendBehaviour = { status: 200, body: { name: 'ok' } };
  });

  it('drains due jobs and never throws when a notice no longer exists', async () => {
    const result = await drain(5);
    expect(result.processed).toBeGreaterThanOrEqual(0);
  });
});

describe('the admin centre', () => {
  it('answers with one consistent picture: devices by transport, queue, providers', async () => {
    const overview = await engineOverview();
    expect(overview.devices).toBeTruthy();
    expect((overview.devices as any).total).toBeGreaterThan(0);
    expect(overview.queue).toBeTruthy();
    expect((overview.providers as any).firebase).toBeTruthy();
    expect(overview.generatedAt).toBeTruthy();
  });

  it('reports provider readiness instead of assuming it', async () => {
    const status = await providerStatus();
    expect(status.feed.ok).toBe(true);
    expect(typeof status.fcm.ok).toBe('boolean');
    expect(typeof status.apns.ok).toBe('boolean');
  });

  it('lists devices for an operator without ever returning a token', async () => {
    const created = await newCustomer('مشتری تست فهرست دستگاه');
    const token = `fcm-engine-${Date.now()}-dddddddddddddddd`;
    await request(server)
      .post('/api/push/devices')
      .set('Cookie', created.session.cookie)
      .send({ token, transport: 'fcm', installId: `and-${Date.now()}-engine4`, platform: 'android', permission: 'denied' });

    const res = await request(server)
      .get(`/api/notification-engine/devices?userId=${encodeURIComponent(created.id)}`)
      .set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    const listed = res.body.data.devices as any[];
    expect(listed.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(listed.every((device) => typeof device.tokenTail === 'string')).toBe(true);
    // The permission the OS reported is part of the picture, not a hidden field.
    expect(listed.some((device) => device.permission === 'denied')).toBe(true);
  });

  it('sends a test notification to one named device and reports the real outcome', async () => {
    await configurePush();
    sendBehaviour = { status: 200, body: { name: 'ok' } };
    const created = await newCustomer('مشتری تست ارسال مستقیم');
    const token = `fcm-engine-${Date.now()}-eeeeeeeeeeeeeeee`;
    await request(server)
      .post('/api/push/devices')
      .set('Cookie', created.session.cookie)
      .send({ token, transport: 'fcm', installId: `and-${Date.now()}-engine5`, platform: 'android' });

    const device = (await listDevices(created.id)).find((item) => item.token === token)!;
    const result = await testDevice(device.id, {
      title: 'آزمون', body: 'آزمون مسیر', link: '/app/notifications', tag: 'test', kind: 'info',
    });
    expect(result.ok).toBe(true);
    expect(result.state).toBe('provider_accepted');
    expect(result.provider).toBe('fcm');
  });

  it('keeps the whole centre away from a customer', async () => {
    const created = await newCustomer('مشتری بدون دسترسی مرکز اعلان');
    for (const path of ['/api/notification-engine/overview', '/api/notification-engine/devices', '/api/notification-engine/jobs']) {
      const res = await request(server).get(path).set('Cookie', created.session.cookie);
      expect(res.status).toBe(403);
    }
  });
});

describe('APNs adapter', () => {
  it('signs an ES256 token that Apple would accept (verifiable with the public key)', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwt = signApnsJwt({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      issuedAt: 1_700_000_000,
    });
    const [header, claims, signature] = jwt.split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({ iss: 'TEAM123456', iat: 1_700_000_000 });
    // The JOSE signature must be raw R‖S, not DER — the difference between a token
    // Apple verifies and one it rejects with 403 for every notification.
    const verified = crypto.verify(
      'sha256',
      Buffer.from(`${header}.${claims}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    );
    expect(verified).toBe(true);
  });

  it('maps Apple reasons to dead / retryable instead of guessing', () => {
    expect(resultFromReason('{"reason":"BadDeviceToken"}')).toMatchObject({ deadDevice: true, retryable: false });
    expect(resultFromReason('{"reason":"Unregistered"}')).toMatchObject({ deadDevice: true });
    expect(resultFromReason('{"reason":"ServiceUnavailable"}')).toMatchObject({ retryable: true, deadDevice: false });
    // An unknown reason must never throw a notice away.
    expect(resultFromReason('{"reason":"SomethingNew"}')).toMatchObject({ retryable: true });
    expect(resultFromReason('', 429)).toMatchObject({ retryable: true, code: 'HTTP_429' });
  });

  it('points at the sandbox host when the environment says so', () => {
    expect(apnsHost(true)).toContain('sandbox');
    expect(apnsHost(false)).toBe('https://api.push.apple.com');
  });
});
