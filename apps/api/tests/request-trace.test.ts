import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from './helpers.js';
import { q, tx } from '../src/db/index.js';
import { logEvent, setMinimumLevel } from '../src/modules/logging/service.js';

let server: Awaited<ReturnType<typeof app>>;
beforeAll(async () => { server = await app(); });

describe('safe request diagnostics', () => {
  it('correlates failed requests, validates ids and never records path/query/body secrets', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    setMinimumLevel('SECURITY');
    try {
      const res = await request(server).get('/api/requests/PATH_SECRET_987?token=QUERY_SECRET_987')
        .set('X-Request-Id', 'UNSAFE_HEADER_SECRET').expect(401);
      const id = res.headers['x-request-id'];
      expect(id).toMatch(/^[a-f0-9]{32}$/);
      expect(id).not.toBe('UNSAFE_HEADER_SECRET');
      const rows = await q<any>("SELECT * FROM system_logs WHERE request_id = ? AND action = 'api.rejected'", [id]);
      expect(rows).toHaveLength(1);
      expect(rows[0].error_code).toBe('unauthorized');
      const output = JSON.stringify([rows, spy.mock.calls]);
      for (const secret of ['PATH_SECRET_987', 'QUERY_SECRET_987', 'UNSAFE_HEADER_SECRET']) expect(output).not.toContain(secret);
    } finally { setMinimumLevel('INFO'); spy.mockRestore(); }
  });

  it('records malformed JSON with an id before the body parser and without its contents', async () => {
    const res = await request(server).post('/api/auth/staff/login').set('Content-Type', 'application/json')
      .send('{"password":"SECRET_BODY_987"').expect(400);
    const rows = await q<any>("SELECT * FROM system_logs WHERE request_id = ? AND action = 'api.rejected'", [res.headers['x-request-id']]);
    expect(rows).toHaveLength(1);
    expect(rows[0].error_code).toBe('invalid_body');
    expect(JSON.stringify(rows)).not.toContain('SECRET_BODY_987');
  });

  it('marks transaction-scoped journal events provisional and rolls back their database rows', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await expect(tx(async () => {
        await logEvent({ level: 'INFO', category: 'request', action: 'request.create', entityId: 'req_0123456789ab' });
        throw new Error('rollback');
      })).rejects.toThrow('rollback');
      expect(JSON.stringify(spy.mock.calls)).toContain('scope=provisional');
      expect(await q<any>("SELECT * FROM system_logs WHERE action='request.create' AND entity_id='req_0123456789ab'")).toHaveLength(0);
    } finally { spy.mockRestore(); }
  });
});
