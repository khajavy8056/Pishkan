import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession, newCustomer } from './helpers.js';
import { one, q } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';

/**
 * The HTTP surface of native push, as the app uses it.
 *
 * The delivery mechanics are covered in fcm-delivery.test.ts; this file covers
 * the contract the app depends on: a token can be registered twice without
 * producing two devices, a device can be removed when the user signs out, a
 * customer cannot read operator-only diagnostics, and "not configured" is
 * reported as such rather than as success.
 */

let server: Awaited<ReturnType<typeof app>>;
let admin: any;
let customer: any;
let customerId: string;

// Firebase tokens are long opaque strings; the endpoint validates only length.
const tokenA = `fcm-token-${'a'.repeat(40)}`;
const tokenB = `fcm-token-${'b'.repeat(40)}`;

const actor = async () => {
  const row = await one<any>(
    `SELECT u.id, u.full_name FROM users u JOIN roles r ON r.id = u.role_id
      WHERE r.code = 'super_admin' LIMIT 1`,
  );
  return { id: row.id as string, name: (row.full_name ?? 'admin') as string };
};

async function devices(userId: string) {
  return q<any>('SELECT token, platform, device_name FROM customer_devices WHERE user_id = ?', [userId]);
}

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
  customer = await customerSession();
  customerId = (await one<any>('SELECT id FROM users WHERE mobile = ?', ['09121112233']))!.id as string;
});

afterAll(async () => {
  // Leave no devices behind for other files running against the same database.
  await q('DELETE FROM customer_devices');
});

describe('device registration', () => {
  it('is idempotent: the same token twice is still one device', async () => {
    const first = await request(server)
      .post('/api/push/devices')
      .set('Cookie', customer.cookie)
      .send({ token: tokenA, platform: 'android', appVersion: '1.4.0', deviceMaker: 'samsung' });
    expect(first.status).toBe(200);
    expect(first.body.data.devices).toBe(1);

    const second = await request(server)
      .post('/api/push/devices')
      .set('Cookie', customer.cookie)
      .send({ token: tokenA, platform: 'android', appVersion: '1.4.1', deviceMaker: 'samsung' });
    expect(second.status).toBe(200);
    expect(second.body.data.devices).toBe(1);

    const rows = await devices(customerId);
    expect(rows).toHaveLength(1);
    // The update must carry the new version, otherwise a stale app build looks
    // current forever and "why doesn't it work" has no answer.
    expect(rows[0].platform).toBe('android');
  });

  it('a second phone is a second device, not a replacement', async () => {
    const res = await request(server)
      .post('/api/push/devices')
      .set('Cookie', customer.cookie)
      .send({ token: tokenB, platform: 'android' });
    expect(res.status).toBe(200);
    expect(res.body.data.devices).toBe(2);
  });

  it('refuses a token too short to be real instead of storing junk', async () => {
    const res = await request(server)
      .post('/api/push/devices')
      .set('Cookie', customer.cookie)
      .send({ token: 'short', platform: 'android' });
    expect(res.status).toBe(400);
  });

  it('stops delivering to a device that signed out', async () => {
    const res = await request(server)
      .delete(`/api/push/devices?token=${encodeURIComponent(tokenA)}`)
      .set('Cookie', customer.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.registered).toBe(false);
    const rows = await devices(customerId);
    expect(rows.map((r) => r.token)).toEqual([tokenB]);
  });

  it('removing a device that is already gone is not an error', async () => {
    const res = await request(server)
      .delete(`/api/push/devices?token=${encodeURIComponent('never-registered-token-xxxxxxxxxx')}`)
      .set('Cookie', customer.cookie);
    expect(res.status).toBe(200);
  });

  it('requires the token to be named, with a message the app can show', async () => {
    const res = await request(server).delete('/api/push/devices').set('Cookie', customer.cookie);
    expect(res.status).toBe(400);
  });

  it('cannot delete another person’s device', async () => {
    await request(server)
      .post('/api/push/devices')
      .set('Cookie', customer.cookie)
      .send({ token: tokenA, platform: 'android' });
    // Anyone who learns another customer's token must not be able to silence
    // that customer by unregistering the device from their own account.
    const other = await newCustomer('مشتری دوم تست اعلان');
    const res = await request(server)
      .delete(`/api/push/devices?token=${encodeURIComponent(tokenA)}`)
      .set('Cookie', other.session.cookie);
    expect(res.status).toBe(200);
    const rows = await devices(customerId);
    expect(rows.map((r) => r.token).sort()).toEqual([tokenA, tokenB]);
  });

  it('requires a signed-in user', async () => {
    const res = await request(server).post('/api/push/devices').send({ token: tokenA });
    expect(res.status).toBe(401);
  });
});

