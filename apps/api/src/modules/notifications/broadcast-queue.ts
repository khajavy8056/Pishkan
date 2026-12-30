import crypto from 'node:crypto';
import { nowIso, one, q, run, tx } from '../../db/index.js';
import { decryptSecret, encryptSecret, randomToken } from '../../lib/crypto.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { dispatchNotification } from './engine/index.js';
import type { BroadcastInput } from './broadcast.js';

// Bounded by tasks, not people: selecting both channels can create two tasks
// per customer. The limit also bounds the single transaction used for snapshot.
const MAX_TASKS = 20_000;
const LEASE_MS = 5 * 60_000;
type Channel = 'web' | 'app';
type Job = {
  request_key: string; actor_id: string; payload_hash: string; payload_cipher: string;
  audience: string; status: string; total: number; web_total: number; app_total: number;
  web_paused: number; app_paused: number; lock_token: string | null; lock_until: string | null;
  created_at: string; updated_at: string;
};
type Task = { user_id: string; channel: Channel };
type Audience = Pick<BroadcastInput, 'audience' | 'web' | 'app'>;

function validateAudience(input: Audience) {
  if (!input.web && !input.app) throw badRequest('حداقل یک کانال را انتخاب کنید.');
  if (input.app && input.audience === 'staff') throw badRequest('اپ فعلی مخصوص مشتریان است؛ برای کارکنان کانال وب را انتخاب کنید.');
}
function clause(audience: Audience['audience']) {
  return audience === 'customers' ? "AND kind = 'customer'" : audience === 'staff' ? "AND kind IN ('staff', 'admin')" : '';
}

export async function previewBroadcastQueue(input: Audience) {
  validateAudience(input);
  const users = await one<{ count: number }>(`SELECT COUNT(*) AS count FROM users WHERE status = 'active' ${clause(input.audience)}`);
  const customers = input.app ? await one<{ count: number }>("SELECT COUNT(*) AS count FROM users WHERE status = 'active' AND kind = 'customer'") : null;
  const web = input.web ? Number(users?.count ?? 0) : 0;
  const app = input.app ? Number(customers?.count ?? 0) : 0;
  return { web, app, total: web + app, maxTasks: MAX_TASKS };
}

async function ownedJob(actorId: string, requestKey: string): Promise<Job> {
  const job = await one<Job>('SELECT * FROM broadcast_push_jobs WHERE request_key = ? AND actor_id = ?', [requestKey, actorId]);
  if (!job) throw notFound('صف اعلان یافت نشد.');
  return job;
}

export async function broadcastQueueDetails(actorId: string, requestKey: string) {
  const job = await ownedJob(actorId, requestKey);
  const counts = await q<{ channel: Channel; status: string; count: number; accepted: number; unconfirmed: number; without_device: number }>(
    `SELECT channel, status, COUNT(*) AS count, SUM(accepted) AS accepted, SUM(unconfirmed) AS unconfirmed,
       SUM(without_device) AS without_device FROM broadcast_push_tasks WHERE request_key = ? GROUP BY channel, status`, [requestKey]);
  const channels = {
    web: { total: Number(job.web_total), paused: Boolean(job.web_paused), pending: 0, sending: 0, done: 0, skipped: 0, unknown: 0, deleted: 0, accepted: 0, unconfirmed: 0, withoutDevice: 0 },
    app: { total: Number(job.app_total), paused: Boolean(job.app_paused), pending: 0, sending: 0, done: 0, skipped: 0, unknown: 0, deleted: 0, accepted: 0, unconfirmed: 0, withoutDevice: 0 },
  };
  for (const row of counts) {
    const target = channels[row.channel];
    if (!target) continue;
    if (row.status === 'pending' || row.status === 'sending' || row.status === 'done' || row.status === 'skipped' || row.status === 'unknown') target[row.status] += Number(row.count);
    target.accepted += Number(row.accepted ?? 0);
    target.unconfirmed += Number(row.unconfirmed ?? 0);
    target.withoutDevice += Number(row.without_device ?? 0);
  }
  for (const channel of Object.values(channels)) channel.deleted = Math.max(0, channel.total - channel.pending - channel.sending - channel.done - channel.skipped - channel.unknown);
  return { requestKey, audience: job.audience, status: job.status, total: Number(job.total), channels, createdAt: job.created_at, updatedAt: job.updated_at };
}

