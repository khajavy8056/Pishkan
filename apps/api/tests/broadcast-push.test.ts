import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { ADMIN, adminSession, app, createStaff, newCustomer } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { broadcastPushStatus, sendBroadcastPush } from '../src/modules/notifications/broadcast.js';

const calls = vi.hoisted(() => ({ web: [] as any[], app: [] as any[], failWeb: false, failApp: false }));
vi.mock('../src/modules/notifications/push.js', async (original) => ({
  ...await original<typeof import('../src/modules/notifications/push.js')>(),
  sendPushToUsersDetailed: vi.fn(async (users: string[], payload: any) => {
    calls.web.push({ users, payload });
    if (calls.failWeb) throw new Error('provider may have accepted a request');
    return { sent: users.length, unconfirmed: 0, skipped: '', unknown: false };
  }),
}));
vi.mock('../src/modules/notifications/fcm.js', async (original) => ({
  ...await original<typeof import('../src/modules/notifications/fcm.js')>(),
  pushToUsers: vi.fn(async (users: string[], payload: any) => {
    calls.app.push({ users, payload });
    if (calls.failApp) throw new Error('ambiguous upstream failure');
    return { sent: users.length, failed: 0, withoutDevice: 0, skipped: '' };
  }),
}));

const base = { title: 'اطلاعیه آزمون', body: 'متن آزمون', audience: 'customers' as const, web: true, app: false, webLink: '/services', appLink: '/app/services' };
beforeEach(() => { calls.web.length = 0; calls.app.length = 0; calls.failWeb = false; calls.failApp = false; });

