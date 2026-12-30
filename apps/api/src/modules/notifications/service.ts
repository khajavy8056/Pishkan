import { q, run, one, tx, nowIso } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { getBool } from '../settings/service.js';
import { markDelivered } from './delivery.js';
import { sendEventNotificationSms } from '../sms/provider.js';
import type { SmsEvent } from '../sms/templates.js';
import type { EmailTemplateCode } from '../email/templates.js';

export interface NotifyInput {
  title: string;
  body?: string;
  kind?: 'info' | 'success' | 'warning' | 'error';
  link?: string;
  sms?: SmsEvent;
  /** Distinct SMS events associated with the same in-app notification. */
  smsAdditional?: SmsEvent[];
  idempotencyKey?: string;
  /** Also ring the user's subscribed devices (Web Push). */
  push?: boolean;
  /** Also email the person, through the SMTP channel (`modules/email`). The
   * event category's system toggle and the person's own email alarm prefs both
   * apply; a refused send is a ledger row, never a failed business flow. The
   * channel is registered in `delivery.ts` (`CHANNELS`) and the settings group
   * is wired in `settings/definitions.ts` — the three moved as one change, as
   * `tests/notification-egress.test.ts` requires. */
  email?: { template: EmailTemplateCode; variables?: Record<string, string>; category?: 'tickets' | 'cases' | 'payments' | 'security' | 'announcements' };
  /** Stable machine-readable category, independent of localized text. */
  eventType?: string;
  /**
   * 0..1 completion of the thing this notice is about, when it has a natural
   * one (a case walking through its steps). Drawn as a determinate progress bar
   * on the phone's notification — the detail that makes a stage change read as
   * "my case is 60% done" instead of another row of text.
   *
   * Omitted for anything without a meaningful fraction, because a bar that
   * sits at 50% for a message about a reply is a lie the customer will notice.
   */
  progress?: number | null;
  /** Human name of the current step, shown next to the bar. */
  stageLabel?: string;
}

/**
 * Hand the notice to whoever is connected to the live stream right now.
 *
 * Read back from the row instead of being built from the caller's input, so the
 * event a browser or phone receives is exactly what the bell will show later —
 * the two views of the same notice must never be able to disagree about the
 * text, the link or the revision.
 *
 * Never throws: this is a delivery channel, and a closed socket must not fail the
 * business flow that created the notice.
 */
export async function publishLive(userId: string, notificationId: string): Promise<number> {
  try {
    const { liveHub, toLiveEvent } = await import('./delivery.js');
    const row = await one<any>('SELECT * FROM notifications WHERE id = ? AND user_id = ?', [notificationId, userId]);
    if (!row) return 0;
    return liveHub.publish(userId, toLiveEvent(row));
  } catch {
    return 0;
  }
}