export async function listBroadcastQueue(actorId: string) {
  const jobs = await q<{ request_key: string }>('SELECT request_key FROM broadcast_push_jobs WHERE actor_id = ? ORDER BY created_at DESC LIMIT 20', [actorId]);
  return Promise.all(jobs.map((job) => broadcastQueueDetails(actorId, job.request_key)));
}

export async function createBroadcastQueue(actorId: string, input: BroadcastInput, confirmedTasks: number) {
  validateAudience(input);
  const hash = crypto.createHash('sha256').update(JSON.stringify({ input, confirmedTasks })).digest('hex');
  const existing = await one<Job>('SELECT * FROM broadcast_push_jobs WHERE request_key = ?', [input.requestKey]);
  if (existing) {
    if (existing.actor_id !== actorId || existing.payload_hash !== hash) throw conflict('شناسهٔ درخواست قبلاً استفاده شده است.');
    return { ...await broadcastQueueDetails(actorId, input.requestKey), repeated: true };
  }
  if (!Number.isSafeInteger(confirmedTasks) || confirmedTasks < 1 || confirmedTasks > MAX_TASKS) throw badRequest('تعداد تأییدشدهٔ ارسال خارج از محدوده است.');
  const ciphertext = encryptSecret(JSON.stringify(input));
  const stamp = nowIso();
  await tx(async () => {
    // Share the idempotency namespace with direct sends: a key cannot race
    // across the two endpoints and create two independent broadcasts.
    const claimed = await run(`INSERT INTO broadcast_push_attempts (request_key, actor_id, payload_hash, status, created_at)
      VALUES (?, ?, ?, 'queued', ?) ON CONFLICT(request_key) DO NOTHING`, [input.requestKey, actorId, hash, stamp]);
    if (!claimed.changes) throw conflict('شناسهٔ درخواست قبلاً برای ارسال دیگری استفاده شده است.');
    const inserted = await run(`INSERT INTO broadcast_push_jobs
      (request_key, actor_id, payload_hash, payload_cipher, audience, status, total, web_total, app_total, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'running', 0, 0, 0, ?, ?) ON CONFLICT(request_key) DO NOTHING`,
      [input.requestKey, actorId, hash, ciphertext, input.audience, stamp, stamp]);
    if (!inserted.changes) throw conflict('این شناسه هم‌زمان ثبت شد؛ وضعیت آن را بررسی کنید.');
    const preview = await previewBroadcastQueue(input);
    if (preview.total !== confirmedTasks || preview.total > MAX_TASKS) throw conflict('تعداد مخاطبان تغییر کرده است؛ دوباره پیش‌نمایش و تأیید کنید.');
    let webTotal = 0, appTotal = 0;
    if (input.web) {
      const result = await run(`INSERT INTO broadcast_push_tasks (request_key, user_id, channel, status, updated_at)
        SELECT ?, id, 'web', 'pending', ? FROM users WHERE status = 'active' ${clause(input.audience)} LIMIT ?`, [input.requestKey, stamp, MAX_TASKS + 1]);
      webTotal = result.changes;
    }
    if (input.app) {
      const result = await run(`INSERT INTO broadcast_push_tasks (request_key, user_id, channel, status, updated_at)
        SELECT ?, id, 'app', 'pending', ? FROM users WHERE status = 'active' AND kind = 'customer' LIMIT ?`, [input.requestKey, stamp, MAX_TASKS + 1]);
      appTotal = result.changes;
    }
    const total = webTotal + appTotal;
    if (total !== confirmedTasks || total > MAX_TASKS) throw conflict('تعداد مخاطبان تغییر کرده است؛ دوباره پیش‌نمایش و تأیید کنید.');
    await run('UPDATE broadcast_push_jobs SET total = ?, web_total = ?, app_total = ? WHERE request_key = ?', [total, webTotal, appTotal, input.requestKey]);
  });
  return { ...await broadcastQueueDetails(actorId, input.requestKey), repeated: false };
}

/** A pause/cancel cannot recall a provider request already in flight. Resume
 * operates on pending tasks only; an unknown or completed task is never resent. */
