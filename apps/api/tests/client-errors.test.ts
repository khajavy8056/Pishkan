import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { q, run } from '../src/db/index.js';
import { detectConditions } from '../src/modules/monitoring/alerts.js';

let server: Awaited<ReturnType<typeof app>>;
let admin: any;
let customer: any;
let customerId = '';

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
  customer = await customerSession();
  const me = await request(server).get('/api/auth/me').set('Cookie', customer.cookie).expect(200);
  customerId = me.body.data.id as string;
});

afterAll(async () => {
  // Keep the shared database tidy for suites that run after this one.
  await run("DELETE FROM system_logs WHERE action = 'client_error' AND error_code = 'android.tour.crash'");
  await run("DELETE FROM alerts WHERE alert_key = 'android.tour.crash'");
});

describe('client crash diagnostics (the tour-crash report path)', () => {
  it('stores a well-formed report as a readable log row', async () => {
    const res = await request(server)
      .post('/api/app/client-error')
      .set('Cookie', customer.cookie)
      .send({
        tag: 'android.tour.crash',
        message: 'Bad state: RectTween produced an inverted rectangle',
        stack: '#0 FrameSuitedEntry\n#1 _TourCard.build\npackage:pishkan_app/core/tour.dart',
        context: 'while building _TourCard(dirty, dependencies: [_InheritedTheme, MediaQuery])',
        appVersion: '1.0.1221+1221',
        buildNumber: '1218',
        platform: 'android',
      })
      .expect(200);
    expect(res.body.data.accepted).toBe(true);

    const rows = await q<any>(
      "SELECT * FROM system_logs WHERE action = 'client_error' AND error_code = 'android.tour.crash' ORDER BY created_at DESC LIMIT 1",
    );
    expect(rows.length).toBe(1);
    expect(rows[0].level).toBe('ERROR');
    expect(rows[0].category).toBe('background');
    expect(rows[0].actor_id).toBe(customerId);
    expect(rows[0].message).toContain('RectTween');
    const details = JSON.parse(rows[0].details as string);
    expect(details.stack).toContain('_TourCard.build');
    expect(details.context).toContain('_TourCard');
    expect(details.appVersion).toBe('1.0.1221+1221');
  });

  it('rejects a tag that is not a reverse-ish label (no forged free text)', async () => {
    await request(server)
      .post('/api/app/client-error')
      .set('Cookie', customer.cookie)
      .send({ tag: 'Bad Tag!' })
      .expect(400);
  });

  it('rejects unsigned traffic outright', async () => {
    await request(server)
      .post('/api/app/client-error')
      .send({ tag: 'android.tour.crash', message: 'x' })
      .expect(401);
  });

  it('the monitoring worker sees the tour crash tag and proposes the alert', async () => {
    // A row from the first test (or a pre-seeded one) must trip the detection.
    const { detections, checks } = await detectConditions();
    expect(Number((checks as any).androidTourCrash24h ?? 0)).toBeGreaterThanOrEqual(1);
    const tour = detections.find((d) => d.key === 'android.tour.crash');
    expect(tour).toBeTruthy();
    expect(['warning', 'critical']).toContain(tour!.severity);
    expect(tour!.category).toBe('background');
    expect(tour!.message).toContain('android.tour.crash');
  });
});
