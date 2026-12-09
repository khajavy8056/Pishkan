import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { ADMIN, adminSession, app, customerSession } from './helpers.js';
import { q } from '../src/db/index.js';
import { logEvent, setMinimumLevel } from '../src/modules/logging/service.js';

let server: Awaited<ReturnType<typeof app>>;
let admin: Awaited<ReturnType<typeof adminSession>>;

beforeAll(async () => { server = await app(); admin = await adminSession(); });
afterAll(() => setMinimumLevel('INFO'));

describe('authentication and live log safety', () => {
  it('keeps successful and failed logins at a high threshold, with a minimal journal line', async () => {
    const consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => {});
    setMinimumLevel('SECURITY');
    try {
      await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: ADMIN.password }).expect(200);
      await request(server).post('/api/auth/staff/login').send({ identifier: ADMIN.username, password: 'sensitive-wrong-password' }).expect(401);
      const rows = await q<any>("SELECT * FROM system_logs WHERE action IN ('auth.login.success', 'auth.login.failure') AND actor_name = ?", ['مدیر آزمایشی']);
      expect(rows.some(row => row.action === 'auth.login.success')).toBe(true);
      expect(rows.some(row => row.action === 'auth.login.failure')).toBe(true);
      const journal = JSON.stringify(consoleInfo.mock.calls);
      expect(journal).toContain('auth.login.success');
      expect(journal).toContain('auth.login.failure');
      for (const secret of [ADMIN.password, ADMIN.username, 'sensitive-wrong-password']) {
        expect(journal).not.toContain(secret);
        expect(JSON.stringify(rows)).not.toContain(secret);
      }
      expect(journal).not.toContain('مدیر آزمایشی');
      const actorId = rows[0].actor_id;
      const byActor = await request(server).get('/api/monitoring/logs').query({ actorId, action: 'auth.login.success' }).set('Cookie', admin.cookie).expect(200);
      expect(byActor.body.data.length).toBeGreaterThan(0);
      expect(byActor.body.data.every((row: any) => row.actorId === actorId && row.action === 'auth.login.success')).toBe(true);
    } finally { setMinimumLevel('INFO'); consoleInfo.mockRestore(); }
  });

  it('does not turn successful live refreshes into more debug log rows', async () => {
    setMinimumLevel('DEBUG');
    try {
      const response = await request(server).get('/api/monitoring/logs').set('Cookie', admin.cookie).expect(200);
      await new Promise(resolve => setTimeout(resolve, 50));
      const rows = await q<any>('SELECT * FROM system_logs WHERE request_id = ? AND action = ?', [response.headers['x-request-id'], 'api.request']);
      expect(rows).toHaveLength(0);
    } finally { setMinimumLevel('INFO'); }
  });

  it('distinguishes an OTP request from a completed login', async () => {
    const range = { from: new Date(Date.now() - 86400000).toISOString(), to: new Date(Date.now() + 3600000).toISOString(), bucket: 'hour' };
    const before = await request(server).get('/api/monitoring/charts').query(range).set('Cookie', admin.cookie).expect(200);
    const response = await request(server).post('/api/auth/otp/request').send({ mobile: '09125559876', kind: 'customer' }).expect(200);
    expect(response.body.data.sent).toBe(true);
    const after = await request(server).get('/api/monitoring/charts').query(range).set('Cookie', admin.cookie).expect(200);
    expect(after.body.data.security.loginsSuccess).toEqual(before.body.data.security.loginsSuccess);
    const events = await q<any>("SELECT * FROM system_logs WHERE action = 'auth.otp.request.success' ORDER BY created_at DESC LIMIT 1");
    expect(events).toHaveLength(1);
    expect(events[0].message).toContain('هنوز ورود انجام نشده');
    expect(JSON.stringify(events)).not.toContain(response.body.data.debugCode);
  });

  it('persists a concurrent burst without leaking event details and restricts access', async () => {
    const marker = `test.burst.${Date.now()}`;
    await Promise.all(Array.from({ length: 50 }, (_, i) => logEvent({
      level: 'INFO', category: 'auth', action: marker, message: `event ${i}`,
      details: { token: 'NEVER-SAVE-THIS-TOKEN', index: i },
    })));
    const rows = await q<any>('SELECT * FROM system_logs WHERE action = ?', [marker]);
    expect(rows).toHaveLength(50);
    expect(new Set(rows.map(row => row.id)).size).toBe(50);
    expect(JSON.stringify(rows)).not.toContain('NEVER-SAVE-THIS-TOKEN');
    const res = await request(server).get('/api/monitoring/logs').query({ action: marker, pageSize: 100 }).set('Cookie', admin.cookie).expect(200);
    expect(res.body.data).toHaveLength(50);
    const customer = await customerSession();
    await request(server).get('/api/monitoring/logs').set('Cookie', customer.cookie).expect(403);
    await request(server).get('/api/monitoring/logs').expect(401);
  });
});