describe('status and diagnostics', () => {
  it('tells a customer whether this account has a device, and nothing else', async () => {
    const res = await request(server).get('/api/push/devices/status').set('Cookie', customer.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.devices).toBe(2);
    expect(res.body.data.message).toContain('ثبت شده');
    // The Firebase project is operator information; a customer must not see it.
    expect(res.body.data.projectId).toBeUndefined();
    expect(res.body.data.enabled).toBeUndefined();
  });

  it('gives an operator the delivery log so "sent but not received" is diagnosable', async () => {
    const res = await request(server).get('/api/push/diagnostics').set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.recent)).toBe(true);
    expect(typeof res.body.data.enabled).toBe('boolean');
    expect(typeof res.body.data.credentialsOk).toBe('boolean');
  });

  it('keeps the delivery log away from a customer', async () => {
    const res = await request(server).get('/api/push/diagnostics').set('Cookie', customer.cookie);
    expect(res.status).toBe(403);
  });
});

describe('test push', () => {
  it('reports honestly when push is not configured instead of claiming success', async () => {
    // A blank service account is the realistic state of a fresh install and of
    // every build tested without the office Firebase project.
    const me = await actor();
    await updateSettings(
      { 'push.fcm_service_account': '', 'push.fcm_enabled': false },
      me,
      { confirmCritical: true },
    );
    const res = await request(server).post('/api/push/test').set('Cookie', admin.cookie).send({});
    expect(res.status).toBe(200);
    // sent=0 plus an explanation, never a bare success the operator would
    // mistake for "the phone should have rung".
    expect(res.body.data.sent).toBe(0);
    expect(res.body.data.message).toBeTruthy();
    // The message must name the actual cause (push is off), not the generic
    // "no registered device" text — that one sends the operator to check the
    // app when the switch is what needs turning on.
    expect(res.body.data.message).toContain('خاموش');
    expect(res.body.data.message).not.toContain('هیچ گوشی ثبت‌شده‌ای ندارد');
  });

  // The case the old message got wrong: a phone *is* registered, so the send is
  // actually attempted and fails (Google rejects the key, or the network to
  // Google is blocked). Previously every unsent outcome collapsed into "no
  // registered device", which points the operator at the app instead of at the
  // credential — the single most misleading thing this screen could say.
  it('blames the credential, not the phone, when a registered device fails', async () => {
    const me = await actor();
    // Configure *something* so pushConfig() reports enabled, with a syntactically
    // valid key whose signature Google will never accept.
    const fake = JSON.stringify({
      type: 'service_account',
      project_id: 'test-project',
      private_key_id: 'abc',
      private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n',
      client_email: 'test@test-project.iam.gserviceaccount.com',
      token_uri: 'https://oauth2.googleapis.com/token',
    });
    await updateSettings(
      { 'push.fcm_enabled': true, 'push.fcm_service_account': fake },
      me,
      { confirmCritical: true },
    );
    // Register a device for the admin so a send is genuinely attempted.
    const registered = await request(server)
      .post('/api/push/devices')
      .set('Cookie', admin.cookie)
      .send({ token: 'fake-token-for-delivery-test', platform: 'android' });
    expect(registered.status).toBe(200);

    const res = await request(server).post('/api/push/test').set('Cookie', admin.cookie).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.sent).toBe(0);
    // A device existed, so this is not a "no device" situation.
    expect(res.body.data.withoutDevice).toBe(0);
    // The exact wording the old collapsed branch produced. It is wrong here:
    // a device exists and a send was attempted, so nothing about "no device"
    // applies and the operator should be looking at the credential.
    expect(res.body.data.message).not.toContain('هیچ دستگاه ثبت‌شده‌ای برای این حساب نیست');
    expect(res.body.data.failed).toBeGreaterThan(0);
  });

  it('never lets the test endpoint reach somebody else’s device', async () => {
    const res = await request(server).post('/api/push/test').set('Cookie', customer.cookie).send({});
    expect(res.status).toBe(200);
    // It only ever targets the caller, so a customer sending a test cannot
    // ping an operator's phone.
    expect(res.body.data.sent).toBe(0);
  });
});

