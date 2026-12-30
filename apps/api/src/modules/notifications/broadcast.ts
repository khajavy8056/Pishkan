import crypto from 'node:crypto';
import { nowIso, one, q, run } from '../../db/index.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { dispatchNotification } from './engine/index.js';

/** A small, synchronous push-only operation. It intentionally does not create
 * inbox rows: inbox/live/retry are shared across web and mobile and would leak a
 * web-only notice to app users (and vice versa). Acceptance is not delivery. */
export type BroadcastInput = {
  requestKey: string;
  title: string;
  body: string;
  audience: 'customers' | 'staff' | 'all';
  web: boolean;
  app: boolean;
  webLink: string;
  appLink: string;
};

const MAX_USERS = 100;

/**
 * Send one broadcast channel to a list of people through the engine.
 *
 * The notice id is derived from the request key so a replay, a retry or the
 * sweeper all converge on the same job (`<notice>|<device>|<provider>`), which is
 * what stops a repeated request from producing a second tray entry.
 */
async function sendToUsers(
  userIds: string[],
  input: BroadcastInput,
  only: ('fcm' | 'apns' | 'webpush' | 'pushy' | 'feed')[],
) {
  const totals: { sent: number; failed: number; unconfirmed: number; withoutDevice: number; skipped: string; unknown: boolean; retried: number } =
    { sent: 0, failed: 0, unconfirmed: 0, withoutDevice: 0, skipped: '', unknown: false, retried: 0 };
  for (const userId of userIds) {
    const notificationId = `broadcast:${input.requestKey}`;
    const summary = await dispatchNotification(userId, {
      title: input.title,
      body: input.body.slice(0, 500),
      link: only.includes('webpush') ? input.webLink || '/' : input.appLink || '/app',
      webUrl: input.webLink || '/',
      tag: notificationId,
      kind: 'info',
      notificationId,
    }, { notificationId, only, eventKey: 'broadcast' });
    totals.sent += summary.sent;
    totals.failed += summary.failed;
    totals.unconfirmed += summary.unconfirmed;
    totals.withoutDevice += summary.withoutDevice;
    if (!totals.skipped && summary.skipped) totals.skipped = summary.skipped;
    if (summary.unknown) totals.unknown = true;
    totals.retried += Number(summary.retried ?? 0);
  }
  return totals;
}
type Attempt = { actor_id: string; payload_hash: string; status: string; result_json: string | null };

async function existingAttempt(requestKey: string): Promise<Attempt | null> {
  return one<Attempt>('SELECT actor_id, payload_hash, status, result_json FROM broadcast_push_attempts WHERE request_key = ?', [requestKey]);
}

function repeatResult(previous: Attempt | null, actorId: string, hash: string) {
  if (!previous || previous.actor_id !== actorId || previous.payload_hash !== hash) throw conflict('شناسهٔ درخواست قبلاً استفاده شده است.');
  if (previous.status !== 'completed' || !previous.result_json) throw conflict('نتیجهٔ ارسال قبلی نامشخص است؛ برای جلوگیری از ارسال تکراری خودکار تکرار نمی‌شود.');
  return { ...JSON.parse(previous.result_json), repeated: true };
}

/** A status lookup never starts or retries a send and only returns the actor's own attempt. */
export async function broadcastPushStatus(actorId: string, requestKey: string) {
  const attempt = await existingAttempt(requestKey);
  if (!attempt || attempt.actor_id !== actorId) throw notFound('درخواست اعلان یافت نشد.');
  if (attempt.status !== 'completed' || !attempt.result_json) return { status: 'unknown', result: null };
  return { status: 'completed', result: JSON.parse(attempt.result_json) };
}

export async function sendBroadcastPush(actorId: string, input: BroadcastInput) {
  if (!input.web && !input.app) throw badRequest('حداقل یک کانال را انتخاب کنید.');
  if (input.app && input.audience === 'staff') throw badRequest('اپ فعلی مخصوص مشتریان است؛ برای کارکنان کانال وب را انتخاب کنید.');
  const hash = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const previous = await existingAttempt(input.requestKey);
  // Replays must not depend on today's audience: it can change after the first
  // send, including becoming empty or exceeding the current direct-send cap.
  if (previous) return repeatResult(previous, actorId, hash);
  const clause = input.audience === 'customers' ? "AND kind = 'customer'" : input.audience === 'staff' ? "AND kind IN ('staff','admin')" : '';
  const users = await q<{ id: string; kind: string }>(`SELECT id, kind FROM users WHERE status = 'active' ${clause} ORDER BY id LIMIT ?`, [MAX_USERS + 1]);
  if (users.length > MAX_USERS) throw badRequest('این ارسال مستقیم حداکثر ۱۰۰ حساب فعال را پوشش می‌دهد؛ صف ارسال همگانی بزرگ هنوز آماده نیست.');
  if (!users.length) throw badRequest('حساب فعال در گروه انتخاب‌شده وجود ندارد.');
  const inserted = await run(`INSERT INTO broadcast_push_attempts (request_key, actor_id, payload_hash, status, created_at)
    VALUES (?, ?, ?, 'sending', ?) ON CONFLICT(request_key) DO NOTHING`, [input.requestKey, actorId, hash, nowIso()]);
  if (!inserted.changes) return repeatResult(await existingAttempt(input.requestKey), actorId, hash);
  const result = {
    users: users.length,
    web: { selected: input.web, accepted: 0, unconfirmed: 0, skipped: '', unknown: false },
    app: { selected: input.app, accepted: 0, failed: 0, withoutDevice: 0, skipped: '', unknown: false },
    repeated: false,
  };
  // Each selected channel is attempted independently. Exceptions may follow a
  // partial provider acceptance: report unknown, never retry this request key.
  // A crash or failed final DB write leaves the durable claim at 'sending'.
  // Both channels go through the central engine — there is no second send path.
  // "Web" and "app" are a provider filter, not a different queue: the engine
  // still owns the durable job, the retry, and the acceptance semantics.
  if (input.web) {
    try {
      const web = await sendToUsers(users.map((user) => user.id), input, ['webpush']);
      Object.assign(result.web, {
        accepted: web.sent,
        unconfirmed: web.failed + web.unconfirmed,
        skipped: web.skipped,
        // A message the engine left queued may already be on its way; calling it
        // "failed" would invite a manual resend that arrives twice.
        unknown: web.unknown || Number(web.retried ?? 0) > 0,
      });
    } catch { result.web.unknown = true; }
  }
  if (input.app) {
    try {
      const appUsers = users.filter((user) => user.kind === 'customer').map((user) => user.id);
      const app = await sendToUsers(appUsers, input, ['fcm', 'apns', 'pushy', 'feed']);
      Object.assign(result.app, {
        accepted: app.sent,
        failed: app.failed + app.unconfirmed,
        withoutDevice: app.withoutDevice,
        skipped: app.skipped,
        unknown: app.unknown || Number(app.retried ?? 0) > 0,
      });
    } catch { result.app.unknown = true; }
  }
  await run("UPDATE broadcast_push_attempts SET status = 'completed', result_json = ? WHERE request_key = ?", [JSON.stringify(result), input.requestKey]);
  return result;
}
