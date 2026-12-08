import crypto from 'node:crypto';
import { nowIso, one, q, run } from '../../db/index.js';
import { badRequest, conflict } from '../../http/errors.js';
import { sendPushToUsers } from './push.js';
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
export async function sendBroadcastPush(actorId: string, input: BroadcastInput) {
  if (!input.web && !input.app) throw badRequest('حداقل یک کانال را انتخاب کنید.');
  if (input.app && input.audience === 'staff') throw badRequest('اپ فعلی مخصوص مشتریان است؛ برای کارکنان کانال وب را انتخاب کنید.');
  const clause = input.audience === 'customers' ? "AND kind = 'customer'" : input.audience === 'staff' ? "AND kind IN ('staff','admin')" : '';
  const users = await q<{ id: string; kind: string }>(`SELECT id, kind FROM users WHERE status = 'active' ${clause} ORDER BY id LIMIT ?`, [MAX_USERS + 1]);
  if (users.length > MAX_USERS) throw badRequest('این ارسال مستقیم حداکثر ۱۰۰ حساب فعال را پوشش می‌دهد؛ صف ارسال همگانی بزرگ هنوز آماده نیست.');
  if (!users.length) throw badRequest('حساب فعال در گروه انتخاب‌شده وجود ندارد.');
  const hash = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const inserted = await run(`INSERT INTO broadcast_push_attempts (request_key, actor_id, payload_hash, status, created_at)
    VALUES (?, ?, ?, 'sending', ?) ON CONFLICT(request_key) DO NOTHING`, [input.requestKey, actorId, hash, nowIso()]);
  if (!inserted.changes) {
    const previous = await one<{ actor_id: string; payload_hash: string; status: string; result_json: string | null }>(
      'SELECT actor_id, payload_hash, status, result_json FROM broadcast_push_attempts WHERE request_key = ?', [input.requestKey],
    );
    if (!previous || previous.actor_id !== actorId || previous.payload_hash !== hash) throw conflict('شناسهٔ درخواست قبلاً استفاده شده است.');
    if (previous.status !== 'completed') throw conflict('نتیجهٔ ارسال قبلی نامشخص است؛ برای جلوگیری از ارسال تکراری خودکار تکرار نمی‌شود.');
    return { ...JSON.parse(previous.result_json!), repeated: true };
  }
  const result = {
    users: users.length,
    web: { selected: input.web, accepted: 0 },
    app: { selected: input.app, accepted: 0, failed: 0, withoutDevice: 0, skipped: '' },
    repeated: false,
  };
  // Any exception leaves the claim at 'sending': a provider might already have
  // accepted a request, so never repeat this key after an ambiguous failure.
  if (input.web) {
    const web = await sendPushToUsers(users.map((user) => user.id), {
      title: input.title, body: input.body.slice(0, 180), url: input.webLink || '/', tag: `broadcast:${input.requestKey}`,
    });
    result.web.accepted = web.sent;
  }
  if (input.app) {
    const appUsers = users.filter((user) => user.kind === 'customer').map((user) => user.id);
    const app = await pushToUsers(appUsers, {
      title: input.title, body: input.body.slice(0, 500), link: input.appLink || '/app',
      tag: `broadcast:${input.requestKey}`, kind: 'info',
    });
    Object.assign(result.app, { accepted: app.sent, failed: app.failed, withoutDevice: app.withoutDevice, skipped: app.skipped });
  }
  await run("UPDATE broadcast_push_attempts SET status = 'completed', result_json = ? WHERE request_key = ?", [JSON.stringify(result), input.requestKey]);
  return result;
}