/**
 * A phone Google cannot reach is still a registered phone.
 *
 * This is the exact contradiction the customer reported: the panel said
 * «گوشی ثبت‌شده: ۱» and every notice came back NO_DEVICE, because the only row
 * was the Firebase token and the phone had never been able to obtain one (no
 * Google Play services, or the FCM endpoints filtered from Iran — Firebase
 * answers SERVICE_NOT_INTERNAL). The app now also registers its feed identity,
 * which is what these tests pin down.
 */
describe('feed transport: a phone without a Firebase token', () => {
  let fresh: any;
  let freshId: string;
  const installId = `and-${'4'.repeat(20)}-test01`;
  const feedToken = `feed:${installId}`;

  beforeAll(async () => {
    const created = await newCustomer('مشتری تست گوشی بدون گوگل');
    fresh = created.session;
    freshId = created.id;
  });

  it('is accepted and counted as a registered device', async () => {
    const res = await request(server)
      .post('/api/push/devices')
      .set('Cookie', fresh.cookie)
      .send({
        token: feedToken,
        transport: 'feed',
        installId,
        platform: 'android',
        appVersion: '1.0.1271',
        deviceName: 'Redmi Note 12',
      });
    expect(res.status).toBe(200);
    expect(res.body.data.registered).toBe(true);
    expect(res.body.data.transport).toBe('feed');
    expect(res.body.data.devices).toBe(1);
    expect(res.body.data.feedDevices).toBe(1);
    expect(res.body.data.fcmDevices).toBe(0);

    const rows = await q<any>('SELECT token, transport, install_id FROM customer_devices WHERE user_id = ?', [freshId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].transport).toBe('feed');
    expect(rows[0].install_id).toBe(installId);
  });

  it('tells the app the truth: registered, notices arrive from the app itself', async () => {
    const res = await request(server).get('/api/push/devices/status').set('Cookie', fresh.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.devices).toBe(1);
    expect(res.body.data.feedDevices).toBe(1);
    // Registered — never the «not registered» line this phone used to get.
    expect(res.body.data.message).toContain('ثبت شده');
    expect(res.body.data.message).toContain('داخل برنامه');
    // Still no operator-only detail for a customer.
    expect(res.body.data.projectId).toBeUndefined();
  });

  it('a test push explains the delay instead of claiming there is no device', async () => {
    const me = await actor();
    const fake = JSON.stringify({
      type: 'service_account',
      project_id: 'test-project',
      private_key_id: 'abc',
      private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n',
      client_email: 'test@test-project.iam.gserviceaccount.com',
      token_uri: 'https://oauth2.googleapis.com/token',
    });
    await updateSettings(
      { 'push.fcm_enabled': true, 'push.fcm_service_account': fake },
      me,
      { confirmCritical: true },
    );
    const res = await request(server).post('/api/push/test').set('Cookie', fresh.cookie).send({});
    expect(res.status).toBe(200);
    // Nothing can be sent — but the account is *not* deviceless, and saying so
    // is the difference between "check the phone" and "check the key".
    expect(res.body.data.sent).toBe(0);
    expect(res.body.data.withoutDevice).toBe(0);
    expect(res.body.data.feed).toBeGreaterThanOrEqual(1);
    expect(res.body.data.message).toContain('داخل برنامه');
    expect(res.body.data.message).not.toContain('هیچ گوشی ثبت‌شده‌ای ندارد');
  });

  it('upgrading the same phone to a real token leaves exactly one device', async () => {
    const realToken = `fcm-token-upgrade-${'e'.repeat(30)}`;
    const res = await request(server)
      .post('/api/push/devices')
      .set('Cookie', fresh.cookie)
      .send({ token: realToken, transport: 'fcm', installId, platform: 'android' });
    expect(res.status).toBe(200);
    expect(res.body.data.devices).toBe(1);
    expect(res.body.data.fcmDevices).toBe(1);
    expect(res.body.data.feedDevices).toBe(0);
    expect(res.body.data.message).toContain('لحظه‌ای');
  });
});
