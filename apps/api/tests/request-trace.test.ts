import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { captureRouteMount, errorHandler, requestId } from '../src/http/middleware.js';
import { app, adminSession } from './helpers.js';
import { q, run, tx } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';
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

  it('records safe reasons for missing, unknown and IP-bound sessions without leaking cookies or IPs', async () => {
    const missing = await request(server).get('/api/auth/me').expect(401);
    const unknown = await request(server).get('/api/auth/me').set('Cookie', 'pishkan_session=secret_invalid_token').expect(401);
    const reasonFor = async (response: any) => {
      const rows = await q<any>("SELECT details FROM system_logs WHERE request_id=? AND action='api.rejected'", [response.headers['x-request-id']]);
      expect(rows).toHaveLength(1);
      return JSON.parse(rows[0].details).reason;
    };
    expect(await reasonFor(missing)).toBe('session_missing');
    expect(await reasonFor(unknown)).toBe('session_unknown');
    const admin = await adminSession();
    const me = await request(server).get('/api/auth/me').set('Cookie', admin.cookie).expect(200);
    try {
      await updateSettings({ 'security.bind_session_to_ip': true } as any, { id: 'system', name: 'test' }, { confirmCritical: true });
      await run('UPDATE sessions SET ip=? WHERE id=?', ['192.0.2.100', me.body.data.sessionId]);
      const changed = await request(server).get('/api/auth/me').set('Cookie', admin.cookie).expect(401);
      expect(await reasonFor(changed)).toBe('session_ip_changed');
      const rows = await q<any>("SELECT details FROM system_logs WHERE request_id=? AND action='api.rejected'", [changed.headers['x-request-id']]);
      expect(JSON.stringify(rows)).not.toContain('192.0.2.100');
      expect(JSON.stringify(rows)).not.toContain(admin.cookie);
    } finally {
      await updateSettings({ 'security.bind_session_to_ip': false } as any, { id: 'system', name: 'test' }, { confirmCritical: true });
    }
  });

  it('records malformed JSON with an id before the body parser and without its contents', async () => {
    const res = await request(server).post('/api/auth/staff/login').set('Content-Type', 'application/json')
      .send('{"password":"SECRET_BODY_987"').expect(400);
    const rows = await q<any>("SELECT * FROM system_logs WHERE request_id = ? AND action = 'api.rejected'", [res.headers['x-request-id']]);
    expect(rows).toHaveLength(1);
    expect(rows[0].error_code).toBe('invalid_body');
    expect(JSON.stringify(rows)).not.toContain('SECRET_BODY_987');
    expect(JSON.parse(rows[0].details)).toMatchObject({ route: '/api/auth', routeMatch: 'namespace', method: 'POST' });
  });

  it('logs mounted templates, never actual parameters, query, body or exception text', async () => {
    const testApp = express();
    const router = express.Router();
    const mounts = ['/api/payroll', '/api/v1/payroll'];
    testApp.use(requestId, express.json());
    router.post('/:id/submit', (_req, _res, next) => next(new Error('EXCEPTION_SECRET')));
    router.post('/', (_req, _res, next) => next(new Error('EXCEPTION_SECRET')));
    testApp.use(mounts, captureRouteMount(mounts), router);
    testApp.use(errorHandler);
    const infos = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const [url, expected] of [
        ['/api/payroll/PATH_SECRET/submit?token=QUERY_SECRET', '/api/payroll/:id/submit'],
        ['/api/v1/payroll/PATH_SECRET/submit?token=QUERY_SECRET', '/api/v1/payroll/:id/submit'],
        ['/api/payroll/', '/api/payroll'],
      ]) {
        const res = await request(testApp).post(url).send({ password: 'BODY_SECRET' }).expect(500);
        const rows = await q<any>("SELECT * FROM system_logs WHERE action='api.error' AND request_id=?", [res.headers['x-request-id']]);
        expect(rows).toHaveLength(1);
        expect(JSON.parse(rows[0].details)).toMatchObject({ method: 'POST', route: expected, routeMatch: 'template', status: 500 });
        const output = JSON.stringify([rows, infos.mock.calls, errors.mock.calls]);
        expect(output).toContain('route=' + expected);
        expect(output).toContain(res.headers['x-request-id']);
        for (const secret of ['PATH_SECRET', 'QUERY_SECRET', 'BODY_SECRET', 'EXCEPTION_SECRET']) expect(output).not.toContain(secret);
      }
    } finally { infos.mockRestore(); errors.mockRestore(); }
  });

  it('distinguishes a matched router path from unmatched and pre-router requests', async () => {
    const infos = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const missing = await request(server).get('/api/v1/requests/PATH_SECRET?token=QUERY_SECRET').expect(401);
      const rows = await q<any>("SELECT details FROM system_logs WHERE action='api.rejected' AND request_id=?", [missing.headers['x-request-id']]);
      expect(JSON.parse(rows[0].details)).toMatchObject({ route: '/api/v1/requests', routeMatch: 'namespace', method: 'GET', routeClass: 'request' });
      const admin = await adminSession();
      const matched = await request(server).get('/api/v1/requests/PATH_SECRET?token=QUERY_SECRET').set('Cookie', admin.cookie).expect(404);
      const matchedRows = await q<any>("SELECT details FROM system_logs WHERE action='api.rejected' AND request_id=?", [matched.headers['x-request-id']]);
      expect(JSON.parse(matchedRows[0].details)).toMatchObject({ route: '/api/v1/requests/:id', routeMatch: 'template', method: 'GET', routeClass: 'request' });
      const notFound = await request(server).get('/api/UNKNOWN_SECRET/PATH_SECRET?token=QUERY_SECRET').expect(404);
      const unknown = await q<any>("SELECT details FROM system_logs WHERE action='api.rejected' AND request_id=?", [notFound.headers['x-request-id']]);
      expect(JSON.parse(unknown[0].details)).toMatchObject({ route: '[unmatched]', routeMatch: 'unmatched' });
      expect(JSON.stringify([rows, matchedRows, unknown, infos.mock.calls])).not.toMatch(/PATH_SECRET|QUERY_SECRET|UNKNOWN_SECRET/);
    } finally { infos.mockRestore(); }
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
