// The burst guard is tested on its own; here it would throttle the fixture.
process.env.PISHKAN_PUSH_RATE_LIMIT = 'off';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { ADMIN, adminSession, app, createStaff } from './helpers.js';
import { createSqliteDb, one, run, sqliteSnapshot } from '../src/db/index.js';
import { prepareSqliteRestoreCandidate } from '../src/modules/system/sqlite-restore-preflight.js';
import { broadcastQueueDetails, controlBroadcastQueue, createBroadcastQueue, pauseBroadcastQueuesOnStartup, previewBroadcastQueue, processBroadcastQueueTick } from '../src/modules/notifications/broadcast-queue.js';
import { sendBroadcastPush } from '../src/modules/notifications/broadcast.js';

const calls = vi.hoisted(() => ({ web: [] as string[], app: [] as string[], failWeb: false, webDisabled: false,
  waitWeb: null as null | (() => Promise<void>) }));
/**
 * The queue is only about *who* and *when*: sending is the engine's job now, so
 * these tests intercept the transport adapters rather than the old helpers. A
 * broadcast that grows its own send path again would leave both arrays empty and
 * fail here.
 */
vi.mock('../src/modules/notifications/engine/providers/webpush.js', () => ({
  webPushProvider: {
    name: 'webpush',
    channel: 'web',
    ready: async () => (calls.webDisabled ? { ok: false, problem: 'disabled' } : { ok: true }),
    send: async (device: any) => {
      calls.web.push(device.userId);
      if (calls.waitWeb) await calls.waitWeb();
      if (calls.failWeb) throw new Error('provider error must not be stored');
      return { accepted: true, retryable: false, deadDevice: false };
    },
  },
}));
vi.mock('../src/modules/notifications/engine/providers/fcm.js', () => ({
  fcmProvider: {
    name: 'fcm',
    channel: 'fcm',
    ready: async () => ({ ok: true }),
    send: async (device: any) => {
      calls.app.push(device.userId);
      return { accepted: true, retryable: false, deadDevice: false };
    },
  },
}));
const base = { title: 'عنوان خصوصی صف', body: 'متن خصوصی صف', audience: 'customers' as const,
  web: true, app: false, webLink: '/services', appLink: '/app/services' };
const actor = 'queue-test-admin';
/**
 * A customer with one browser profile and one Android installation.
 *
 * The engine routes to devices, so a person with none is genuinely unreachable —
 * seeding devices is what makes "accepted 103 of 105" mean something. The two
 * who are suspended/deleted below are unreachable because they are no longer in
 * the audience, which is the case the test is about.
 */
async function customer(id: string) {
  const now = new Date().toISOString();
  await run("INSERT INTO users (id, kind, status, created_at, updated_at) VALUES (?, 'customer', 'active', ?, ?)", [id, now, now]);
  await run('DELETE FROM push_subscriptions WHERE user_id = ?', [id]);
  await run('DELETE FROM customer_devices WHERE user_id = ?', [id]);
  await run(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, endpoint) DO NOTHING`,
    [`ps_${id}`, id, `https://push.example.test/endpoint/${id}`, 'p256dh-test', 'auth-test', now],
  );
  await run(
    `INSERT INTO customer_devices (id, user_id, token, platform, last_seen_at, created_at) VALUES (?, ?, ?, 'android', ?, ?)
     ON CONFLICT(token) DO NOTHING`,
    [`cd_${id}`, id, `fcm-queue-${id}-eeeeeeeeeeeeeeee`, now, now],
  );
}
async function create(input: Omit<typeof base, 'app'> & { app: boolean; requestKey: string }) {
  const preview = await previewBroadcastQueue(input);
  return createBroadcastQueue(actor, input, preview.total);
}

beforeEach(async () => {
  await app();
  await run('DELETE FROM broadcast_push_jobs');
  await run("DELETE FROM broadcast_push_attempts WHERE actor_id = ?", [actor]);
  await run("DELETE FROM push_subscriptions WHERE user_id LIKE 'queue_test_%'");
  await run("DELETE FROM customer_devices WHERE user_id LIKE 'queue_test_%'");
  await run("DELETE FROM notification_jobs WHERE notification_id LIKE 'broadcast:%'");
  await run("DELETE FROM users WHERE id LIKE 'queue_test_%'");
  calls.web.length = 0; calls.app.length = 0; calls.failWeb = false; calls.webDisabled = false; calls.waitWeb = null;
});

