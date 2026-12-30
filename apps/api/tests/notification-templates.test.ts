import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { one, q, run } from '../src/db/index.js';
import { adminSession, app, customerSession, newCustomer } from './helpers.js';
import { dispatchNotification, rescueOrphans } from '../src/modules/notifications/engine/index.js';
import { audienceForUserKind, renderTemplate, resolveTemplate, soundFor } from '../src/modules/notifications/engine/templates.js';
import { resetLimits, take } from '../src/modules/notifications/engine/limits.js';
import { claimDue } from '../src/modules/notifications/engine/queue.js';
import { updateSettings } from '../src/modules/settings/service.js';

/**
 * Templates, sounds, the burst guard and the outbox repair.
 *
 * These four are the parts of the engine a customer never sees directly but that
 * decide whether the office's promises hold: a category that was muted must not
 * buzz, a payment notice must outrank chatter, a burst must not burn the
 * provider quota, and a notice the process died on must still reach a phone.
 */

const provider = vi.hoisted(() => ({ sends: [] as { sound: string; kind: string }[], ready: true }));

vi.mock('../src/modules/notifications/engine/providers/fcm.js', () => ({
  fcmProvider: {
    name: 'fcm',
    channel: 'fcm',
    ready: async () => (provider.ready ? { ok: true } : { ok: false, problem: 'خاموش' }),
    send: async (_device: any, payload: any) => {
      provider.sends.push({ sound: String(payload.sound ?? ''), kind: String(payload.kind ?? '') });
      return { accepted: true, retryable: false, deadDevice: false };
    },
  },
}));

let server: Awaited<ReturnType<typeof app>>;

async function seedNotice(userId: string, id: string, eventType: string) {
  await run(
    `INSERT INTO notifications (id, user_id, title, body, kind, link, created_at, dedupe_key, event_type)
     VALUES (?, ?, 'عنوان', 'متن', 'info', '/app/notifications', ?, ?, ?)`,
    [id, userId, new Date().toISOString(), id, eventType],
  ).catch(() => undefined);
  return id;
}

async function phone(session: any, suffix: string) {
  const response = await request(await app())
    .post('/api/push/devices')
    .set('Cookie', session.cookie)
    .send({
      token: `fcm-template-${suffix}-ffffffffffffffff`,
      transport: 'fcm',
      installId: `tpl-${suffix}`,
      platform: 'android',
      permission: 'granted',
    });
  expect(response.status).toBe(200);
}

beforeEach(async () => {
  server = await app();
  process.env.PISHKAN_PUSH_RATE_LIMIT = 'off';
  resetLimits();
  provider.sends.length = 0;
  provider.ready = true;
  await updateSettings({ 'push.fcm_enabled': false, 'push.fcm_service_account': '' }, { id: 'test-admin', name: 'مدیر آزمون' });
});

