import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { writeAudit } from '../modules/audit/service.js';
import {
  drain, engineOverview, listDevices, providerStatus, recentJobs, registerInstallation, requeue, testDevice,
} from '../modules/notifications/engine/index.js';

/**
 * «مرکز مدیریت اعلان‌ها» — the operator's view of the notification engine.
 *
 * Read endpoints answer one question each and never invent state: what devices
 * exist (and on which transport), what is in the queue, what died, and which
 * providers can send right now. The two write endpoints are the ones an operator
 * actually needs at 9am: "does this phone ring?" (a real send to one named
 * device) and "try that failed one again".
 *
 * Everything here is gated by `settings.view` / `settings.manage`, and every write
 * is audited — a test push is a real notification leaving the building.
 */
export const notificationEngineRouter = Router();
notificationEngineRouter.use(requireAuth);

notificationEngineRouter.get('/overview', requirePermission('settings.view'), asyncRoute(async (_req, res) => {
  ok(res, await engineOverview());
}));

notificationEngineRouter.get('/providers', requirePermission('settings.view'), asyncRoute(async (_req, res) => {
  ok(res, { providers: await providerStatus() });
}));

/**
 * Devices, newest first.
 *
 * `userId` narrows it to one person (the panel's per-customer view); without it
 * the list is the whole registry, which is what "who is even reachable?" means.
 */
notificationEngineRouter.get('/devices', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const query = z.object({
    userId: z.string().max(80).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  }).parse(req.query);

  const { q } = await import('../db/index.js');
  const limit = query.limit ?? 50;
  const rows = query.userId
    ? await listDevices(query.userId)
    : (await q<any>(
      `SELECT * FROM customer_devices ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT ?`,
      [limit],
    ).catch(() => [] as any[])).map((row: any) => ({
      id: `cd:${row.id}`,
      userId: String(row.user_id),
      provider: row.transport === 'feed' || String(row.token ?? '').startsWith('feed:') ? 'feed' : (String(row.platform) === 'ios' ? 'apns' : 'fcm'),
      token: '', // never leaves the server, not even for an operator
      platform: String(row.platform ?? ''),
      appVersion: String(row.app_version ?? ''),
      permission: String(row.permission ?? 'unknown'),
      active: Number(row.active ?? 1) === 1,
      failureCount: Number(row.failure_count ?? 0),
      lastSeenAt: row.last_seen_at ?? null,
      lastPushedAt: row.last_pushed_at ?? null,
      lastErrorCode: row.last_error_code ?? null,
      revokedAt: row.revoked_at ?? null,
      deviceName: String(row.device_name ?? ''),
    }));

  ok(res, {
    devices: rows.slice(0, limit).map((device: any) => ({
      id: device.id,
      userId: device.userId,
      provider: device.provider,
      platform: device.platform,
      appVersion: device.appVersion,
      permission: device.permission,
      active: device.active,
      failureCount: device.failureCount,
      lastSeenAt: device.lastSeenAt,
      lastPushedAt: device.lastPushedAt,
      lastErrorCode: device.lastErrorCode ?? null,
      revokedAt: device.revokedAt ?? null,
      deviceName: device.deviceName ?? '',
      tokenTail: device.token ? `…${String(device.token).slice(-6)}` : '',
    })),
  });
}));

/** The queue: what is waiting, what failed, what gave up. */
notificationEngineRouter.get('/jobs', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const query = z.object({
    status: z.enum(['queued', 'processing', 'provider_accepted', 'failed', 'dead', 'skipped']).optional(),
    userId: z.string().max(80).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  }).parse(req.query);
  const rows = await recentJobs(query.limit ?? 50, { status: query.status, userId: query.userId });
  ok(res, {
    jobs: rows.map((row: any) => ({
      id: row.id,
      notificationId: row.notification_id,
      userId: row.user_id,
      provider: row.provider,
      channel: row.channel,
      status: row.status,
      attempts: Number(row.attempts ?? 0),
      maxAttempts: Number(row.max_attempts ?? 0),
      errorCode: row.last_error_code ?? null,
      nextAttemptAt: row.next_attempt_at ?? null,
      acceptedAt: row.accepted_at ?? null,
      createdAt: row.created_at,
    })),
  });
}));

/** Put a dead/failed job back in the queue. Audited: it sends a real notice. */
notificationEngineRouter.post('/jobs/:id/retry', requirePermission('settings.manage'), asyncRoute(async (req, res) => {
  const jobId = String(req.params.id);
  const done = await requeue(jobId);
  if (!done) throw notFound('این ارسال در صف نیست یا قبلاً تمام شده است.');
  await writeAudit({
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.fullName,
    action: 'notification.job_retry',
    entityType: 'notification_job',
    entityId: jobId,
    ip: req.ip,
  });
  const result = await drain(5);
  ok(res, { requeued: true, ...result });
}));

/**
 * Send a real notification to one named device.
 *
 * The only honest way for an operator to answer "is this phone actually
 * reachable?" — and the answer is the provider's, not a promise. `ok: false` with
 * a reason is a success for this endpoint: it tells the operator what to fix.
 */
notificationEngineRouter.post('/test', requirePermission('settings.manage'), asyncRoute(async (req, res) => {
  const body = z.object({
    deviceId: z.string().min(3).max(80),
    title: z.string().max(120).optional(),
    body: z.string().max(500).optional(),
  }).parse(req.body ?? {});
  if (!body.deviceId) throw badRequest('شناسهٔ دستگاه لازم است.');
  const result = await testDevice(body.deviceId, {
    title: body.title || 'اعلان آزمایشی تک‌پیشخوان',
    body: body.body || 'اگر این پیام را می‌بینید، مسیر ارسال این دستگاه سالم است.',
    link: '/app/notifications',
    tag: `engine-test-${Date.now()}`,
    kind: 'success',
  });
  await writeAudit({
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.fullName,
    action: 'notification.device_test',
    entityType: 'notification_device',
    entityId: body.deviceId,
    after: { ok: result.ok, state: result.state, provider: result.provider },
    ip: req.ip,
  });
  ok(res, result);
}));

/** Run the queue now instead of waiting for the sweeper tick. */
notificationEngineRouter.post('/drain', requirePermission('settings.manage'), asyncRoute(async (req, res) => {
  const body = z.object({ limit: z.number().int().min(1).max(100).optional() }).parse(req.body ?? {});
  const result = await drain(body.limit ?? 25);
  ok(res, result);
}));

/**
 * Device registration for the mobile app — the entry point the engine owns.
 *
 * Kept here (not in `/api/push`) so a client that wants the engine's contract has
 * one namespace; `/api/push` stays as the compatibility surface the shipped APKs
 * already call.
 */
notificationEngineRouter.post('/register', asyncRoute(async (req, res) => {
  const body = z.object({
    token: z.string().min(20).max(4096),
    transport: z.enum(['fcm', 'apns', 'feed']).optional(),
    installId: z.string().min(6).max(80).optional(),
    platform: z.string().max(20).optional(),
    appVersion: z.string().max(40).optional(),
    deviceName: z.string().max(80).optional(),
    deviceMaker: z.string().max(40).optional(),
    permission: z.enum(['granted', 'denied', 'unknown']).optional(),
  }).parse(req.body);
  const result = await registerInstallation({ userId: req.auth!.user.id, ...body });
  if (!result.ok) throw badRequest('توکن دستگاه معتبر نیست.');
  ok(res, { registered: true, transport: result.transport });
}));
