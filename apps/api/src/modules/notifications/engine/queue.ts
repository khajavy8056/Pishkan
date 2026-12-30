import { one, q, run, nowIso } from '../../../db/index.js';
import { id } from '../../../lib/crypto.js';
import type { DeliveryState, ProviderName } from './types.js';

/**
 * The durable delivery queue.
 *
 * A notice is a fact; a delivery is a job. The notice row is written inside the
 * business transaction and can never be lost, while this table carries the
 * *attempts*: which device, which provider, how many tries, what the provider
 * said, and when to try again. Without it, a send that failed because Google was
 * unreachable was simply gone — the sweeper could only re-send the notice as a
 * whole, to every device, with no idea which one had already accepted it.
 *
 * Two invariants hold everything else up:
 *
 *  1. `idempotency_key` is unique. Enqueueing the same (notification, device,
 *     provider) twice is a no-op — a retry, a manual resend and the sweeper can
 *     all fire without the customer seeing one notice twice.
 *  2. A job is only claimed by moving it out of `queued`/`failed` with a guard
 *     in the WHERE clause. Two workers can race; only one wins the row.
 */

const BACKOFF_SECONDS = [15, 60, 300, 900, 3600];

export function backoffFor(attempts: number): number {
  const index = Math.min(Math.max(attempts - 1, 0), BACKOFF_SECONDS.length - 1);
  return BACKOFF_SECONDS[index];
}

export interface EnqueueInput {
  notificationId: string;
  userId: string;
  deviceId: string | null;
  provider: ProviderName;
  channel: string;
  priority?: number;
  maxAttempts?: number;
}

/**
 * Queue one delivery.
 *
 * `inserted` is false when this (notification, device, provider) triple is
 * already queued — the caller must then leave it alone, which is what makes a
 * retry, a manual resend and the sweeper safe to run at the same time.
 */
export async function enqueue(input: EnqueueInput): Promise<{ inserted: boolean; id: string }> {
  const now = nowIso();
  const key = `${input.notificationId}|${input.deviceId ?? 'none'}|${input.provider}`;
  const jobId = id('njob');
  const result = await run(
    `INSERT INTO notification_jobs
       (id, notification_id, user_id, device_id, provider, channel, status, priority, attempts, max_attempts, next_attempt_at, created_at, updated_at, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, 0, ?, ?, ?, ?, ?)
     ON CONFLICT(idempotency_key) DO NOTHING`,
    [
      jobId, input.notificationId, input.userId, input.deviceId, input.provider, input.channel,
      input.priority ?? 5, input.maxAttempts ?? 5, now, now, now, key,
    ],
  );
  return { inserted: Number(result.changes ?? 0) > 0, id: jobId };
}

export interface QueuedJob {
  id: string;
  notificationId: string;
  userId: string;
  deviceId: string | null;
  provider: ProviderName;
  channel: string;
  attempts: number;
  maxAttempts: number;
  priority: number;
}

/**
 * Claim up to `limit` jobs that are due.
 *
 * A job left in `processing` by a crashed process is picked up again after a
 * grace period: a queue that only ever moves forward loses work on restart,
 * which is precisely the failure mode the table exists to prevent.
 */
export async function claimDue(limit = 25): Promise<QueuedJob[]> {
  const now = nowIso();
  const stale = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const rows = await q<any>(
    `SELECT * FROM notification_jobs
      WHERE (status IN ('queued', 'failed') AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
         OR (status = 'processing' AND updated_at <= ?)
      ORDER BY priority ASC, created_at ASC
      LIMIT ?`,
    [now, stale, Math.max(1, Math.min(200, limit))],
  ).catch(() => [] as any[]);

  const claimed: QueuedJob[] = [];
  for (const row of rows) {
    // The guard is the lock: whoever flips the status owns the job.
    const moved = await run(
      "UPDATE notification_jobs SET status = 'processing', updated_at = ? WHERE id = ? AND status = ?",
      [nowIso(), row.id, row.status],
    ).catch(() => ({ changes: 0 }));
    if (!Number(moved.changes ?? 0)) continue;
    claimed.push({
      id: String(row.id),
      notificationId: String(row.notification_id),
      userId: String(row.user_id),
      deviceId: row.device_id == null ? null : String(row.device_id),
      provider: String(row.provider) as ProviderName,
      channel: String(row.channel),
      attempts: Number(row.attempts ?? 0),
      maxAttempts: Number(row.max_attempts ?? 5),
      priority: Number(row.priority ?? 5),
    });
  }
  return claimed;
}

