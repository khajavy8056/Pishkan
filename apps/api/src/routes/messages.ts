import { officeScope } from '../lib/scope.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth } from '../http/middleware.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import { created, ok, pagination } from '../http/respond.js';
import { one, q, run, nowIso } from '../db/index.js';
import { id } from '../lib/crypto.js';
import { hasPermission } from '../lib/permissions.js';
import { notifyUser } from '../modules/notifications/service.js';
import { toPersianDigits } from '../lib/text.js';
import { writeAudit } from '../modules/audit/service.js';
import { param } from '../http/params.js';
import {
  requestRef, caseSubject, validateAssignee, canAccessThread,
  messageRows, mapMessage, threadLink, threadWatchers,
  listThreadsForAuth, claimThread, assignThread, setThreadState,
  senderIdentity, normalizeQueueState, queueLabel,
} from '../modules/messages/support.js';
import { listMyMessengerAccounts, listProviderStatuses, beginMessengerLink, disconnectMessengerAccount, testProviderConnection, setupBotProfile } from '../modules/messages/messengers/service.js';
import type { MessengerProvider } from '../modules/messages/messengers/types.js';

export const messagesRouter = Router();
messagesRouter.use(requireAuth);

async function loadThread(threadId: string, req: any) {
  const thread = await one<any>(
    `SELECT t.*, u.full_name AS customer_name, u.avatar_file_id AS customer_avatar_file_id
     FROM threads t LEFT JOIN users u ON u.id = t.customer_id WHERE t.id = ?`,
    [threadId],
  );
  if (!thread) throw notFound('گفت‌وگو یافت نشد.');
  const auth = req.auth;
  const allowed = await canAccessThread(auth, thread);
  if (!allowed) {
    if (auth.user.kind === 'customer') throw notFound('گفت‌وگو یافت نشد.');
    throw forbidden('گفت‌وگو در محدوده مسئولیت شما نیست.');
  }
  return thread;
}

function threadPayload(thread: any, request: any) {
  const qs = normalizeQueueState(thread);
  return {
    id: thread.id,
    scope: thread.scope,
    requestId: thread.request_id,
    subject: thread.subject,
    status: thread.status,
    queueState: qs,
    queueLabel: queueLabel(qs),
    customerId: thread.customer_id,
    customerName: thread.customer_name || thread.visitor_name || 'مهمان',
    customerAvatarFileId: thread.customer_avatar_file_id || null,
    visitorName: thread.visitor_name || null,
    visitorPhone: thread.visitor_phone || null,
    channel: thread.channel || 'web',
    assignedTo: thread.assigned_to,
    assignedName: thread.assigned_name || null,
    assignedAvatarFileId: thread.assigned_avatar_file_id || null,
    assignedJobTitle: thread.assigned_job_title || null,
    acceptedAt: thread.accepted_at || null,
    createdAt: thread.created_at,
    request,
  };
}

async function loadThreadPayload(threadId: string) {
  return one<any>(
    `SELECT t.*, u.full_name AS customer_name, u.avatar_file_id AS customer_avatar_file_id,
            au.full_name AS assigned_name, au.avatar_file_id AS assigned_avatar_file_id,
            sp.position AS assigned_job_title
     FROM threads t
     LEFT JOIN users u ON u.id = t.customer_id
     LEFT JOIN users au ON au.id = t.assigned_to
     LEFT JOIN staff_profiles sp ON sp.user_id = au.id
     WHERE t.id = ?`,
    [threadId],
  );
}

/** Thread list: general conversations and per-request threads are separate. */
messagesRouter.get('/threads', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  const { page, pageSize } = pagination(req, { pageSize: 30 });
  const result = await listThreadsForAuth(auth, {
    page, pageSize,
    scope: typeof req.query.scope === 'string' ? req.query.scope : undefined,
    requestId: typeof req.query.requestId === 'string' ? req.query.requestId : undefined,
    mine: req.query.mine === 'true',
    open: req.query.open === 'true',
    queueState: typeof req.query.queueState === 'string' ? req.query.queueState : undefined,
    q: typeof req.query.q === 'string' ? req.query.q : undefined,
  });
  ok(res, result.rows, { total: result.total, page, pageSize });
}));