/** Persist the in-app notice first; an SMS failure never drops the notice. */
export async function notifyUser(userId: string, input: NotifyInput): Promise<void> {
  const notificationId = id('ntf');
  const eventType = input.eventType ?? input.sms?.eventCode ?? null;
  const params = [notificationId, userId, input.title, input.body ?? null, input.kind ?? 'info', input.link ?? null, nowIso(), input.idempotencyKey ?? null, eventType];
  const inserted = input.idempotencyKey
    ? await run(
      `INSERT INTO notifications (id, user_id, title, body, kind, link, created_at, dedupe_key, event_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(dedupe_key) DO NOTHING`, params,
    )
    : await run(
      `INSERT INTO notifications (id, user_id, title, body, kind, link, created_at, dedupe_key, event_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`, [...params.slice(0, 7), eventType],
    );
  if (!inserted.changes) return;

  // First, the channel that costs nothing and needs no third party: anything
  // connected to the live stream (an open browser tab, a minimised app whose
  // process is still alive) sees it this second. The tray/web-push channels run
  // below for everyone who is not connected.
  await publishLive(userId, notificationId);

  const smsEvents = [...(input.sms ? [input.sms] : []), ...(input.smsAdditional ?? [])];
  if (smsEvents.length && (await getBool('sms.notify_enabled'))) {
    const user = await one<{ mobile: string | null; kind: string; mobile_verified: number }>('SELECT mobile, kind, mobile_verified FROM users WHERE id = ?', [userId]);
    if (user?.mobile && (user.kind === 'customer' || user.mobile_verified)) {
      for (const [index, event] of smsEvents.entries()) {
        const suffix = index === 0 ? 'sms' : `sms:${event.eventCode}`;
        const smsKey = `${input.idempotencyKey ?? notificationId}:${suffix}`;
        await sendEventNotificationSms(user.mobile, event, smsKey).catch(() => undefined);
      }
    }
  }

  // The email channel: same event, one more door to the person's attention.
  // Every gate (system category toggle, the person's own alarm prefs, a present
  // address) lives in the email service; failures stay in its ledger.
  if (input.email) {
    const { sendNotificationEmail } = await import('../email/service.js');
    await sendNotificationEmail(userId, {
      template: input.email.template,
      category: input.email.category,
      variables: { title: input.title, body: input.body ?? '', link: input.link ?? '', ...(input.email.variables ?? {}) },
      idempotencyKey: `${input.idempotencyKey ?? notificationId}:email`,
    }).catch(() => undefined);
  }

  // Device delivery is attempted for every persistent notice, not only the ones
  // flagged `push: true`. That flag predates the native channels and only ever
  // meant "the old Web Push browser bell"; a customer who registered a phone
  // expects every notice in their feed to reach the tray, and a notification that
  // exists in the app but never buzzed is exactly the complaint that started this
  // work.
  //
  // Best-effort and non-blocking with respect to the business flow: a phone that
  // cannot be reached must never fail the transaction that moved a case.
  //
  // One call for every device transport — FCM, APNs, Web Push, and the in-app
  // feed identity of a phone Google cannot reach. The engine owns which devices
  // this person has, what a failure means, and the retry bookkeeping; this
  // function only says *what happened*. Before that, each transport was reached
  // from here directly and each had its own idea of success, which is how the
  // panel could report "sent" and "no device" for the same account.
  try {
    const { dispatchNotification } = await import('./engine/index.js');
    await dispatchNotification(userId, {
      title: input.title,
      body: input.body ?? '',
      link: input.link ?? '',
      tag: (input.idempotencyKey ?? notificationId).slice(0, 120),
      kind: input.kind ?? 'info',
      progress: typeof input.progress === 'number' ? input.progress : null,
      stageLabel: input.stageLabel ?? '',
      // Resolved once, here, and handed to the Web Push adapter only: the browser
      // needs a route (`/app/support/123`), the native tray needs the pointer the
      // app understands (`chat:123`).
      webUrl: await pushTargetUrl(userId, input).catch(() => ''),
    }, { notificationId });
  } catch {
    // Never surfaced: delivery is a channel, not part of the write. The notice
    // row is already stored and the queue job (if it was created) is picked up by
    // the sweeper.
  }

  // The office's own push gateway, when it has one (پوشه، نجوا، چشمک, an ntfy
  // box, a corporate bridge). Same notice, one POST, best-effort: a provider that
  // is down must not delay the case that was just moved.
  {
    const { relayToUsers } = await import('./relay.js');
    await relayToUsers([userId], {
      title: input.title,
      body: (input.body ?? '').slice(0, 500),
      link: input.link ?? '',
      notificationId,
      tag: (input.idempotencyKey ?? notificationId).slice(0, 120),
      kind: input.kind ?? 'info',
    }).catch(() => undefined);
  }

  // Web Push (the office's browser, the customer's PWA) is attempted for every
  // notice too, not only the ones carrying `push: true`. That flag was written
  // when this was a "ring the free queue" feature and was never extended, so a
  // customer reply, a support message and a referral all landed in the bell and
  // nowhere else — which is the whole reason staff say "برای کارمندها
  // نوتیفیکیشن کامل نمی‌آید". A device with no subscription costs one indexed
  // query, and the engine's web-push adapter is already best-effort.
}

/**
 * Where a tapped browser notification goes.
 *
 * The stored `link` is written for the in-app bell and is not always a route:
 * support conversations use the machine pointer `chat:<ticketId>`, and notices
 * raised by scheduled sweeps sometimes carry no link at all. Falling back to
 * `/` — which the old code did for every one of those — is what staff meant by
 * «مقصد نوتیفیکیشن درست نیست؛ می‌رود صفحهٔ اصلی». So the target is resolved
 * from the link when it is a route, from the pointer when it is not, and from
 * the recipient's own panel otherwise, and it is always a place where the thing
 * being announced can actually be acted on.
 */
