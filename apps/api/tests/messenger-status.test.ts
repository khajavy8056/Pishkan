import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { run } from '../src/db/index.js';
import { adminSession, app } from './helpers.js';

/**
 * The panel's messenger card must answer with evidence, not with "configured".
 * A bot can be enabled and hold a valid token while nothing has ever arrived
 * and the outbox is silently failing — that is exactly the state this endpoint
 * has to make visible, and it must also say what each platform cannot do.
 */
describe('messenger provider status', () => {
  it('reports inbound, outbound, queue, last error and per-platform limits', async () => {
    const server = await app();
    const admin = await adminSession();

    // Two inbound events on telegram, one successful send and one permanent failure.
    await run(
      `INSERT INTO messenger_inbound_events (id, provider, dedupe_key, payload_json, status, received_at)
       VALUES (?, 'telegram', ?, '{}', 'processed', ?), (?, 'telegram', ?, '{}', 'processed', ?)`,
      ['evt-in-1', 'dedupe-in-1', '2026-12-27T08:00:00.000Z', 'evt-in-2', 'dedupe-in-2', '2026-12-27T09:30:00.000Z'],
    );
    await run(
      `INSERT INTO messenger_outbox (id, provider, chat_id, payload_json, status, attempts, max_attempts, last_error, next_attempt_at, created_at, sent_at)
       VALUES (?, 'telegram', '42', '{}', 'sent', 1, 5, NULL, ?, ?, ?),
              (?, 'telegram', '42', '{}', 'dead', 5, 5, ?, ?, ?, NULL)`,
      [
        'out-sent-1', '2026-12-27T09:00:00.000Z', '2026-12-27T09:00:00.000Z', '2026-12-27T09:00:05.000Z',
        'out-dead-1', '403: bot was blocked by the user', '2026-12-27T10:15:00.000Z', '2026-12-27T10:15:00.000Z',
      ],
    );

    const res = await request(server)
      .get('/api/messages/messengers/status')
      .set('Cookie', admin.cookie)
      .expect(200);

    const providers = res.body.data.providers as any[];
    expect(providers.map((p) => p.provider).sort()).toEqual(['bale', 'rubika', 'telegram']);
    const telegram = providers.find((p) => p.provider === 'telegram');
    expect(telegram.lastInboundAt).toBe('2026-12-27T09:30:00.000Z');
    expect(telegram.inboundTotal).toBeGreaterThanOrEqual(2);
    expect(telegram.lastSentAt).toBe('2026-12-27T09:00:05.000Z');
    expect(telegram.failed).toBeGreaterThanOrEqual(1);
    expect(telegram.lastError?.message).toContain('blocked by the user');
    expect(telegram.limitations).toEqual([]);

    const rubika = providers.find((p) => p.provider === 'rubika');
    // Rubika really has weaker guarantees; the panel must say so.
    expect(rubika.limitations.join(' ')).toMatch(/updateBotEndpoints|callback_query/);
    expect(rubika.lastInboundAt).toBeNull();
    expect(rubika.queued).toBe(0);
  });

  it('requires a staff or admin session', async () => {
    const server = await app();
    await request(server).get('/api/messages/messengers/status').expect(401);
  });
});