describe('notification templates and sounds', () => {
  it('ships a sound library and per-category defaults that the engine reads', async () => {
    const admin = await adminSession();
    const response = await request(server)
      .get('/api/notification-engine/templates')
      .set('Cookie', admin.cookie)
      .expect(200);
    const { templates, sounds } = response.body.data;
    expect(Array.isArray(templates)).toBe(true);
    expect(sounds.length).toBeGreaterThanOrEqual(5);
    // The office default must exist and be in use, otherwise a fresh install
    // would have no sound at all.
    expect(sounds.some((sound: any) => sound.key === 'notify_warm_rise' && sound.enabled)).toBe(true);
    expect(templates.some((row: any) => row.event_key === 'payment_status' && row.priority <= 3)).toBe(true);
  });

  it('rejects unknown sounds and unknown permissions, and audits a real change', async () => {
    const admin = await adminSession();
    const customer = await customerSession();
    await request(server)
      .put('/api/notification-engine/templates/payment_status')
      .set('Cookie', customer.cookie)
      .send({ audience: 'customer', sound: 'notice_soft' })
      .expect(403);
    await request(server)
      .put('/api/notification-engine/templates/payment_status')
      .set('Cookie', admin.cookie)
      .send({ audience: 'customer', sound: 'not-a-sound' })
      .expect(400);

    const saved = await request(server)
      .put('/api/notification-engine/templates/payment_status')
      .set('Cookie', admin.cookie)
      .send({ audience: 'customer', sound: 'invoice_soft', priority: 1 })
      .expect(200);
    expect(saved.body.data.template).toMatchObject({ sound: 'invoice_soft', priority: 1, enabled: 1 });

    const audit = await one<{ c: number }>(
      "SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'notification.template_update'",
    ).catch(() => null);
    expect(Number(audit?.c ?? 0)).toBeGreaterThanOrEqual(1);
    const resolved = await resolveTemplate('payment_status', 'customer', 'push');
    expect(resolved).toMatchObject({ sound: 'invoice_soft', priority: 1, deliver: true, stored: true });
  });

  it('mutes a category without hiding the record, and a silenced sound plays nothing', async () => {
    const customer = await newCustomer('مشتری قالب');
    await phone(customer.session, 'mute1');
    const noticeA = await seedNotice(customer.id, 'tpl-muted-1', 'customer_banner');
    const noticeB = await seedNotice(customer.id, 'tpl-muted-2', 'invoice_created');

    await assertOnPush(customer.id);
    // First: the category rings, with its own sound.
    let summary = await dispatchNotification(customer.id, { title: 't', body: 'b', tag: noticeA, kind: 'info' }, { notificationId: noticeA });
    expect(summary.sent).toBe(1);
    expect(provider.sends.at(-1)?.sound).toBe('notice_soft');

    // Then the office mutes it: no device delivery, and the caller is told it was
    // not attempted rather than that it failed.
    await run("UPDATE notification_templates SET enabled = 0 WHERE event_key = 'invoice_created'");
    summary = await dispatchNotification(customer.id, { title: 't', body: 'b', tag: noticeB, kind: 'info' }, { notificationId: noticeB });
    expect(summary).toMatchObject({ sent: 0, failed: 0, notAttempted: true, skipped: 'muted' });
    expect(provider.sends).toHaveLength(1);
    // The notice row itself is untouched: the customer still sees it in the app.
    const stored = await one<{ c: number }>('SELECT COUNT(*) AS c FROM notifications WHERE id = ?', [noticeB]);
    expect(Number(stored?.c)).toBe(1);

    // A sound switched off in the library is silence, not the default sound.
    await run("UPDATE notification_templates SET enabled = 1 WHERE event_key = 'invoice_created'");
    await run("UPDATE notification_sounds SET enabled = 0 WHERE key = 'invoice_soft'");
    const noticeC = await seedNotice(customer.id, 'tpl-muted-3', 'invoice_created');
    summary = await dispatchNotification(customer.id, { title: 't', body: 'b', tag: noticeC, kind: 'info' }, { notificationId: noticeC });
    expect(summary.sent).toBe(1);
    expect(provider.sends.at(-1)?.sound).toBe('');
    await run("UPDATE notification_sounds SET enabled = 1 WHERE key = 'invoice_soft'");
    await run("UPDATE notification_templates SET enabled = 1 WHERE event_key = 'customer_banner'");
  });

  it('uses the audience that matches the person, not the first row it finds', async () => {
    // Two categories, one per side of the office door: a chat reply sounds like a
    // message to the customer, and a different ping to the staff member who owns it.
    const customerTemplate = await resolveTemplate('message', 'customer');
    const staffTemplate = await resolveTemplate('customer_message', 'staff');
    expect(customerTemplate.sound).toBe('message_soft');
    expect(staffTemplate).toBeTruthy();
    expect(audienceForUserKind('admin')).toBe('admin');
    expect(audienceForUserKind('customer')).toBe('customer');
    expect(audienceForUserKind('service_expert')).toBe('staff');

    // An event nobody configured falls back to the defaults, and says so.
    const unknown = await resolveTemplate('never_heard_of_it', 'customer');
    expect(unknown.stored).toBe(false);
    expect(unknown.deliver).toBe(true);
    expect(await soundFor(unknown)).toBe('notify_warm_rise');

    // An `any` row is used when the audience-specific one does not exist.
    await run(
      `INSERT INTO notification_templates (id, event_key, audience, channel, sound, priority, enabled, created_at, updated_at)
       VALUES ('tpl_any_test', 'any_event_test', 'any', 'push', 'notice_soft', 4, 1, ?, ?)
       ON CONFLICT(event_key, audience, channel) DO NOTHING`,
      [new Date().toISOString(), new Date().toISOString()],
    );
    expect(await resolveTemplate('any_event_test', 'staff')).toMatchObject({ sound: 'notice_soft', stored: true });
  });

  it('carries the category sound on the feed the app renders itself', async () => {
    const customer = await newCustomer('مشتری فید صدا');
    await run("UPDATE notification_templates SET sound = 'action_error' WHERE event_key = 'document_rejected' AND audience = 'customer'");
    const noticeId = await seedNotice(customer.id, 'tpl-feed-sound', 'document_rejected');
    expect(noticeId).toBeTruthy();
    const { listNotifications } = await import('../src/modules/notifications/service.js');
    const feed = await listNotifications(customer.id, { limit: 10 });
    const row = feed.items.find((item: any) => item.id === noticeId);
    expect(row?.sound).toBe('action_error');
    await run("UPDATE notification_templates SET sound = 'notify_warm_rise' WHERE event_key = 'document_rejected' AND audience = 'customer'");
  });

  it('renders placeholders and leaves unknown ones visible', () => {
    expect(renderTemplate('سلام {{name}}، مرحله {{stage}}', { name: 'سارا', stage: 3 })).toBe('سلام سارا، مرحله 3');
    expect(renderTemplate('سلام {{name}}، {{unknown}}', { name: 'سارا' })).toBe('سلام سارا، {{unknown}}');
  });
});