async function pushTargetUrl(userId: string, input: NotifyInput): Promise<string> {
  const link = String(input.link ?? '');
  const recipient = await one<{ kind: string | null }>('SELECT kind FROM users WHERE id = ?', [userId]).catch(() => null);
  const audience: 'customer' | 'staff' | 'admin' =
    recipient?.kind === 'customer' ? 'customer' : recipient?.kind === 'admin' ? 'admin' : 'staff';
  const home = audience === 'customer' ? '/app' : audience === 'admin' ? '/admin' : '/staff';
  if (link.startsWith('/')) return link;
  if (link.startsWith('chat:')) {
    // The floating support widget opens itself from this query on load.
    return `${home}?chat=${encodeURIComponent(link.slice(5))}`;
  }
  // No usable link: land on the panel section the event type belongs to rather
  // than on a marketing home page the recipient has to navigate out of.
  return panelHomeFor(input.eventType, audience);
}

/**
 * Panel section per audience, for the event types the system knows.
 *
 * A hardcoded string per role would have been the second half of the reported
 * bug: the admin panel has no `/admin/documents` and no `/admin/accounting`, so
 * a link built by prefixing the panel path lands on «۴۰۴». Every value here is a
 * route the web router registers, and
 * `apps/web/tests/notification-routes.test.tsx` asserts exactly that — so a
 * route rename breaks a test instead of quietly breaking a notification.
 */
const PANEL_SECTIONS: Record<string, { customer: string; staff: string; admin: string }> = {
  message: { customer: '/app/messages', staff: '/staff/messages', admin: '/admin/messages' },
  support: { customer: '/app/support', staff: '/staff/support', admin: '/admin/support' },
  request: { customer: '/app/requests', staff: '/staff/requests', admin: '/admin/requests' },
  // Reviewing documents is a staff screen; the admin reaches the same approval
  // from the case list, which is the only place it exists for them.
  document: { customer: '/app/documents', staff: '/staff/documents', admin: '/admin/requests' },
  invoice: { customer: '/app/invoices', staff: '/staff/accounting', admin: '/admin/finance' },
  wallet: { customer: '/app/wallet', staff: '/staff/finance', admin: '/admin/wallet' },
  payroll: { customer: '/app/wallet', staff: '/staff/payroll', admin: '/admin/payroll' },
  referral: { customer: '/app/referrals', staff: '/staff/referrals', admin: '/admin/referrals' },
};

/** Machine `event_type` → which section of the panel owns it. */
const EVENT_SECTION: Record<string, string> = {
  message: 'message',
  support: 'support', ticket: 'support', ticket_message: 'support',
  request: 'request', request_created: 'request', request_status: 'request', request_assigned: 'request', staff_request_status: 'request', request_stage: 'request', document_requested: 'request', assignment: 'request',
  document_status: 'document', document_rejected: 'document', document_approved: 'document', document_submitted: 'document', document_review: 'document',
  invoice_created: 'invoice', payment_status: 'invoice', invoice: 'invoice', payment: 'invoice', settlement: 'invoice', refund: 'invoice',
  wallet: 'wallet', topup: 'wallet',
  monthly: 'payroll', payroll: 'payroll',
  referral: 'referral', discount: 'referral',
};

function panelHomeFor(eventType: string | undefined, audience: 'customer' | 'staff' | 'admin'): string {
  const section = eventType ? EVENT_SECTION[eventType] : undefined;
  const table = section ? PANEL_SECTIONS[section] : undefined;
  if (!table) return audience === 'customer' ? '/app' : audience === 'admin' ? '/admin' : '/staff';
  return table[audience];
}

/** Atomic, idempotent approval aggregation per customer and request. */
export async function notifyDocumentApproval(userId: string, requestId: string, trackingCode: string, eventId: string): Promise<void> {
  const key = `document-approvals:${userId}:${requestId}`;
  const isNew = await tx(async (db) => {
    const now = nowIso();
    const recorded = await db.run(`INSERT INTO notification_aggregation_events (event_id, notification_key, created_at)
      VALUES (?, ?, ?) ON CONFLICT(event_id) DO NOTHING`, [eventId, key, now]);
    if (!recorded.changes) return false;
    await db.run(`INSERT INTO notifications (id, user_id, title, body, kind, link, created_at, dedupe_key, event_type, revision)
      VALUES (?, ?, ?, ?, 'success', ?, ?, ?, 'document_approved', 1)
      ON CONFLICT(dedupe_key) DO UPDATE SET
        body = CAST(notifications.revision + 1 AS TEXT) || ' مدرک از پرونده ' || ? || ' تأیید شد.',
        revision = notifications.revision + 1, created_at = excluded.created_at, read_at = NULL`,
    [id('ntf'), userId, 'مدارک پرونده تأیید شد', `۱ مدرک از پرونده ${trackingCode} تأیید شد.`, `/app/requests/${requestId}`, now, key, trackingCode]);
    return true;
  });
  if (!isNew) return;
  const user = await one<{ mobile: string | null }>('SELECT mobile FROM users WHERE id = ?', [userId]);
  if (user?.mobile) await sendEventNotificationSms(user.mobile, { eventCode: 'document_status', variables: { tracking_code: trackingCode, document_status: 'تأیید شد' } }, `document-review:${eventId}:sms`).catch(() => undefined);
  // The aggregate rewrites one row instead of inserting a new one, so the live
  // publish has to look the row up by its dedupe key.
  const row = await one<{ id: string }>('SELECT id FROM notifications WHERE dedupe_key = ?', [key]);
  if (row) await publishLive(userId, row.id);
}

