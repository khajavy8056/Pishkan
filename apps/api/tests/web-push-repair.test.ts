import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { one, q, run } from '../src/db/index.js';
import { getBool, updateSettings } from '../src/modules/settings/service.js';
import { sendPushToUsers, sendPushToUsersDetailed } from '../src/modules/notifications/push.js';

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
    expect(await sendPushToUsers([customerId], { title: 'test', body: 'test' })).toEqual({ sent: 0 });
    let status = await request(server).post('/api/push/subscription-status').set('Cookie', customerCookie).send({ endpoint });
    expect(status.body.data.registered).toBe(true);
    transport.sendNotification.mockRejectedValueOnce({ statusCode: 410 });
    expect(await sendPushToUsers([customerId], { title: 'test', body: 'test' })).toEqual({ sent: 0 });
    status = await request(server).post('/api/push/subscription-status').set('Cookie', customerCookie).send({ endpoint });
    expect(status.body.data.registered).toBe(false);
    await request(server).post('/api/push/subscribe').set('Cookie', customerCookie).send(subscription).expect(200);
    expect(await sendPushToUsers([customerId], { title: 'test', body: 'test' })).toEqual({ sent: 1 });
    expect(transport.sendNotification).toHaveBeenLastCalledWith(subscription, expect.any(String), { TTL: 3600 });
    const logs = await q<{ details: string; message: string }>("SELECT details, message FROM system_logs WHERE action = 'web_push.delivery_failed'");
    expect(logs.some((log) => JSON.parse(log.details).upstream === 1)).toBe(true);
    expect(logs.some((log) => JSON.parse(log.details).expired === 1)).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(endpoint);
    expect(JSON.stringify(logs)).not.toContain(subscription.keys.auth);
  });

  it('reports disabled and unconfirmed web sends separately from acceptance', async () => {
    await updateSettings({ 'sms.push_enabled': false }, { id: 'test', name: 'web-push' });
    expect(await sendPushToUsersDetailed([customerId], { title: 'test', body: 'test' })).toEqual({ sent: 0, unconfirmed: 0, skipped: 'disabled', unknown: false });
    await updateSettings({ 'sms.push_enabled': true }, { id: 'test', name: 'web-push' });
    transport.sendNotification.mockRejectedValueOnce({ statusCode: 503 });
    expect(await sendPushToUsersDetailed([customerId], { title: 'test', body: 'test' })).toEqual({ sent: 0, unconfirmed: 1, skipped: '', unknown: false });
    expect(await sendPushToUsersDetailed([customerId], { title: 'test', body: 'test' })).toEqual({ sent: 1, unconfirmed: 0, skipped: '', unknown: false });
    const otherEndpoint = 'https://push.example.test/other-device';
    try {
      await request(server).post('/api/push/subscribe').set('Cookie', customerCookie).send({ ...subscription, endpoint: otherEndpoint }).expect(200);
      transport.sendNotification.mockRejectedValueOnce(new Error('arbitrary provider secret'));
      expect(await sendPushToUsersDetailed([customerId], { title: 'test', body: 'test' })).toEqual({ sent: 1, unconfirmed: 1, skipped: '', unknown: false });
    } finally { await run('DELETE FROM push_subscriptions WHERE endpoint = ?', [otherEndpoint]); }
  });
});