describe('durable broadcast push queue', () => {
  it('requires admin authorization, explicit count and password, and never stores cleartext', async () => {
    const server = await app(), admin = await adminSession();
    const staff = await createStaff('service_expert', { username: 'queue_staff', password: 'Staff#12345', fullName: 'کارمند' });
    await customer('queue_test_0');
    const input = { ...base, requestKey: crypto.randomUUID(), app: true };
    await request(server).post('/api/settings/broadcasts/queue/preview').send(input).expect(401);
    await request(server).post('/api/settings/broadcasts/queue/preview').set('Cookie', staff.cookie).send({ audience: input.audience, web: true, app: true }).expect(403);
    const preview = await request(server).post('/api/settings/broadcasts/queue/preview').set('Cookie', admin.cookie).send({ audience: input.audience, web: true, app: true }).expect(200);
    expect(preview.body.data).toMatchObject({ web: 1, app: 1, total: 2 });
    const body = { ...input, password: ADMIN.password, confirm: true, confirmedTasks: 2 };
    await request(server).post('/api/settings/broadcasts/queue').set('Cookie', admin.cookie).send({ ...body, password: 'wrong' }).expect(400);
    await request(server).post('/api/settings/broadcasts/queue').set('Cookie', admin.cookie).send({ ...body, confirmedTasks: 1 }).expect(409);
    expect(await one('SELECT request_key FROM broadcast_push_jobs WHERE request_key = ?', [input.requestKey])).toBeNull();
    expect(await one('SELECT request_key FROM broadcast_push_attempts WHERE request_key = ?', [input.requestKey])).toBeNull();
    const created = await request(server).post('/api/settings/broadcasts/queue').set('Cookie', admin.cookie).send(body).expect(200);
    expect(created.body.data).toMatchObject({ status: 'running', total: 2, repeated: false });
    const row = await one<{ payload_cipher: string }>('SELECT payload_cipher FROM broadcast_push_jobs WHERE request_key = ?', [input.requestKey]);
    expect(row!.payload_cipher).toMatch(/^v1:/);
    expect(row!.payload_cipher).not.toContain(input.body);
    const again = await request(server).post('/api/settings/broadcasts/queue').set('Cookie', admin.cookie).send(body).expect(200);
    expect(again.body.data.repeated).toBe(true);
    expect(JSON.stringify(again.body.data)).not.toContain(input.body);
    await expect(sendBroadcastPush(actor, input)).rejects.toThrow();
    await request(server).get(`/api/settings/broadcasts/queue/${input.requestKey}`).set('Cookie', staff.cookie).expect(403);
    await request(server).post(`/api/settings/broadcasts/queue/${input.requestKey}/control`).set('Cookie', admin.cookie)
      .send({ action: 'cancel', password: 'wrong', confirm: true }).expect(400);
  }, 30_000);

  it('snapshots and processes more than 100 users once per selected channel', async () => {
    for (let i = 0; i < 105; i++) await customer(`queue_test_${String(i).padStart(3, '0')}`);
    const input = { ...base, requestKey: crypto.randomUUID(), app: true };
    const created = await create(input);
    expect(created.total).toBe(210);
    await run("UPDATE users SET status = 'suspended' WHERE id = 'queue_test_010'");
    await run("DELETE FROM users WHERE id = 'queue_test_011'");
    for (let i = 0; i < 212; i++) await processBroadcastQueueTick();
    const job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('completed');
    expect(job.channels.web).toMatchObject({ total: 105, done: 103, skipped: 1, deleted: 1, accepted: 103 });
    expect(job.channels.app).toMatchObject({ total: 105, done: 103, skipped: 1, deleted: 1, accepted: 103 });
    expect(new Set(calls.web).size).toBe(103); expect(new Set(calls.app).size).toBe(103);
    expect(calls.web).not.toContain('queue_test_010'); expect(calls.app).not.toContain('queue_test_010');
    const row = await one<{ payload_cipher: string }>('SELECT payload_cipher FROM broadcast_push_jobs WHERE request_key = ?', [input.requestKey]);
    expect(row!.payload_cipher).toBe('');
  }, 60_000);

  it('pauses only the failing channel, processes the other, and never resends an unknown task', async () => {
    await customer('queue_test_a'); await customer('queue_test_b');
    const input = { ...base, requestKey: crypto.randomUUID(), app: true };
    await create(input); calls.failWeb = true;
    for (let i = 0; i < 8; i++) await processBroadcastQueueTick();
    let job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('paused');
    expect(job.channels.web).toMatchObject({ paused: true, unknown: 1, pending: 1 });
    expect(job.channels.app).toMatchObject({ done: 2, accepted: 2, paused: false });
    expect(calls.web).toEqual(['queue_test_a']);
    calls.failWeb = false;
    await controlBroadcastQueue(actor, input.requestKey, 'resume', 'web');
    for (let i = 0; i < 4; i++) await processBroadcastQueueTick();
    job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('completed');
    expect(job.channels.web).toMatchObject({ unknown: 1, done: 1, pending: 0 });
    expect(calls.web).toEqual(['queue_test_a', 'queue_test_b']);
  });

  it('pauses a disabled channel without consuming its unsent task', async () => {
    await customer('queue_test_a');
    const input = { ...base, requestKey: crypto.randomUUID() };
    await create(input); calls.webDisabled = true;
    await processBroadcastQueueTick();
    let job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('paused'); expect(job.channels.web).toMatchObject({ pending: 1, paused: true, done: 0 });
    calls.webDisabled = false;
    await controlBroadcastQueue(actor, input.requestKey, 'resume', 'web');
    await processBroadcastQueueTick();
    job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('completed'); expect(job.channels.web).toMatchObject({ done: 1, accepted: 1 });
  });

  it('fences an expired lease and records an in-flight send as unknown without retrying it', async () => {
    await customer('queue_test_a');
    const input = { ...base, requestKey: crypto.randomUUID() };
    await create(input);
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    calls.waitWeb = async () => { entered(); await wait; };
    const first = processBroadcastQueueTick();
    await started;
    await run("UPDATE broadcast_push_jobs SET lock_until = ? WHERE request_key = ?", ['2000-01-01T00:00:00.000Z', input.requestKey]);
    await processBroadcastQueueTick();
    release(); await first;
    const job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.channels.web).toMatchObject({ unknown: 1, done: 0, accepted: 0 });
    expect(calls.web).toEqual(['queue_test_a']);
    await processBroadcastQueueTick(); expect(calls.web).toEqual(['queue_test_a']);
  });

  it('gives another waiting job a turn rather than draining the oldest first', async () => {
    await customer('queue_test_a'); await customer('queue_test_b');
    const first = { ...base, requestKey: crypto.randomUUID() };
    const second = { ...base, requestKey: crypto.randomUUID() };
    await create(first); await create(second);
    await run("UPDATE broadcast_push_jobs SET updated_at = '2000-01-01T00:00:00.000Z' WHERE request_key = ?", [first.requestKey]);
    await run("UPDATE broadcast_push_jobs SET updated_at = '2001-01-01T00:00:00.000Z' WHERE request_key = ?", [second.requestKey]);
    await processBroadcastQueueTick(); await processBroadcastQueueTick();
    expect((await broadcastQueueDetails(actor, first.requestKey)).channels.web.done).toBe(1);
    expect((await broadcastQueueDetails(actor, second.requestKey)).channels.web.done).toBe(1);
  });

  it('fails closed on corrupt encrypted payload and lets another job make progress', async () => {
    await customer('queue_test_a');
    const bad = { ...base, requestKey: crypto.randomUUID() };
    const good = { ...base, requestKey: crypto.randomUUID() };
    await create(bad); await create(good);
    await run("UPDATE broadcast_push_jobs SET payload_cipher = 'v1:bad:bad:bad', updated_at = '2000-01-01T00:00:00.000Z' WHERE request_key = ?", [bad.requestKey]);
    await processBroadcastQueueTick();
    expect((await broadcastQueueDetails(actor, bad.requestKey)).status).toBe('paused');
    await processBroadcastQueueTick();
    expect((await broadcastQueueDetails(actor, good.requestKey)).status).toBe('completed');
    expect(calls.web).toEqual(['queue_test_a']);
  });

  it('serializes concurrent workers so a task is not sent twice', async () => {
    await customer('queue_test_a');
    const input = { ...base, requestKey: crypto.randomUUID() };
    await create(input);
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    calls.waitWeb = async () => { entered(); await wait; };
    const first = processBroadcastQueueTick(); await started;
    await Promise.all([processBroadcastQueueTick(), processBroadcastQueueTick()]);
    expect(calls.web).toEqual(['queue_test_a']);
    release(); await first;
    expect((await broadcastQueueDetails(actor, input.requestKey)).status).toBe('completed');
    expect(calls.web).toEqual(['queue_test_a']);
  });

  it('pauses and fences existing queues at startup instead of replaying a restored snapshot', async () => {
    await customer('queue_test_a'); await customer('queue_test_b');
    const input = { ...base, requestKey: crypto.randomUUID() };
    await create(input);
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    calls.waitWeb = async () => { entered(); await wait; };
    const first = processBroadcastQueueTick(); await started;
    // Also fence a paused job restored with an outstanding old lease.
    await run("UPDATE broadcast_push_jobs SET status = 'paused' WHERE request_key = ?", [input.requestKey]);
    await pauseBroadcastQueuesOnStartup();
    release(); await first;
    let job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('paused');
    expect(job.channels.web).toMatchObject({ unknown: 1, pending: 1, paused: true, accepted: 0 });
    await processBroadcastQueueTick(); expect(calls.web).toEqual(['queue_test_a']);
    calls.waitWeb = null;
    await controlBroadcastQueue(actor, input.requestKey, 'resume', 'web');
    await processBroadcastQueueTick();
    job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('completed'); expect(job.channels.web.unknown).toBe(1);
    expect(calls.web).toEqual(['queue_test_a', 'queue_test_b']);
  });

  it.skipIf(process.env.PISHKAN_TEST_DB === 'postgres')('pauses and fences a SQLite restore candidate before it replaces the live DB', async () => {
    await customer('queue_test_a');
    const input = { ...base, requestKey: crypto.randomUUID() };
    await create(input);
    await run("UPDATE broadcast_push_tasks SET status = 'sending' WHERE request_key = ?", [input.requestKey]);
    await run("UPDATE broadcast_push_jobs SET lock_token = 'old', lock_until = '9999-01-01' WHERE request_key = ?", [input.requestKey]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-restore-'));
    try {
      const file = path.join(dir, 'candidate.db');
      await sqliteSnapshot(file);
      await prepareSqliteRestoreCandidate(file);
      const db = await createSqliteDb(file);
      try {
        expect(await db.one('SELECT status, web_paused, app_paused, lock_token FROM broadcast_push_jobs WHERE request_key = ?', [input.requestKey])).toMatchObject({ status: 'paused', web_paused: 1, app_paused: 1, lock_token: null });
        expect(await db.one('SELECT status FROM broadcast_push_tasks WHERE request_key = ?', [input.requestKey])).toMatchObject({ status: 'unknown' });
      } finally { await db.close(); }
      expect((await broadcastQueueDetails(actor, input.requestKey)).status).toBe('running');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('cancels pending work, wipes the payload, and makes in-flight work visibly unresolved', async () => {
    await customer('queue_test_a'); await customer('queue_test_b');
    const input = { ...base, requestKey: crypto.randomUUID() };
    await create(input);
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    calls.waitWeb = async () => { entered(); await wait; };
    const first = processBroadcastQueueTick(); await started;
    await controlBroadcastQueue(actor, input.requestKey, 'cancel');
    release(); await first;
    const job = await broadcastQueueDetails(actor, input.requestKey);
    expect(job.status).toBe('cancelled');
    expect(job.channels.web).toMatchObject({ sending: 0, unknown: 1, pending: 1 });
    expect((await one<{ payload_cipher: string }>('SELECT payload_cipher FROM broadcast_push_jobs WHERE request_key = ?', [input.requestKey]))!.payload_cipher).toBe('');
    await processBroadcastQueueTick(); expect(calls.web).toEqual(['queue_test_a']);
  });
});