export async function controlBroadcastQueue(actorId: string, requestKey: string, action: 'pause' | 'resume' | 'cancel', channel?: Channel) {
  const job = await ownedJob(actorId, requestKey);
  if (job.status === 'cancelled' || job.status === 'completed') throw conflict('این صف پایان یافته است.');
  if (action === 'cancel') {
    await tx(async () => {
      const changed = await run("UPDATE broadcast_push_jobs SET status = 'cancelled', payload_cipher = '', lock_token = NULL, lock_until = NULL, updated_at = ? WHERE request_key = ? AND actor_id = ? AND status IN ('running', 'paused')", [nowIso(), requestKey, actorId]);
      if (!changed.changes) throw conflict('وضعیت صف تغییر کرده است.');
      // A provider call can still finish, but its fenced outcome is unknowable.
      await run("UPDATE broadcast_push_tasks SET status = 'unknown', updated_at = ? WHERE request_key = ? AND status = 'sending'", [nowIso(), requestKey]);
    });
  } else {
    if (channel !== 'web' && channel !== 'app') throw badRequest('کانال معتبر را انتخاب کنید.');
    if (action === 'resume') {
      const pending = await one<{ count: number }>("SELECT COUNT(*) AS count FROM broadcast_push_tasks WHERE request_key = ? AND channel = ? AND status = 'pending'", [requestKey, channel]);
      if (!Number(pending?.count)) throw conflict('کار در انتظار برای این کانال وجود ندارد؛ ارسال نامشخص دوباره فرستاده نمی‌شود.');
    }
    const column = channel === 'web' ? 'web_paused' : 'app_paused';
    const changed = await run(`UPDATE broadcast_push_jobs SET ${column} = ?, status = 'running', updated_at = ? WHERE request_key = ? AND actor_id = ? AND status IN ('running', 'paused')`, [action === 'pause' ? 1 : 0, nowIso(), requestKey, actorId]);
    if (!changed.changes) throw conflict('وضعیت صف تغییر کرده است.');
  }
  return broadcastQueueDetails(actorId, requestKey);
}

async function settleJob(requestKey: string, token: string) {
  await tx(async () => {
    const locked = await run("UPDATE broadcast_push_jobs SET updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ?", [nowIso(), requestKey, token]);
    if (!locked.changes) return;
    const pending = await one<{ count: number; eligible: number }>(`SELECT COUNT(*) AS count,
      SUM(CASE WHEN (channel = 'web' AND (SELECT web_paused FROM broadcast_push_jobs WHERE request_key = ?) = 0)
                     OR (channel = 'app' AND (SELECT app_paused FROM broadcast_push_jobs WHERE request_key = ?) = 0)
               THEN 1 ELSE 0 END) AS eligible
      FROM broadcast_push_tasks WHERE request_key = ? AND status IN ('pending', 'sending')`, [requestKey, requestKey, requestKey]);
    const remaining = Number(pending?.count ?? 0);
    const status = remaining === 0 ? 'completed' : Number(pending?.eligible ?? 0) === 0 ? 'paused' : 'running';
    await run(`UPDATE broadcast_push_jobs SET status = ?, payload_cipher = CASE WHEN ? = 'completed' THEN '' ELSE payload_cipher END, updated_at = ?
      WHERE request_key = ? AND status = 'running' AND lock_token = ?`, [status, status, nowIso(), requestKey, token]);
  });
}

