import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { one, q, run } from '../src/db/index.js';
import { getBool, updateSettings } from '../src/modules/settings/service.js';
import { dispatchNotification } from '../src/modules/notifications/engine/index.js';

const transport = vi.hoisted(() => ({
  generateVAPIDKeys: vi.fn(() => ({ publicKey: 'public-test-key', privateKey: 'private-test-key' })),
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock('web-push', () => ({ default: transport }));

const endpoint = 'https://push.example.test/integration-not-a-real-endpoint';
const subscription = { endpoint, keys: { p256dh: 'b'.repeat(80), auth: 'a'.repeat(20) } };
let server: Awaited<ReturnType<typeof app>>;
let adminCookie: string[];
let customerCookie: string[];
let customerId: string;
let oldEnabled: boolean;

beforeAll(async () => {
  server = await app();
  adminCookie = (await adminSession()).cookie;
  customerCookie = (await customerSession()).cookie;
  customerId = (await one<{ id: string }>('SELECT id FROM users WHERE mobile = ?', ['09121112233']))!.id;
  oldEnabled = await getBool('sms.push_enabled');
  await updateSettings({ 'sms.push_enabled': true }, { id: 'test', name: 'web-push' });
});
afterAll(async () => {
  await run('DELETE FROM push_subscriptions WHERE endpoint = ?', [endpoint]);
  await updateSettings({ 'sms.push_enabled': oldEnabled }, { id: 'test', name: 'web-push' });
});

let seq = 0;
/** One dispatch through the central engine, restricted to the browser channel. */
async function web(payload: { title: string; body: string }) {
  seq += 1;
  const notificationId = `wprepair-${seq}-${Date.now()}`;
  return dispatchNotification(customerId, {
    ...payload, tag: notificationId, link: '/', kind: 'info', notificationId,
  }, { notificationId, only: ['webpush'] });
}

describe('web push actual routes, storage, and transport contract', () => {
  it('registers idempotently and scopes both old and new status probes to the account', async () => {
    const key = await request(server).get('/api/push/public-key').set('Cookie', customerCookie).expect(200);
    expect(key.body.data.enabled).toBe(true);
    expect(typeof key.body.data.publicKey).toBe('string');
    await request(server).post('/api/push/subscribe').set('Cookie', customerCookie).send(subscription).expect(200);
    await request(server).post('/api/push/subscribe').set('Cookie', customerCookie).send(subscription).expect(200);
    const own = await request(server).post('/api/push/subscription-status').set('Cookie', customerCookie).send({ endpoint }).expect(200);
    expect(own.body.data).toEqual({ enabled: true, registered: true, publicKey: key.body.data.publicKey });
    const other = await request(server).post('/api/push/subscription-status').set('Cookie', adminCookie).send({ endpoint }).expect(200);
    expect(other.body.data.registered).toBe(false);
    const legacy = await request(server).get('/api/push/subscription-status').set('Cookie', customerCookie).query({ endpoint }).expect(200);
    expect(legacy.body.data).toEqual({ enabled: true, registered: true });
    const count = await one<{ c: number }>('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [customerId, endpoint]);
    expect(Number(count!.c)).toBe(1);
  });

  it('preserves subscriptions on transport failure, removes expired ones, and permits repair', async () => {
    transport.sendNotification.mockRejectedValueOnce({ statusCode: 503 });
    // A 503 is the push service having a bad minute: the subscription stays.
    let summary = await web({ title: 'test', body: 'test' });
    expect(summary.sent).toBe(0); expect(summary.retried).toBe(1);
    let status = await request(server).post('/api/push/subscription-status').set('Cookie', customerCookie).send({ endpoint });
    expect(status.body.data.registered).toBe(true);

    // 410 is the browser saying "this endpoint is gone for good".
    transport.sendNotification.mockRejectedValueOnce({ statusCode: 410 });
    summary = await web({ title: 'test', body: 'test' });
    expect(summary.sent).toBe(0);
    status = await request(server).post('/api/push/subscription-status').set('Cookie', customerCookie).send({ endpoint });
    expect(status.body.data.registered).toBe(false);

    // The customer opens the site again, subscribes again, and delivery resumes.
    await request(server).post('/api/push/subscribe').set('Cookie', customerCookie).send(subscription).expect(200);
    summary = await web({ title: 'test', body: 'test' });
    expect(summary.sent).toBe(1);
    expect(transport.sendNotification).toHaveBeenLastCalledWith(subscription, expect.any(String), { TTL: 3600 });

    // What the operator diagnoses with: a per-device log row with a code and a
    // token tail, never the endpoint or the subscription secret.
    const logs = await q<{ error_code: string; device_token_tail: string }>(
      "SELECT error_code, device_token_tail FROM push_delivery_log WHERE channel = 'web' ORDER BY created_at DESC LIMIT 20",
    );
    expect(logs.some((log) => log.error_code === 'HTTP_503')).toBe(true);
    expect(logs.some((log) => log.error_code === 'GONE')).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(endpoint);
    expect(JSON.stringify(logs)).not.toContain(subscription.keys.auth);
  });

  it('reports a switched-off browser channel as off, not as a failed device', async () => {
    await updateSettings({ 'sms.push_enabled': false }, { id: 'test', name: 'web-push' });
    let summary = await web({ title: 'test', body: 'test' });
    expect(summary).toMatchObject({ sent: 0, failed: 0, notAttempted: true });
    expect(summary.skipped).toBeTruthy();

    await updateSettings({ 'sms.push_enabled': true }, { id: 'test', name: 'web-push' });
    transport.sendNotification.mockRejectedValueOnce({ statusCode: 503 });
    summary = await web({ title: 'test', body: 'test' });
    expect(summary).toMatchObject({ sent: 0, failed: 1 });

    summary = await web({ title: 'test', body: 'test' });
    expect(summary).toMatchObject({ sent: 1, failed: 0 });

    // Two browser profiles, one of which the push service rejects outright.
    const otherEndpoint = 'https://push.example.test/other-device';
    try {
      await request(server).post('/api/push/subscribe').set('Cookie', customerCookie).send({ ...subscription, endpoint: otherEndpoint }).expect(200);
      transport.sendNotification.mockRejectedValueOnce(new Error('arbitrary provider secret'));
      summary = await web({ title: 'test', body: 'test' });
      expect(summary).toMatchObject({ sent: 1, failed: 1 });
    } finally { await run('DELETE FROM push_subscriptions WHERE endpoint = ?', [otherEndpoint]); }
  });
});

