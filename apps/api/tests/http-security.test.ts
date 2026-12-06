import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createRateLimitStore, resetRateLimits } from '../src/http/middleware.js';
import { app } from './helpers.js';

describe('HTTP origin and rate-limit protection', () => {
  it('expires old windows and keeps the in-memory key map bounded', () => {
    const store = createRateLimitStore(3, 2);
    expect(store.take('ip-a', 1000, 2, 100).allowed).toBe(true);
    expect(store.take('ip-a', 1000, 2, 200).allowed).toBe(true);
    expect(store.take('ip-a', 1000, 2, 300).allowed).toBe(false);
    expect(store.take('ip-a', 1000, 2, 1200).allowed).toBe(true);
    store.take('ip-b', 1000, 1, 1201);
    store.take('ip-c', 1000, 1, 1202);
    store.take('ip-d', 1000, 1, 1203);
    expect(store.size).toBeLessThanOrEqual(3);
  });

  it('allows the request-submission idempotency header in configured CORS preflights', async () => {
    const server = await app();
    const preflight = await request(server).options('/api/requests')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,idempotency-key');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-headers']).toContain('idempotency-key');
  });

  it('returns 403 for invalid or malformed Origin and does not misreport it as 500', async () => {
    resetRateLimits();
    const server = await app();
    const invalid = await request(server).post('/api/auth/register').set('Origin', 'https://evil.example').send({});
    expect(invalid.status).toBe(403);
    expect(invalid.body.error.code).toBe('forbidden');
    const malformed = await request(server).post('/api/auth/register').set('Origin', 'not a URL').send({});
    expect(malformed.status).toBe(403);
    const allowed = await request(server).post('/api/auth/register').set('Origin', 'http://localhost:5173').send({});
    expect(allowed.status).toBe(400);
  });
  it('compares the full origin including scheme and port, and handles proxy and native clients', async () => {
    resetRateLimits();
    const server = await app();
    const post = () => request(server).post('/api/auth/register').set('Host', 'site.example').send({});
    expect((await post().set('X-Forwarded-Proto', 'https').set('Origin', 'https://site.example')).status).toBe(400);
    expect((await post().set('X-Forwarded-Proto', 'https').set('Origin', 'http://site.example')).status).toBe(403);
    expect((await post().set('Origin', 'http://site.example:444')).status).toBe(403);
    expect((await post().set('Origin', 'http://site.example/path')).status).toBe(403);
    expect((await post().set('Origin', 'https://localhost:5173')).status).toBe(403);
    expect((await post().set('Sec-Fetch-Site', 'cross-site')).status).toBe(403);
    expect((await post()).status).toBe(400);
  });

});