/**
 * Record that a notice has been fanned out (or deliberately was not).
 *
 * This is the outbox mark: a notice row without it and without jobs is a notice
 * the process died on, and the sweeper picks it up exactly once.
 */
export async function markEnqueued(notificationId: string): Promise<void> {
  await run('UPDATE notifications SET engine_enqueued_at = ? WHERE id = ? AND engine_enqueued_at IS NULL', [nowIso(), notificationId])
    .catch(() => undefined);
}

/**
 * Notices that were stored but never handed to the engine.
 *
 * Only recent ones: an old notice is history, and re-dispatching it now would
 * ring a phone about a case that closed last week. A notice that had no device
 * carries the mark too, so "no device" is a decision, not a pending job.
 */
export async function orphanNotices(limit = 10): Promise<{ id: string; userId: string }[]> {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const rows = await q<any>(
    `SELECT id, user_id FROM notifications n
      WHERE n.engine_enqueued_at IS NULL AND n.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM notification_jobs j WHERE j.notification_id = n.id)
      ORDER BY n.created_at DESC LIMIT ?`,
    [since, Math.max(1, Math.min(50, limit))],
  ).catch(() => [] as any[]);
  return rows.map((row) => ({ id: String(row.id), userId: String(row.user_id) }));
}

/**
 * Claim the jobs of one notice that are still waiting.
 *
 * The outbox path needs this: `notifyUser` can enqueue inside the business
 * transaction, commit, and then dispatch *the same rows*. Without it the second
 * step would see "already queued" and do nothing, and the notice would sit in the
 * queue until the sweeper's next tick.
 */
export async function claimForNotification(notificationId: string): Promise<QueuedJob[]> {
  const rows = await q<any>(
    "SELECT * FROM notification_jobs WHERE notification_id = ? AND status = 'queued' ORDER BY priority ASC, created_at ASC",
    [notificationId],
  ).catch(() => [] as any[]);
  const claimed: QueuedJob[] = [];
  const now = nowIso();
  for (const row of rows) {
    const moved = await run(
      "UPDATE notification_jobs SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'queued'",
      [now, row.id],
    ).catch(() => ({ changes: 0 }));
    if (!Number(moved.changes ?? 0)) continue;
    claimed.push({
      id: String(row.id),
      notificationId: String(row.notification_id),
      userId: String(row.user_id),
      deviceId: row.device_id == null ? null : String(row.device_id),
      provider: String(row.provider) as ProviderName,
      channel: String(row.channel),
      attempts: Number(row.attempts ?? 0),
      maxAttempts: Number(row.max_attempts ?? 5),
      priority: Number(row.priority ?? 5),
    });
  }
  return claimed;
}

export async function markAccepted(jobId: string): Promise<void> {
  const now = nowIso();
  await run(
    `UPDATE notification_jobs
        SET status = 'provider_accepted', attempts = attempts + 1, accepted_at = ?, updated_at = ?,
            last_error_code = NULL, next_attempt_at = NULL
      WHERE id = ?`,
    [now, now, jobId],
  ).catch(() => undefined);
}

/** Provider refused for now: keep the job, schedule the next attempt. */
export async function markRetry(jobId: string, code: string): Promise<{ attempts: number; exhausted: boolean }> {
  const row = await one<{ attempts: number; max_attempts: number }>(
    'SELECT attempts, max_attempts FROM notification_jobs WHERE id = ?', [jobId],
  ).catch(() => null);
  const attempts = Number(row?.attempts ?? 0) + 1;
  const maxAttempts = Number(row?.max_attempts ?? 5);
  const exhausted = attempts >= maxAttempts;
  const now = nowIso();
  const next = exhausted ? now : new Date(Date.now() + backoffFor(attempts) * 1000).toISOString();
  await run(
    `UPDATE notification_jobs
        SET status = ?, attempts = ?, last_error_code = ?, last_error_at = ?, next_attempt_at = ?, updated_at = ?
      WHERE id = ?`,
    [exhausted ? 'dead' : 'failed', attempts, String(code ?? 'OTHER').slice(0, 40), now, next, now, jobId],
  ).catch(() => undefined);
  return { attempts, exhausted };
}