messagesRouter.post('/threads', asyncRoute(async (req, res) => {
  const body = z.object({
    subject: z.string().max(200).optional(),
    requestId: z.string().optional(),
    customerId: z.string().optional(),
    message: z.string().min(1).max(4000).optional(),
  }).parse(req.body);

  const auth = req.auth!;
  if (auth.user.kind !== 'customer' && !hasPermission(auth.permissions, 'messages.create')) throw forbidden();

  let caseRef: Record<string, any> | null = null;
  let customerId = auth.user.kind === 'customer' ? auth.user.id : body.customerId;

  if (body.requestId) {
    const target = await one<any>(
      `SELECT r.id, r.customer_id, r.assigned_to, r.tracking_code, s.title AS service_title
       FROM requests r LEFT JOIN services s ON s.id = r.service_id WHERE r.id = ?`,
      [body.requestId],
    );
    if (!target) throw notFound('پرونده یافت نشد.');
    if (auth.user.kind !== 'customer' && !officeScope(auth) && target.assigned_to !== auth.user.id) throw forbidden();
    if (!customerId) customerId = target.customer_id;
    if (target.customer_id !== customerId) throw badRequest('پرونده به این مشتری تعلق ندارد.');
    caseRef = {
      id: target.id, trackingCode: target.tracking_code ?? '', title: target.service_title ?? 'خدمت',
      status: target.status ?? null, customerId: target.customer_id,
    };
    const existing = await one<any>('SELECT * FROM threads WHERE request_id = ? AND customer_id = ?', [target.id, customerId]);
    if (existing) {
      return ok(res, { id: existing.id, existing: true, request: await requestRef(existing.request_id) });
    }
  }

  if (!customerId) throw badRequest('برای ایجاد گفت‌وگو، مشتری یا پرونده را مشخص کنید.');
  const customer = await one('SELECT id FROM users WHERE id = ? AND kind = ? AND status = \'active\'', [customerId, 'customer']);
  if (!customer) throw badRequest('مشتری انتخاب‌شده معتبر یا فعال نیست.');

  if (auth.user.kind !== 'customer' && !officeScope(auth) && !body.requestId) throw forbidden('گفت‌وگو باید به پرونده شما متصل باشد.');
  const threadId = id('thr');
  const ts = nowIso();
  const subject = body.subject ?? (caseRef ? caseSubject(caseRef.trackingCode, caseRef.title) : 'گفت‌وگو با دفتر');
  const creatorIsStaff = auth.user.kind !== 'customer';
  const assignedTo = creatorIsStaff && auth.user.kind === 'staff' ? auth.user.id : null;
  const queueState = assignedTo ? 'in_progress' : 'new';
  const channel = auth.user.kind === 'customer' ? 'web' : 'web';
  await run(
    `INSERT INTO threads (id, scope, request_id, customer_id, subject, status, assigned_to, last_message_at, created_at, queue_state, accepted_by, accepted_at, channel)
     VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
    [threadId, body.requestId ? 'request' : 'general', body.requestId ?? null, customerId,
      subject, assignedTo, ts, ts, queueState, assignedTo, assignedTo ? ts : null, channel],
  );

  if (body.message) {
    const identity = await senderIdentity(auth.user.id);
    await run(
      `INSERT INTO messages (id, thread_id, sender_id, sender_role, body, created_at, sender_name_snapshot, sender_avatar_file_id, sender_job_title, external_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'web')`,
      [id('msg'), threadId, auth.user.id, auth.user.kind, body.message, ts, identity.name, identity.avatarFileId, identity.jobTitle],
    );
  }

  if (creatorIsStaff) {
    await notifyUser(customerId, {
      title: caseRef ? `پیام جدید دربارهٔ پرونده ${toPersianDigits(caseRef.trackingCode)}` : 'پیام جدید از دفتر',
      body: (body.message ?? 'دفتر گفت‌وگویی دربارهٔ پروندهٔ شما آغاز کرده است.').slice(0, 140),
      kind: 'info',
      link: threadLink('customer', threadId),
      eventType: 'message',
      idempotencyKey: `thread-open:${threadId}`,
      sms: { eventCode: 'customer_message', variables: { action: 'برای خواندن پیام وارد بخش پیام‌ها شوید' } },
    }).catch(() => undefined);
  } else if (body.message) {
    const watchers = await threadWatchers({ assigned_to: assignedTo, request_id: body.requestId ?? null });
    for (const watcher of watchers) {
      await notifyUser(watcher.id, {
        title: caseRef ? `پرسش جدید مشتری — پرونده ${toPersianDigits(caseRef.trackingCode)}` : 'پیام جدید مشتری',
        body: String(body.message).slice(0, 140),
        kind: 'info',
        link: threadLink(watcher.kind, threadId),
        eventType: 'message',
        idempotencyKey: `thread-open:${threadId}:${watcher.id}`,
        sms: { eventCode: 'staff_customer_message', variables: { action: 'برای خواندن پیام وارد پنل پیام‌ها شوید' } },
      }).catch(() => undefined);
    }
  }

  created(res, { id: threadId, subject, request: caseRef });
}));

/* Typing presence, in memory. */
const typingPeers = new Map<string, number>();
const TYPING_TTL_MS = 6_000;
function markTyping(threadId: string, userId: string, typing: boolean) {
  const key = `${threadId}:${userId}`;
  if (typing) typingPeers.set(key, Date.now() + TYPING_TTL_MS);
  else typingPeers.delete(key);
}
function anyoneTyping(threadId: string, exceptUserId: string): boolean {
  const now = Date.now();
  for (const [key, until] of typingPeers) {
    if (until < now) { typingPeers.delete(key); continue; }
    const [thread, user] = key.split(':');
    if (thread === threadId && user !== exceptUserId) return true;
  }
  return false;
}

messagesRouter.get('/threads/:id', asyncRoute(async (req, res) => {
  const thread = await loadThread(param(req, 'id'), req);
  const messages = await messageRows(thread.id);
  const mineIsCustomer = req.auth!.user.kind === 'customer';
  await run(
    `UPDATE messages SET read_at = ? WHERE thread_id = ? AND read_at IS NULL AND sender_role <> ?`,
    [nowIso(), thread.id, mineIsCustomer ? 'customer' : 'staff'],
  );
  const full = await loadThreadPayload(thread.id);
  ok(res, {
    thread: threadPayload(full ?? thread, await requestRef(thread.request_id)),
    messages: messages.map(mapMessage),
  });
}));

messagesRouter.get('/threads/:id/sync', asyncRoute(async (req, res) => {
  const thread = await loadThread(param(req, 'id'), req);
  const after = typeof req.query.after === 'string' ? req.query.after.slice(0, 40) : '';
  const mineRole = req.auth!.user.kind === 'customer' ? 'customer' : 'staff';
  const fresh = await messageRows(thread.id, after);
  if (fresh.length) {
    await run(
      `UPDATE messages SET read_at = ? WHERE thread_id = ? AND read_at IS NULL AND sender_role <> ?`,
      [nowIso(), thread.id, mineRole],
    );
  }
  const counterpartRead = await one<{ read_at: string | null }>(
    `SELECT MAX(read_at) AS read_at FROM messages WHERE thread_id = ? AND sender_role = ?`,
    [thread.id, mineRole],
  );
  const full = await loadThreadPayload(thread.id);
  ok(res, {
    messages: fresh.map(mapMessage),
    counterpartReadAt: counterpartRead?.read_at ?? '',
    typing: anyoneTyping(thread.id, req.auth!.user.id),
    status: thread.status,
    queueState: normalizeQueueState(full ?? thread),
    assignedTo: (full ?? thread).assigned_to ?? null,
    assignedName: (full ?? thread).assigned_name ?? null,
  });
}));

messagesRouter.post('/threads/:id/typing', asyncRoute(async (req, res) => {
  const body = z.object({ typing: z.boolean() }).parse(req.body);
  const thread = await loadThread(param(req, 'id'), req);
  markTyping(thread.id, req.auth!.user.id, body.typing === true);
  ok(res, { ok: true });
}));

messagesRouter.post('/threads/:id/messages', asyncRoute(async (req, res) => {
  const body = z.object({
    body: z.string().min(1).max(4000),
    fileId: z.string().optional(),
  }).parse(req.body);
  const thread = await loadThread(param(req, 'id'), req);
  if (thread.status === 'closed') throw badRequest('این گفت‌وگو بسته شده است.');

  // Claim safety: staff cannot reply into a thread assigned to another person.
  if (req.auth!.user.kind !== 'customer' && thread.assigned_to && thread.assigned_to !== req.auth!.user.id) {
    const mgr = req.auth!.user.kind === 'admin' || officeScope(req.auth!);
    if (!mgr) throw badRequest('این گفتگو به همکار دیگری اختصاص یافته است. ابتدا باید به شما ارجاع داده شود.');
  }
  // Auto-claim unassigned thread on first staff reply (atomic).
  if (req.auth!.user.kind !== 'customer' && !thread.assigned_to && thread.status !== 'closed') {
    try {
      await claimThread(thread.id, req.auth!);
      const refreshed = await one<any>('SELECT assigned_to, accepted_by, accepted_at, queue_state FROM threads WHERE id = ?', [thread.id]);
      if (refreshed) Object.assign(thread, refreshed);
    } catch {
      const refreshed = await one<any>('SELECT assigned_to, accepted_by, accepted_at, queue_state FROM threads WHERE id = ?', [thread.id]);
      if (refreshed) {
        Object.assign(thread, refreshed);
        if (thread.assigned_to && thread.assigned_to !== req.auth!.user.id) {
          const mgr = req.auth!.user.kind === 'admin' || officeScope(req.auth!);
          if (!mgr) throw badRequest('این گفتگو هم‌اکنون توسط همکار دیگری پذیرفته شد.');
        }
      }
    }
  }
  if (body.fileId) {
    const file = await one<any>('SELECT owner_id FROM files WHERE id = ?', [body.fileId]);
    if (!file) throw badRequest('فایل پیوست‌شده یافت نشد.');
    if (file.owner_id !== req.auth!.user.id) throw forbidden('فقط فایل بارگذاری‌شده توسط خودتان قابل ارسال است.');
  }

  const messageId = id('msg');
  const ts = nowIso();
  const identity = await senderIdentity(req.auth!.user.id);
  const senderRole = req.auth!.user.kind;
  await run(
    `INSERT INTO messages (id, thread_id, sender_id, sender_role, body, file_id, created_at, sender_name_snapshot, sender_avatar_file_id, sender_job_title, external_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'web')`,
    [messageId, thread.id, req.auth!.user.id, senderRole, body.body, body.fileId ?? null, ts, identity.name, identity.avatarFileId, identity.jobTitle],
  );

  // Queue state transition:
  // - customer/staff reply reopens closed? no (blocked above). 
  // - staff reply => waiting_customer (customer should answer) unless already closed.
  // - customer reply => in_progress if assigned, else new.
  const isStaffReply = senderRole !== 'customer';
  const nextQueue = isStaffReply
    ? 'waiting_customer'
    : (thread.assigned_to ? 'in_progress' : 'new');
  await run(
    `UPDATE threads SET last_message_at = ?, status = 'open', queue_state = ?, last_staff_message_at = CASE WHEN ? = 1 THEN ? ELSE last_staff_message_at END WHERE id = ?`,
    [ts, nextQueue, isStaffReply ? 1 : 0, ts, thread.id],
  );

  const caseRef = await requestRef(thread.request_id);
  const caseSuffix = caseRef ? ` — پرونده ${toPersianDigits(caseRef.trackingCode)}` : '';
  if (req.auth!.user.kind === 'customer') {
    const watchers = await threadWatchers(thread);
    if (watchers.length) {
      for (const watcher of watchers) {
        await notifyUser(watcher.id, {
          title: `پیام جدید مشتری${caseSuffix}`,
          body: body.body.slice(0, 120),
          kind: 'info',
          link: threadLink(watcher.kind, thread.id),
          eventType: 'message',
          idempotencyKey: `message:${messageId}:${watcher.id}`,
          sms: { eventCode: 'staff_customer_message', variables: { action: 'برای خواندن پیام وارد پنل پیام‌ها شوید' } },
        }).catch(() => undefined);
      }
      import('../modules/messages/messengers/service.js').then(({ notifyThreadToMessengers }) =>
        notifyThreadToMessengers(thread.id, { id: messageId, body: body.body, senderRole: 'customer' })
      ).catch(() => undefined);
    } else {
      await notifyUser(req.auth!.user.id, { title: 'پیام ارسال شد', body: 'پیام شما ثبت شد و به‌زودی پاسخ داده می‌شود.', kind: 'success', sms: { eventCode: 'customer_message_sent', variables: { status: 'ثبت شد' } } }).catch(() => undefined);
      import('../modules/messages/messengers/service.js').then(({ notifyThreadToMessengers }) =>
        notifyThreadToMessengers(thread.id, { id: messageId, body: body.body, senderRole: 'customer' })
      ).catch(() => undefined);
    }
  } else {
    await notifyUser(thread.customer_id, {
      title: `پاسخ جدید از دفتر${caseSuffix}`,
      body: body.body.slice(0, 120),
      kind: 'info',
      link: threadLink('customer', thread.id),
      eventType: 'message',
      idempotencyKey: `message:${messageId}:${thread.customer_id}`,
      sms: { eventCode: 'customer_message', variables: { action: 'برای خواندن پیام وارد بخش پیام‌ها شوید' } },
    }).catch(() => undefined);
  }

  created(res, { id: messageId, createdAt: ts });
}));

/** Atomic claim: first staff wins. */
messagesRouter.post('/threads/:id/claim', asyncRoute(async (req, res) => {
  const threadId = param(req, 'id');
  // Access: any staff/admin with messages.view can attempt to claim an open queue thread.
  const thread = await one<any>('SELECT t.*, u.full_name AS customer_name, u.avatar_file_id AS customer_avatar_file_id FROM threads t LEFT JOIN users u ON u.id = t.customer_id WHERE t.id = ?', [threadId]);
  if (!thread) throw notFound('گفت‌وگو یافت نشد.');
  if (req.auth!.user.kind === 'customer') throw forbidden();
  if (!hasPermission(req.auth!.permissions, 'messages.view')) throw forbidden();
  const result = await claimThread(threadId, req.auth!);
  const full = await loadThreadPayload(threadId);
  ok(res, { ...result, thread: full ? threadPayload(full, await requestRef(full.request_id)) : null });
}));

/** Assign/reassign (manager only). */
messagesRouter.post('/threads/:id/assign', asyncRoute(async (req, res) => {
  const body = z.object({ assignedTo: z.string().nullable() }).parse(req.body);
  const threadId = param(req, 'id');
  await loadThread(threadId, req);
  await assignThread(threadId, req.auth!, body.assignedTo);
  const full = await loadThreadPayload(threadId);
  ok(res, { thread: full ? threadPayload(full, await requestRef(full.request_id)) : null });
}));

messagesRouter.patch('/threads/:id', asyncRoute(async (req, res) => {
  const body = z.object({
    status: z.enum(['open', 'closed']).optional(),
    queueState: z.enum(['new', 'in_progress', 'waiting_customer', 'closed']).optional(),
    assignedTo: z.string().nullable().optional(),
    subject: z.string().max(200).optional(),
  }).parse(req.body);
  const thread = await loadThread(param(req, 'id'), req);
  const isStaff = req.auth!.user.kind !== 'customer';
  if (!isStaff && (body.status !== 'closed' || body.assignedTo !== undefined || body.queueState !== undefined || body.subject !== undefined)) throw forbidden();

  if (body.assignedTo !== undefined && !officeScope(req.auth!)) throw forbidden('تغییر مسئول فقط توسط مدیریت مجاز است.');
  if (body.assignedTo !== undefined) await assignThread(thread.id, req.auth!, body.assignedTo);
  if (body.status || body.queueState) await setThreadState(thread.id, req.auth!, { status: body.status, queueState: body.queueState as any });
  if (body.subject !== undefined) {
    await run('UPDATE threads SET subject = ? WHERE id = ?', [body.subject, thread.id]);
  }
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'thread.update',
    entityType: 'thread', entityId: thread.id, after: body, ip: req.ip,
  });
  const full = await loadThreadPayload(thread.id);
  ok(res, { message: 'گفت‌وگو به‌روزرسانی شد.', thread: full ? threadPayload(full, await requestRef(full.request_id)) : null });
}));

messagesRouter.get('/unread-count', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (auth.user.kind === 'customer') {
    const row = await one<{ c: number }>(
      `SELECT COUNT(*) AS c FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE t.customer_id = ? AND m.read_at IS NULL AND m.sender_role <> 'customer'`, [auth.user.id],
    );
    return ok(res, { unread: Number(row?.c ?? 0) });
  }
  if (!hasPermission(auth.permissions, 'messages.view')) throw forbidden();
  const row = await one<{ c: number }>(
    `SELECT COUNT(*) AS c FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.read_at IS NULL AND m.sender_role='customer' AND (?=1 OR t.assigned_to=? OR t.assigned_to IS NULL OR EXISTS(SELECT 1 FROM requests r WHERE r.id=t.request_id AND r.assigned_to=?))`,
    [Number(officeScope(auth)), auth.user.id, auth.user.id],
  );
  ok(res, { unread: Number(row?.c ?? 0) });
}));

/* --------------------------- messenger connections --------------------------- */
const providerSchema = z.enum(['telegram', 'bale', 'rubika']);

messagesRouter.get('/messengers/status', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (!['staff', 'admin'].includes(auth.user.kind)) throw forbidden();
  const [providers, accounts] = await Promise.all([
    listProviderStatuses(),
    listMyMessengerAccounts(auth.user.id),
  ]);
  ok(res, { providers, accounts });
}));

messagesRouter.post('/messengers/:provider/link', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (!['staff', 'admin'].includes(auth.user.kind)) throw forbidden();
  const provider = providerSchema.parse(param(req, 'provider')) as MessengerProvider;
  const result = await beginMessengerLink(auth, provider);
  ok(res, result);
}));

messagesRouter.post('/messengers/:provider/disconnect', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (!['staff', 'admin'].includes(auth.user.kind)) throw forbidden();
  const provider = providerSchema.parse(param(req, 'provider')) as MessengerProvider;
  const result = await disconnectMessengerAccount(auth, provider);
  ok(res, result);
}));

messagesRouter.post('/messengers/:provider/profile', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (!['staff', 'admin'].includes(auth.user.kind)) throw forbidden();
  if (!hasPermission(auth.permissions, 'settings.manage') && auth.user.kind !== 'admin') throw forbidden('فقط مدیر می‌تواند پروفایل ربات را تنظیم کند.');
  const provider = providerSchema.parse(param(req, 'provider')) as MessengerProvider;
  const result = await setupBotProfile(provider);
  ok(res, result);
}));

messagesRouter.post('/messengers/:provider/test', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (!['staff', 'admin'].includes(auth.user.kind)) throw forbidden();
  if (!hasPermission(auth.permissions, 'settings.manage') && auth.user.kind !== 'admin') throw forbidden('فقط مدیر می‌تواند اتصال ربات را تست کند.');
  const provider = providerSchema.parse(param(req, 'provider')) as MessengerProvider;
  const result = await testProviderConnection(provider);
  ok(res, result);
}));
