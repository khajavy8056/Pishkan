import crypto from 'node:crypto';
import { nowIso, one, q, run } from '../../db/index.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { sendPushToUsersDetailed } from './push.js';
import { pushToUsers } from './fcm.js';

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
  if (input.web) {
    try {
      const web = await sendPushToUsersDetailed(users.map((user) => user.id), {
        title: input.title, body: input.body.slice(0, 180), url: input.webLink || '/', tag: `broadcast:${input.requestKey}`,
      });
      Object.assign(result.web, { accepted: web.sent, unconfirmed: web.unconfirmed, skipped: web.skipped, unknown: web.unknown });
    } catch { result.web.unknown = true; }
  }
  if (input.app) {
    try {
      const appUsers = users.filter((user) => user.kind === 'customer').map((user) => user.id);
      const app = await pushToUsers(appUsers, {
        title: input.title, body: input.body.slice(0, 500), link: input.appLink || '/app',
        tag: `broadcast:${input.requestKey}`, kind: 'info',
      });
      Object.assign(result.app, { accepted: app.sent, failed: app.failed, withoutDevice: app.withoutDevice, skipped: app.skipped });
    } catch { result.app.unknown = true; }
  }
  await run("UPDATE broadcast_push_attempts SET status = 'completed', result_json = ? WHERE request_key = ?", [JSON.stringify(result), input.requestKey]);
  return result;
}