/** Nothing was attempted (provider disabled, device retired): terminal, not an error. */
export async function markSkipped(jobId: string, reason: string): Promise<void> {
  const now = nowIso();
  await run(
    "UPDATE notification_jobs SET status = 'skipped', last_error_code = ?, last_error_at = ?, updated_at = ?, next_attempt_at = NULL WHERE id = ?",
    [String(reason ?? 'skipped').slice(0, 40), now, now, jobId],
  ).catch(() => undefined);
}

export async function markDead(jobId: string, code: string): Promise<void> {
  const now = nowIso();
  await run(
    "UPDATE notification_jobs SET status = 'dead', last_error_code = ?, last_error_at = ?, updated_at = ?, next_attempt_at = NULL WHERE id = ?",
    [String(code ?? 'OTHER').slice(0, 40), now, now, jobId],
  ).catch(() => undefined);
}

/** Manual resend from the admin panel: put a dead job back in the queue. */
export async function requeue(jobId: string): Promise<boolean> {
  const now = nowIso();
  const result = await run(
    "UPDATE notification_jobs SET status = 'queued', attempts = 0, next_attempt_at = ?, updated_at = ?, last_error_code = NULL WHERE id = ? AND status IN ('dead', 'failed', 'skipped')",
    [now, now, jobId],
  ).catch(() => ({ changes: 0 }));
  return Number(result.changes ?? 0) > 0;
}

export interface QueueStats {
  queued: number;
  processing: number;
  accepted: number;
  failed: number;
  dead: number;
  skipped: number;
  today: number;
}

export async function queueStats(): Promise<QueueStats> {
  const rows = await q<{ status: string; c: number | string }>(
    'SELECT status, COUNT(*) AS c FROM notification_jobs GROUP BY status',
  ).catch(() => []);
  const stats: QueueStats = { queued: 0, processing: 0, accepted: 0, failed: 0, dead: 0, skipped: 0, today: 0 };
  for (const row of rows) {
    const count = Number(row.c ?? 0);
    if (row.status === 'queued') stats.queued = count;
    else if (row.status === 'processing') stats.processing = count;
    else if (row.status === 'provider_accepted') stats.accepted = count;
    else if (row.status === 'failed') stats.failed = count;
    else if (row.status === 'dead') stats.dead = count;
    else if (row.status === 'skipped') stats.skipped = count;
  }
  const today = await one<{ c: number }>(
    'SELECT COUNT(*) AS c FROM notification_jobs WHERE created_at >= ?',
    [new Date(new Date().setHours(0, 0, 0, 0)).toISOString()],
  ).catch(() => null);
  stats.today = Number(today?.c ?? 0);
  return stats;
}

export async function recentJobs(limit = 50, filter: { status?: string; userId?: string } = {}) {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.status) { clauses.push('status = ?'); params.push(filter.status); }
  if (filter.userId) { clauses.push('user_id = ?'); params.push(filter.userId); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(Math.max(1, Math.min(200, limit)));
  return q<any>(
    `SELECT * FROM notification_jobs ${where} ORDER BY created_at DESC LIMIT ?`,
    params,
  ).catch(() => [] as any[]);
}

/** Health of the pipeline: is anything stuck, and is anything giving up? */
export async function queueHealth(): Promise<{ oldestQueuedMinutes: number | null; deadLast24h: number }> {
  const oldest = await one<{ created_at: string | null }>(
    "SELECT created_at FROM notification_jobs WHERE status IN ('queued', 'failed') ORDER BY created_at ASC LIMIT 1",
  ).catch(() => null);
  const dead = await one<{ c: number }>(
    "SELECT COUNT(*) AS c FROM notification_jobs WHERE status = 'dead' AND updated_at >= ?",
    [new Date(Date.now() - 24 * 3600 * 1000).toISOString()],
  ).catch(() => null);
  const oldestQueuedMinutes = oldest?.created_at
    ? Math.max(0, Math.round((Date.now() - new Date(String(oldest.created_at)).getTime()) / 60000))
    : null;
  return { oldestQueuedMinutes, deadLast24h: Number(dead?.c ?? 0) };
}

export async function statusOf(jobId: string): Promise<DeliveryState | null> {
  const row = await one<{ status: string }>('SELECT status FROM notification_jobs WHERE id = ?', [jobId]);
  return (row?.status as DeliveryState) ?? null;
}
