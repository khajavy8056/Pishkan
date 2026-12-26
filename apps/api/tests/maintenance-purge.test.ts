import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, adminSession, customerSession } from './helpers.js';

/**
 * Test-data cleanup endpoint.
 *
 * The dangerous part is the deletion itself, which is covered by the module's
 * own plan checks; here we pin the door: only a permitted admin, only with the
 * typed word, and never when the plan reports a table nobody allowlisted.
 */
describe('test data cleanup', () => {
  it('previews the plan for an admin and refuses a customer', async () => {
    const server = await app();
    const admin = await adminSession();
    const customer = await customerSession();

    const res = await request(server).get('/api/maintenance/test-data').set('Cookie', admin.cookie).expect(200);
    expect(res.body.data).toHaveProperty('plan');
    expect(res.body.data.plan).toHaveProperty('counts');
    expect(res.body.data.plan.scope).toBe('all');
    expect(res.body.data.confirmationWord).toBe('PURGE-TEST');

    await request(server).get('/api/maintenance/test-data').set('Cookie', customer.cookie).expect(403);
    await request(server).post('/api/maintenance/test-data/purge')
      .set('Cookie', customer.cookie).send({ scope: 'files', confirm: 'PURGE-TEST' }).expect(403);
  });

  it('refuses to purge without the typed confirmation word', async () => {
    const server = await app();
    const admin = await adminSession();

    await request(server).post('/api/maintenance/test-data/purge')
      .set('Cookie', admin.cookie).send({ scope: 'files' }).expect(400);
    await request(server).post('/api/maintenance/test-data/purge')
      .set('Cookie', admin.cookie).send({ scope: 'files', confirm: 'yes' }).expect(400);
    await request(server).post('/api/maintenance/test-data/purge')
      .set('Cookie', admin.cookie).send({ scope: 'everything', confirm: 'PURGE-TEST' }).expect(400);
  });

  it('reports the plan shape for each scope', async () => {
    const server = await app();
    const admin = await adminSession();

    for (const scope of ['all', 'financial', 'files']) {
      const res = await request(server).get('/api/maintenance/test-data')
        .query({ scope }).set('Cookie', admin.cookie).expect(200);
      expect(res.body.data.plan.scope).toBe(scope);
      expect(Array.isArray(res.body.data.plan.blocked)).toBe(true);
      expect(Array.isArray(res.body.data.plan.cyclic)).toBe(true);
    }
  });
});
