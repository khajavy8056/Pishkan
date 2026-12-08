import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { logDelivery } from '../src/modules/notifications/fcm.js';

describe('push diagnostic privacy', () => {
  it('never stores or returns arbitrary provider errors, including legacy rows', async () => {
    const server = await app(), admin = await adminSession();
    const me = (await request(server).get('/api/auth/me').set('Cookie', admin.cookie).expect(200)).body.data;
    const secret = 'provider-secret-sentinel-123';
    await logDelivery({ userId: me.id, channel: 'fcm', ok: false, errorCode: secret, errorText: `token=${secret}` });
    const stored = await one<{ error_code: string; error_text: string | null }>("SELECT error_code, error_text FROM push_delivery_log WHERE channel = 'fcm' ORDER BY created_at DESC LIMIT 1");
    expect(stored).toEqual({ error_code: 'OTHER', error_text: null });
    await run("INSERT INTO push_delivery_log (id, user_id, channel, ok, error_code, error_text, created_at) VALUES (?, ?, 'fcm', 0, ?, ?, ?)", ['legacy-secret-log', me.id, secret, secret, new Date().toISOString()]);
    const res = await request(server).get('/api/push/diagnostics?limit=200').set('Cookie', admin.cookie).expect(200);
    expect(JSON.stringify(res.body)).not.toContain(secret);
    expect(res.body.data.recent.find((row: any) => row.id === 'legacy-secret-log')).toMatchObject({ errorCode: 'OTHER', errorText: null });
  });
});