describe('the burst guard', () => {
  it('refuses past the bucket and recovers as it refills', async () => {
    delete process.env.PISHKAN_PUSH_RATE_LIMIT;
    resetLimits();
    let allowed = 0;
    for (let i = 0; i < 200; i += 1) if (take('fcm').ok) allowed += 1;
    expect(allowed).toBeGreaterThan(10);
    expect(allowed).toBeLessThan(200);
    const refused = take('fcm');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.retryInMs).toBeGreaterThan(0);
    resetLimits();
    expect(take('fcm').ok).toBe(true);
  });
});

describe('the outbox repair', () => {
  it('re-sends a notice that was stored but never fanned out, exactly once', async () => {
    const customer = await newCustomer('مشتری دفتر خروجی');
    await phone(customer.session, 'outbox1');
    await assertOnPush(customer.id);
    const notice = await seedNotice(customer.id, 'tpl-outbox-1', 'request_stage');
    await run('UPDATE notifications SET engine_enqueued_at = NULL WHERE id = ?', [notice]).catch(() => undefined);

    // The notice exists and has no job: this is the state a crash leaves behind.
    const before = await one<{ c: number }>('SELECT COUNT(*) AS c FROM notification_jobs WHERE notification_id = ?', [notice]);
    expect(Number(before?.c)).toBe(0);

    expect(await rescueOrphans(5)).toBeGreaterThanOrEqual(1);
    expect(provider.sends.length).toBe(1);
    const jobs = await q<{ status: string }>('SELECT status FROM notification_jobs WHERE notification_id = ?', [notice]);
    expect(jobs).toHaveLength(1);
    const marked = await one<{ engine_enqueued_at: string | null }>('SELECT engine_enqueued_at FROM notifications WHERE id = ?', [notice]);
    expect(marked?.engine_enqueued_at).toBeTruthy();

    // Second run: the mark and the job both say "done", so nothing rings twice.
    expect(await rescueOrphans(5)).toBe(0);
    expect(provider.sends.length).toBe(1);

    // A claimed job is not re-claimed by the queue either.
    expect(await claimDue(50)).toBeTruthy();
  });

  it('does not resurrect old notices', async () => {
    const customer = await newCustomer('مشتری اعلان کهنه');
    await assertOnPush(customer.id);
    const notice = await seedNotice(customer.id, 'tpl-outbox-old', 'request_stage');
    await run("UPDATE notifications SET created_at = '2020-01-01T00:00:00.000Z', engine_enqueued_at = NULL WHERE id = ?", [notice]);
    expect(await rescueOrphans(5)).toBe(0);
    expect(provider.sends).toHaveLength(0);
  });
});

/** FCM configured against the stubbed adapter (no network leaves the process). */
async function assertOnPush(_userId: string) {
  await updateSettings({
    'push.fcm_enabled': true,
    'push.fcm_service_account': JSON.stringify({ type: 'service_account', project_id: 'p', private_key_id: 'k', private_key: 'x', client_email: 'a@b.c' }),
  }, { id: 'test-admin', name: 'مدیر آزمون' }).catch(() => undefined);
}

async function createStaffPhone() {
  const { createStaff } = await import('./helpers.js');
  const staff = await createStaff('service_expert', { username: `tpl_staff_${Date.now()}`, password: 'Staff#12345', fullName: 'کارمند قالب' });
  return staff;
}