describe('direct broadcast push', () => {
  it('restricts the endpoint, validates destinations, and sends only the selected channel', async () => {
    const server = await app(), admin = await adminSession();
    const staff = await createStaff('service_expert', { username: 'push_broadcast_staff', password: 'Staff#12345', fullName: 'کارمند' });
    const a = await newCustomer('مشتری اعلان'), b = await newCustomer('مشتری غیرفعال');
    await run("UPDATE users SET status = 'suspended' WHERE id = ?", [b.id]);
    const key = 'ac481953-0f59-4e5a-b399-5c0f8c78e2b5';
    const payload = { ...base, requestKey: key, confirm: true, password: ADMIN.password };
    await request(server).post('/api/settings/broadcasts/push').send(payload).expect(401);
    await request(server).post('/api/settings/broadcasts/push').set('Cookie', staff.cookie).send(payload).expect(403);
    await request(server).post('/api/settings/broadcasts/push').set('Cookie', admin.cookie).send({ ...payload, password: 'wrong' }).expect(400);
    await request(server).post('/api/settings/broadcasts/push').set('Cookie', admin.cookie).send({ ...payload, webLink: '//evil.example' }).expect(400);
    await request(server).post('/api/settings/broadcasts/push').set('Cookie', admin.cookie).send({ ...payload, appLink: '/app/unknown' }).expect(400);
    const before = Number((await one<{ c: number }>('SELECT COUNT(*) c FROM notifications'))?.c);
    const result = await request(server).post('/api/settings/broadcasts/push').set('Cookie', admin.cookie).send(payload).expect(200);
    expect(result.body.data.web).toEqual({ selected: true, accepted: 1, unconfirmed: 0, skipped: '', unknown: false });
    expect(calls.web).toHaveLength(1); expect(calls.app).toHaveLength(0);
    expect(calls.web[0].users).toEqual([a.id]); expect(calls.web[0].payload.url).toBe('/services');
    expect(Number((await one<{ c: number }>('SELECT COUNT(*) c FROM notifications'))?.c)).toBe(before);
    const again = await request(server).post('/api/settings/broadcasts/push').set('Cookie', admin.cookie).send(payload).expect(200);
    expect(again.body.data.repeated).toBe(true); expect(calls.web).toHaveLength(1);
    await request(server).get(`/api/settings/broadcasts/push/${key}`).expect(401);
    await request(server).get(`/api/settings/broadcasts/push/${key}`).set('Cookie', staff.cookie).expect(403);
    const status = await request(server).get(`/api/settings/broadcasts/push/${key}`).set('Cookie', admin.cookie).expect(200);
    expect(status.body.data.status).toBe('completed');
    expect(status.body.data.result.web.accepted).toBe(1);
    expect(JSON.stringify(status.body.data)).not.toContain(base.body);
    await expect(broadcastPushStatus('another-admin', key)).rejects.toThrow();
    await request(server).post('/api/settings/broadcasts/push').set('Cookie', admin.cookie).send({ ...payload, title: 'متفاوت' }).expect(409);
  }, 30000);

  it('app-only never calls web and all-audience only sends the app to customers', async () => {
    await app();
    const customer = await newCustomer('مشتری اپ');
    const input = { ...base, requestKey: 'e5de5925-6f24-40ca-afb3-df590ca6cc4d', audience: 'all' as const, web: false, app: true };
    const result = await sendBroadcastPush('admin-fixture', input);
    expect(result.app.selected).toBe(true); expect(calls.web).toHaveLength(0);
    expect(calls.app).toHaveLength(1); expect(calls.app[0].users).toContain(customer.id);
    const admins = await one<{ id: string }>("SELECT id FROM users WHERE kind = 'admin' LIMIT 1");
    expect(calls.app[0].users).not.toContain(admins?.id);
    expect(calls.app[0].payload.link).toBe('/app/services');
  });

  it('concurrent requests with the same key cannot send twice', async () => {
    await app();
    const input = { ...base, requestKey: 'c5fc8613-9e50-4f24-a6b8-9cc983ebc3ec' };
    const outcomes = await Promise.allSettled([sendBroadcastPush('admin-fixture', input), sendBroadcastPush('admin-fixture', input)]);
    expect(outcomes.some((outcome) => outcome.status === 'fulfilled')).toBe(true);
    expect(calls.web).toHaveLength(1); expect(calls.app).toHaveLength(0);
  });

  it('records ambiguous channel outcomes, attempts the other channel, and never repeats them', async () => {
    await app(); calls.failWeb = true;
    const input = { ...base, requestKey: 'd08400fa-4cd8-4c9f-84f6-3af7b2bf6b10', web: true, app: true };
    const result = await sendBroadcastPush('admin-fixture', input);
    expect(result.web.unknown).toBe(true); expect(result.app.unknown).toBe(false);
    expect(calls.web).toHaveLength(1); expect(calls.app).toHaveLength(1);
    const repeated = await sendBroadcastPush('admin-fixture', input);
    expect(repeated.repeated).toBe(true); expect(repeated.web.unknown).toBe(true);
    expect(calls.web).toHaveLength(1); expect(calls.app).toHaveLength(1);
    calls.failWeb = false; calls.failApp = true;
    const second = await sendBroadcastPush('admin-fixture', { ...input, requestKey: 'd08400fa-4cd8-4c9f-84f6-3af7b2bf6b11' });
    expect(second.web.unknown).toBe(false); expect(second.app.unknown).toBe(true);
    expect(calls.web).toHaveLength(2); expect(calls.app).toHaveLength(2);
    const stored = await one<{ result_json: string }>('SELECT result_json FROM broadcast_push_attempts WHERE request_key = ?', ['d08400fa-4cd8-4c9f-84f6-3af7b2bf6b11']);
    expect(stored!.result_json).not.toContain('ambiguous upstream failure');
    expect(stored!.result_json).not.toContain(input.body);
  });

  it('returns the stored result even when the audience grows past the limit', async () => {
    await app();
    const input = { ...base, requestKey: 'fd7f3d49-c719-4535-a7d0-d6819eebf513' };
    const first = await sendBroadcastPush('admin-fixture', input);
    try {
      for (let i = 0; i < 101; i++) await run("INSERT INTO users (id, kind, status, created_at, updated_at) VALUES (?, 'customer', 'active', ?, ?)", [`broadcast-replay-${i}`, new Date().toISOString(), new Date().toISOString()]);
      const replay = await sendBroadcastPush('admin-fixture', input);
      expect(replay.repeated).toBe(true);
      expect(replay.users).toBe(first.users);
      expect(calls.web).toHaveLength(1);
    } finally { await run("DELETE FROM users WHERE id LIKE 'broadcast-replay-%'"); }
  });

  it('reports an interrupted claim as unknown without restarting it', async () => {
    await app();
    const key = 'a643544a-8b84-4217-a293-7ca2ac6a4ee0';
    await run("INSERT INTO broadcast_push_attempts (request_key, actor_id, payload_hash, status, created_at) VALUES (?, ?, ?, 'sending', ?)", [key, 'admin-fixture', 'not-a-message', new Date().toISOString()]);
    expect(await broadcastPushStatus('admin-fixture', key)).toEqual({ status: 'unknown', result: null });
    expect(calls.web).toHaveLength(0); expect(calls.app).toHaveLength(0);
  });

  it('rejects oversized audiences without sending or recording a claim', async () => {
    await app();
    try {
      for (let i = 0; i < 101; i++) await run("INSERT INTO users (id, kind, status, created_at, updated_at) VALUES (?, 'customer', 'active', ?, ?)", [`broadcast-limit-${i}`, new Date().toISOString(), new Date().toISOString()]);
      await expect(sendBroadcastPush('admin-fixture', { ...base, requestKey: 'eeede3e7-1f4b-4864-9bad-6804ff4597cf' })).rejects.toThrow('۱۰۰');
      expect(calls.web).toHaveLength(0); expect(calls.app).toHaveLength(0);
      expect(await one('SELECT request_key FROM broadcast_push_attempts WHERE request_key = ?', ['eeede3e7-1f4b-4864-9bad-6804ff4597cf'])).toBeNull();
    } finally { await run("DELETE FROM users WHERE id LIKE 'broadcast-limit-%'"); }
  });

  it('refuses staff-only app and empty channel selection', async () => {
    await app();
    await expect(sendBroadcastPush('admin-fixture', { ...base, requestKey: 'x', audience: 'staff', web: false, app: true })).rejects.toThrow();
    await expect(sendBroadcastPush('admin-fixture', { ...base, requestKey: 'y', web: false, app: false })).rejects.toThrow();
    expect(calls.web).toHaveLength(0); expect(calls.app).toHaveLength(0);
  });
});