/**
 * Fan one notice out to a role.
 *
 * `exceptUserIds` skips the people who do not need to be told: always the
 * actor (nobody needs a notice about what they just did) and anyone receiving a
 * more specific notice for the same event, so a manager who owns the case is
 * not sent both a personal and a role copy.
 */
export async function notifyRole(roleCodes: string[], input: NotifyInput, options: { exceptUserIds?: (string | null | undefined)[] } = {}): Promise<void> {
  const placeholders = roleCodes.map(() => '?').join(',');
  const skip = (options.exceptUserIds ?? []).filter(Boolean) as string[];
  const clause = skip.length ? ` AND u.id NOT IN (${skip.map(() => '?').join(',')})` : '';
  const users = await q<{ id: string }>(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code IN (${placeholders}) AND u.status = 'active'${clause}`,
    skip.length ? [...roleCodes, ...skip] : roleCodes,
  );
  for (const user of users) {
    await notifyUser(user.id, {
      ...input,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:${user.id}` : undefined,
    });
  }
}

export async function listNotifications(userId: string, options: { unreadOnly?: boolean; limit?: number } = {}) {
  const limit = Math.min(100, options.limit ?? 30);
  // The sound of each category, resolved once per request rather than per row:
  // the app raises its own tray notification from this feed (a phone with no
  // Firebase token gets nothing else), so without it the office's per-category
  // sound choice would only apply to the push path.
  const { soundsForAudience } = await import('./engine/templates.js');
  const person = await one<{ kind: string }>('SELECT kind FROM users WHERE id = ?', [userId]).catch(() => null);
  const sounds = await soundsForAudience(person?.kind ?? 'staff').catch(() => ({} as Record<string, string>));
  const rows = await q<any>(
    `SELECT * FROM notifications WHERE user_id = ? ${options.unreadOnly ? 'AND read_at IS NULL' : ''}
     ORDER BY created_at DESC LIMIT ?`,
    [userId, limit],
  );
  const unread = await one<{ c: number }>('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL', [userId]);
  return {
    unread: Number(unread?.c ?? 0),
    items: rows.map((r) => ({
      id: r.id, title: r.title, body: r.body, kind: r.kind, link: r.link,
      readAt: r.read_at, createdAt: r.created_at, eventType: r.event_type ?? null, revision: Number(r.revision ?? 1),
      // Empty string = play the app's default; `silent` = this category is muted.
      sound: sounds[String(r.event_type ?? '')] ?? '',
      // A device that already confirmed this notice on another channel (a push it
      // rendered, a browser tab that showed it) needs to be able to tell, or its
      // own poll will raise a second copy of the same event. `readAt` is the wrong
      // signal: it means a person opened it, not that it ever arrived.
    })),
  };
}

export async function markRead(userId: string, notificationId?: string): Promise<void> {
  if (notificationId) {
    await run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?', [nowIso(), notificationId, userId]);
  } else {
    await run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [nowIso(), userId]);
  }
  // Opening the bell is proof the person saw it, and is recorded as a delivery
  // ack: without this, a notice read in-app stays "undelivered" forever and the
  // retry sweeper keeps pushing it, which is how an app ends up buzzing about
  // something the user already read.
  await markDelivered(userId, notificationId ? [notificationId] : await unreadIds(userId), 'poll');
}

/** Ids still unread for this person — the batch form of a "seen" report. */
async function unreadIds(userId: string): Promise<string[]> {
  const rows = await q<{ id: string }>('SELECT id FROM notifications WHERE user_id = ? AND delivered_at IS NULL', [userId]);
  return rows.map((r) => r.id);
}