/** One fenced claim and at most one user/channel task per tick. */
export async function processBroadcastQueueTick() {
  const now = nowIso();
  const job = await one<Job>("SELECT * FROM broadcast_push_jobs WHERE status = 'running' AND (lock_until IS NULL OR lock_until < ?) ORDER BY updated_at, request_key LIMIT 1", [now]);
  if (!job) return;
  const token = randomToken(20), until = new Date(Date.now() + LEASE_MS).toISOString();
  const claim = await run("UPDATE broadcast_push_jobs SET lock_token = ?, lock_until = ? WHERE request_key = ? AND status = 'running' AND (lock_until IS NULL OR lock_until < ?)", [token, until, job.request_key, now]);
  if (!claim.changes) return;
  let task: Task | null = null;
  try {
    // A prior lease may have expired while an external request was in flight.
    // Fence its final write, mark its outcome unknown, and pause only its channel.
    await tx(async () => {
      // Lock the job row while converting and pausing, preventing a new lease
      // from observing an unknown task before the matching pause is committed.
      const locked = await run("UPDATE broadcast_push_jobs SET updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ?", [nowIso(), job.request_key, token]);
      if (!locked.changes) return;
      const interrupted = await q<Task>("SELECT user_id, channel FROM broadcast_push_tasks WHERE request_key = ? AND status = 'sending'", [job.request_key]);
      for (const item of interrupted) {
        await run("UPDATE broadcast_push_tasks SET status = 'unknown', updated_at = ? WHERE request_key = ? AND user_id = ? AND channel = ? AND status = 'sending'", [nowIso(), job.request_key, item.user_id, item.channel]);
        const column = item.channel === 'web' ? 'web_paused' : 'app_paused';
        await run(`UPDATE broadcast_push_jobs SET ${column} = 1, updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ?`, [nowIso(), job.request_key, token]);
      }
    });
    task = await one<Task>(`SELECT user_id, channel FROM broadcast_push_tasks
      WHERE request_key = ? AND status = 'pending' AND ((channel = 'web' AND (SELECT web_paused FROM broadcast_push_jobs WHERE request_key = ?) = 0)
        OR (channel = 'app' AND (SELECT app_paused FROM broadcast_push_jobs WHERE request_key = ?) = 0))
      ORDER BY user_id, channel LIMIT 1`, [job.request_key, job.request_key, job.request_key]);
    if (!task) { await settleJob(job.request_key, token); return; }
    const current = await one<{ kind: string; status: string }>('SELECT kind, status FROM users WHERE id = ?', [task.user_id]);
    if (!current || current.status !== 'active' || (task.channel === 'app' && current.kind !== 'customer') ||
        (job.audience === 'customers' && current.kind !== 'customer') || (job.audience === 'staff' && !['staff', 'admin'].includes(current.kind))) {
      await run("UPDATE broadcast_push_tasks SET status = 'skipped', updated_at = ? WHERE request_key = ? AND user_id = ? AND channel = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM broadcast_push_jobs WHERE request_key = ? AND status = 'running' AND lock_token = ?)", [nowIso(), job.request_key, task.user_id, task.channel, job.request_key, token]);
      await settleJob(job.request_key, token); return;
    }
    const latest = await one<Job>("SELECT * FROM broadcast_push_jobs WHERE request_key = ? AND status = 'running' AND lock_token = ?", [job.request_key, token]);
    const plain = latest?.payload_cipher?.startsWith('v1:') ? decryptSecret(latest.payload_cipher) : '';
    let input: BroadcastInput;
    try { if (!plain) throw new Error(); input = JSON.parse(plain) as BroadcastInput; } catch {
      await run("UPDATE broadcast_push_jobs SET web_paused = 1, app_paused = 1, status = 'paused', updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ?", [nowIso(), job.request_key, token]);
      return;
    }
    const marked = await tx(async () => {
      const column = task!.channel === 'web' ? 'web_paused' : 'app_paused';
      const locked = await run(`UPDATE broadcast_push_jobs SET updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ? AND ${column} = 0`, [nowIso(), job.request_key, token]);
      if (!locked.changes) return false;
      const updated = await run("UPDATE broadcast_push_tasks SET status = 'sending', updated_at = ? WHERE request_key = ? AND user_id = ? AND channel = ? AND status = 'pending'", [nowIso(), job.request_key, task!.user_id, task!.channel]);
      return Boolean(updated.changes);
    });
    if (!marked) return;
    // One send path: the queue only decides *who* and *when*, the engine decides
    // *how*. `only` carries the channel choice, so "web only" never touches a
    // customer's phone.
    const notificationId = `broadcast:${input.requestKey}`;
    const only = task.channel === 'web'
      ? ['webpush' as const]
      : ['fcm' as const, 'apns' as const, 'pushy' as const, 'feed' as const];
    const result = await dispatchNotification(task.user_id, {
      title: input.title,
      body: input.body.slice(0, 500),
      link: task.channel === 'web' ? input.webLink || '/' : input.appLink || '/app',
      webUrl: input.webLink || '/',
      tag: notificationId,
      kind: 'info',
      notificationId,
    }, { notificationId, only, eventKey: 'broadcast' });
    const accepted = result.sent;
    const unconfirmed = result.failed + result.unconfirmed;
    const withoutDevice = result.withoutDevice;
    // A job the engine kept for another attempt is not a decision yet; treating
    // it as settled would let an operator resend a message that already arrived.
    const unknown = result.unknown || Number(result.retried ?? 0) > 0;
    // "The channel is off" pauses the queue instead of burning through every
    // task: an operator who turned push off did not ask for 20 000 failures.
    const notAttempted = Boolean(result.notAttempted) && !unknown;
    const status = notAttempted ? 'pending' : unknown ? 'unknown' : 'done';
    await tx(async () => {
      const locked = await run("UPDATE broadcast_push_jobs SET updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ?", [nowIso(), job.request_key, token]);
      if (!locked.changes) return;
      const changed = await run(`UPDATE broadcast_push_tasks SET status = ?, accepted = ?, unconfirmed = ?, without_device = ?, updated_at = ?
        WHERE request_key = ? AND user_id = ? AND channel = ? AND status = 'sending'`,
        [status, accepted, unconfirmed, withoutDevice, nowIso(), job.request_key, task!.user_id, task!.channel]);
      if (changed.changes && (notAttempted || unknown || unconfirmed)) {
        const column = task!.channel === 'web' ? 'web_paused' : 'app_paused';
        await run(`UPDATE broadcast_push_jobs SET ${column} = 1, updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ?`, [nowIso(), job.request_key, token]);
      }
    });
    await settleJob(job.request_key, token);
  } catch {
    // Fail closed, including errors before a provider call, to avoid repeatedly
    // selecting a broken job and starving the rest of the queue. Never log the
    // exception: providers can include credentials or message content in it.
    await tx(async () => {
      const locked = await run("UPDATE broadcast_push_jobs SET updated_at = ? WHERE request_key = ? AND status = 'running' AND lock_token = ?", [nowIso(), job.request_key, token]);
      if (!locked.changes) return;
      const sending = await q<Task>("SELECT user_id, channel FROM broadcast_push_tasks WHERE request_key = ? AND status = 'sending'", [job.request_key]);
      await run("UPDATE broadcast_push_tasks SET status = 'unknown', updated_at = ? WHERE request_key = ? AND status = 'sending'", [nowIso(), job.request_key]);
      if (sending.length) {
        for (const item of sending) {
          const column = item.channel === 'web' ? 'web_paused' : 'app_paused';
          await run(`UPDATE broadcast_push_jobs SET ${column} = 1 WHERE request_key = ? AND lock_token = ?`, [job.request_key, token]);
        }
      } else {
        await run("UPDATE broadcast_push_jobs SET web_paused = 1, app_paused = 1 WHERE request_key = ? AND lock_token = ?", [job.request_key, token]);
      }
    }).catch(() => undefined);
    await settleJob(job.request_key, token).catch(() => undefined);
  } finally {
    await run('UPDATE broadcast_push_jobs SET lock_token = NULL, lock_until = NULL WHERE request_key = ? AND lock_token = ?', [job.request_key, token]).catch(() => undefined);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
/** A restored database can contain tasks that actually ran after its snapshot.
 * Never resume a pre-existing running job automatically on service startup.
 * Fence any old worker, mark in-flight tasks unknown and require operator review. */
export async function pauseBroadcastQueuesOnStartup() {
  await tx(async () => {
    await run("UPDATE broadcast_push_jobs SET status = 'paused', web_paused = 1, app_paused = 1, lock_token = NULL, lock_until = NULL, updated_at = ? WHERE status IN ('running', 'paused')", [nowIso()]);
    await run(`UPDATE broadcast_push_tasks SET status = 'unknown', updated_at = ? WHERE status = 'sending' AND EXISTS
      (SELECT 1 FROM broadcast_push_jobs WHERE broadcast_push_jobs.request_key = broadcast_push_tasks.request_key AND broadcast_push_jobs.status = 'paused')`, [nowIso()]);
  });
}
export async function startBroadcastQueueWorker() {
  if (timer) return;
  await pauseBroadcastQueuesOnStartup();
  if (timer) return;
  timer = setInterval(() => { if (busy) return; busy = true; void processBroadcastQueueTick().finally(() => { busy = false; }).catch(() => undefined); }, 1000);
  timer.unref();
}
export function stopBroadcastQueueWorker() { if (timer) clearInterval(timer); timer = null; }
