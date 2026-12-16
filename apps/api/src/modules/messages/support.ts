import { randomBytes } from 'node:crypto';
import { one, q, run, tx, nowIso } from '../../db/index.js';
import { id, hashToken, verifyToken, encryptSecret, decryptSecret } from '../../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../../http/errors.js';
import { hasPermission } from '../../lib/permissions.js';
import { toPersianDigits } from '../../lib/text.js';
import { writeAudit } from '../audit/service.js';
import { notifyUser } from '../notifications/service.js';
import { getSecret, getBool, getString } from '../settings/service.js';

export type QueueState = 'new' | 'in_progress' | 'waiting_customer' | 'closed';

export function normalizeQueueState(row: any): QueueState {
  if (row.status === 'closed' || row.queue_state === 'closed') return 'closed';
  if (row.queue_state === 'waiting_customer') return 'waiting_customer';
  if (row.queue_state === 'in_progress' || row.assigned_to) return 'in_progress';
  return 'new';
}

export function queueLabel(state: QueueState): string {
  switch (state) {
    case 'new': return 'جدید / بدون مسئول';
    case 'in_progress': return 'در حال پاسخ‌گویی';
    case 'waiting_customer': return 'منتظر پاسخ مشتری';
    case 'closed': return 'بسته‌شده';
  }
}

export async function requestRef(requestId: string | null): Promise<Record<string, any> | null> {
  if (!requestId) return null;
  const row = await one<any>(
    `SELECT r.id, r.tracking_code, r.status, r.customer_id, s.title AS service_title
     FROM requests r LEFT JOIN services s ON s.id = r.service_id WHERE r.id = ?`,
    [requestId],
  );
  if (!row) return null;
  return { id: row.id, trackingCode: row.tracking_code, title: row.service_title ?? 'خدمت', status: row.status, customerId: row.customer_id };
}

export function caseSubject(trackingCode: string, serviceTitle: string): string {
  return `پرونده ${toPersianDigits(trackingCode)} — ${serviceTitle}`;
}

export async function validateAssignee(userId: string | null) {
  if (userId === null) return;
  const user = await one<any>(
    `SELECT u.kind, u.status, r.permissions FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ?`, [userId],
  );
  let permissions: string[] | '*' = [];
  try { permissions = user?.permissions === '*' ? '*' : JSON.parse(user?.permissions ?? '[]'); } catch { permissions = []; }
  if (!user || !['staff', 'admin'].includes(user.kind) || user.status !== 'active' || !hasPermission(permissions, 'messages.view')) {
    throw badRequest('مسئول گفت‌وگو باید کارمند فعال و دارای دسترسی پیام‌ها باشد.');
  }
}

export function isOffice(user: any): boolean {
  return user && ['staff', 'admin'].includes(user.kind);
}

export function officeScope(auth: any): boolean {
  // Recreate the existing officeScope behavior by importing would be better, but to avoid circular deps
  // we keep a minimal check; the route already has officeScope imported.
  return auth?.user?.kind === 'admin' || hasPermission(auth?.permissions, 'messages.manage') || hasPermission(auth?.permissions, 'admin.*');
}

export async function canAccessThread(auth: any, thread: any): Promise<boolean> {
  if (auth.user.kind === 'customer') return thread.customer_id === auth.user.id;
  if (!hasPermission(auth.permissions, 'messages.view')) return false;
  // admin/supervisor or assigned/owner
  const scopeAll = hasPermission(auth.permissions, 'messages.manage') || auth.user.kind === 'admin';
  if (scopeAll) return true;
  if (thread.assigned_to === auth.user.id) return true;
  if (thread.request_id) {
    const r = await one('SELECT id FROM requests WHERE id=? AND assigned_to=?', [thread.request_id, auth.user.id]);
    if (r) return true;
  }
  // unassigned queue visible to support staff (so they can claim)
  if (!thread.assigned_to && normalizeQueueState(thread) !== 'closed') return true;
  return false;
}

export async function loadThreadForAuth(threadId: string, auth: any) {
  const thread = await one<any>(
    `SELECT t.*, u.full_name AS customer_name, u.avatar_file_id AS customer_avatar_file_id
     FROM threads t LEFT JOIN users u ON u.id = t.customer_id WHERE t.id = ?`,
    [threadId],
  );
  if (!thread) throw notFound('گفت‌وگو یافت نشد.');
  const allowed = await canAccessThread(auth, thread);
  if (!allowed) {
    if (auth.user.kind === 'customer') throw notFound('گفت‌وگو یافت نشد.');
    throw forbidden('گفت‌وگو در محدوده مسئولیت شما نیست.');
  }
  return thread;
}

export function threadLink(kind: string, threadId: string) {
  if (kind === 'customer') return `/app/messages/${threadId}`;
  if (kind === 'admin') return `/admin/messages/${threadId}`;
  return `/staff/messages/${threadId}`;
}

export async function threadWatchers(thread: any) {
  const watchers = new Map<string, { id: string; kind: string }>();
  if (thread.assigned_to) {
    const assignee = await one<any>('SELECT id, kind, status FROM users WHERE id = ?', [thread.assigned_to]);
    if (assignee && ['staff', 'admin'].includes(assignee.kind) && assignee.status === 'active') watchers.set(assignee.id, { id: assignee.id, kind: assignee.kind });
  }
  const managers = await q<any>(
    `SELECT u.id, u.kind FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.code IN ('super_admin','manager') AND u.status = 'active'`,
  );
  for (const row of managers) watchers.set(row.id, { id: row.id, kind: row.kind });
  return [...watchers.values()];
}

export async function senderIdentity(userId: string | null) {
  if (!userId) return { name: 'سیستم', avatarFileId: null as string | null, jobTitle: null as string | null };
  const row = await one<any>(
    `SELECT u.full_name, u.avatar_file_id, sp.position AS job_title
     FROM users u LEFT JOIN staff_profiles sp ON sp.user_id = u.id
     WHERE u.id = ?`, [userId]);
  if (!row) return { name: 'کاربر', avatarFileId: null, jobTitle: null };
  return { name: row.full_name || 'کاربر', avatarFileId: row.avatar_file_id ?? null, jobTitle: row.job_title ?? null };
}

export function mapMessage(m: any) {
  return {
    id: m.id,
    body: m.body,
    senderId: m.sender_id,
    senderRole: m.sender_role,
    senderName: m.sender_name_snapshot || m.sender_name || 'کاربر',
    senderAvatarFileId: m.sender_avatar_file_id || m.sender_avatar_file_id_live || null,
    senderJobTitle: m.sender_job_title || m.sender_job_title_live || null,
    fileId: m.file_id,
    createdAt: m.created_at,
    readAt: m.read_at,
    externalSource: m.external_source || null,
    file: m.file_id ? {
      id: m.file_id,
      name: m.file_name ?? 'پیوست',
      mime: m.file_mime ?? null,
      size: m.file_size === null || m.file_size === undefined ? null : Number(m.file_size),
      processingStatus: m.file_processing_status ?? null,
    } : null,
  };
}

export async function messageRows(threadId: string, after = '') {
  return q<any>(
    `SELECT m.*, u.full_name AS sender_name, u.avatar_file_id AS sender_avatar_file_id_live,
            sp.position AS sender_job_title_live,
            f.name AS file_name, f.mime AS file_mime, f.size AS file_size,
            f.processing_status AS file_processing_status
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       LEFT JOIN staff_profiles sp ON sp.user_id = u.id
       LEFT JOIN files f ON f.id = m.file_id
      WHERE m.thread_id = ? ${after ? 'AND m.created_at > ?' : ''}
      ORDER BY m.created_at ASC LIMIT ${after ? 200 : 500}`,
    after ? [threadId, after] : [threadId],
  );
}

export async function listThreadsForAuth(auth: any, opts: { page: number; pageSize: number; scope?: string; requestId?: string; mine?: boolean; open?: boolean; queueState?: string; q?: string; }) {
  const where: string[] = [];
  const args: any[] = [];
  if (auth.user.kind === 'customer') {
    where.push('t.customer_id = ?');
    args.push(auth.user.id);
  } else {
    if (!hasPermission(auth.permissions, 'messages.view')) throw forbidden();
    const scopeAll = hasPermission(auth.permissions, 'messages.manage') || auth.user.kind === 'admin';
    if (!scopeAll || opts.mine) {
      where.push('(t.assigned_to = ? OR (t.assigned_to IS NULL AND t.status = \'open\') OR EXISTS(SELECT 1 FROM requests r WHERE r.id=t.request_id AND r.assigned_to=?))');
      args.push(auth.user.id, auth.user.id);
    }
  }
  if (opts.scope) { where.push('t.scope = ?'); args.push(opts.scope); }
  if (opts.requestId) { where.push('t.request_id = ?'); args.push(opts.requestId); }
  if (opts.open) where.push(`t.status = 'open'`);
  if (opts.queueState) { where.push('t.queue_state = ?'); args.push(opts.queueState); }
  if (opts.q) {
    where.push('(t.subject LIKE ? OR u.full_name LIKE ? OR t.visitor_name LIKE ? OR t.visitor_phone LIKE ?)');
    const like = `%${opts.q}%`;
    args.push(like, like, like, like);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await one<{ c: number }>(`SELECT COUNT(*) AS c FROM threads t LEFT JOIN users u ON u.id=t.customer_id ${clause}`, args);
  const rows = await q<any>(
    `SELECT t.*, u.full_name AS customer_name, u.avatar_file_id AS customer_avatar_file_id, u.mobile AS customer_mobile,
            au.full_name AS assigned_name, au.avatar_file_id AS assigned_avatar_file_id,
            sp.position AS assigned_job_title,
            r.tracking_code AS request_tracking_code, s.title AS request_service_title,
            r.status AS request_status,
            (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.read_at IS NULL
              AND m.sender_role IN ('customer')) AS unread_from_customer,
            (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.read_at IS NULL
              AND m.sender_role IN ('staff','admin','system')) AS unread_from_staff,
            (SELECT body FROM messages m WHERE m.thread_id = t.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
     FROM threads t
     LEFT JOIN users u ON u.id = t.customer_id
     LEFT JOIN users au ON au.id = t.assigned_to
     LEFT JOIN staff_profiles sp ON sp.user_id = au.id
     LEFT JOIN requests r ON r.id = t.request_id
     LEFT JOIN services s ON s.id = r.service_id
     ${clause} ORDER BY COALESCE(t.last_message_at, t.created_at) DESC LIMIT ? OFFSET ?`,
    [...args, opts.pageSize, (opts.page - 1) * opts.pageSize],
  );
  return {
    total: Number(total?.c ?? 0),
    rows: rows.map((r) => {
      const qs = normalizeQueueState(r);
      return {
        id: r.id,
        scope: r.scope,
        requestId: r.request_id,
        customerId: r.customer_id,
        customerName: r.customer_name || r.visitor_name || 'مهمان',
        customerAvatarFileId: r.customer_avatar_file_id || null,
        visitorName: r.visitor_name || null,
        visitorPhone: r.visitor_phone || null,
        channel: r.channel || 'web',
        subject: r.subject,
        status: r.status,
        queueState: qs,
        queueLabel: queueLabel(qs),
        assignedTo: r.assigned_to,
        assignedName: r.assigned_name || null,
        assignedAvatarFileId: r.assigned_avatar_file_id || null,
        assignedJobTitle: r.assigned_job_title || null,
        acceptedAt: r.accepted_at || null,
        lastMessage: r.last_message,
        lastMessageAt: r.last_message_at,
        unread: auth.user.kind === 'customer' ? Number(r.unread_from_staff) : Number(r.unread_from_customer),
        createdAt: r.created_at,
        request: r.request_id ? {
          id: r.request_id,
          trackingCode: r.request_tracking_code ?? '',
          title: r.request_service_title ?? 'خدمت',
          status: r.request_status ?? null,
          customerId: r.customer_id,
        } : null,
      };
    }),
  };
}

export async function claimThread(threadId: string, auth: any) {
  if (auth.user.kind === 'customer') throw forbidden();
  if (!hasPermission(auth.permissions, 'messages.view')) throw forbidden();
  await validateAssignee(auth.user.id);
  const ts = nowIso();
  // Atomic: only claim if unassigned and not closed.
  const res = await run(
    `UPDATE threads
        SET assigned_to = ?, accepted_by = ?, accepted_at = ?, queue_state = 'in_progress', status = 'open'
      WHERE id = ? AND (assigned_to IS NULL OR assigned_to = '') AND status <> 'closed'`,
    [auth.user.id, auth.user.id, ts, threadId],
  );
  if (res.changes === 0) {
    const thread = await one<any>('SELECT id, assigned_to, status, queue_state FROM threads WHERE id = ?', [threadId]);
    if (!thread) throw notFound('گفت‌وگو یافت نشد.');
    if (thread.status === 'closed' || thread.queue_state === 'closed') throw badRequest('این گفت‌وگو بسته شده است.');
    if (thread.assigned_to === auth.user.id) return { claimed: true, alreadyMine: true };
    throw badRequest('این گفتگو قبلاً توسط همکار دیگری پذیرفته شده است.');
  }
  await writeAudit({
    actorId: auth.user.id, actorName: auth.user.fullName, action: 'thread.claim',
    entityType: 'thread', entityId: threadId, after: { assignedTo: auth.user.id, acceptedAt: ts },
  }).catch(() => undefined);
  return { claimed: true, alreadyMine: false };
}

export async function assignThread(threadId: string, auth: any, assignedTo: string | null) {
  if (auth.user.kind === 'customer') throw forbidden();
  if (!hasPermission(auth.permissions, 'messages.manage') && auth.user.kind !== 'admin') throw forbidden('ارجاع گفتگو فقط توسط مدیر مجاز است.');
  await validateAssignee(assignedTo);
  const thread = await one<any>('SELECT * FROM threads WHERE id = ?', [threadId]);
  if (!thread) throw notFound('گفت‌وگو یافت نشد.');
  const ts = nowIso();
  const nextQueue = thread.status === 'closed' ? 'closed' : (assignedTo ? 'in_progress' : 'new');
  await run(
    `UPDATE threads SET assigned_to = ?, accepted_by = COALESCE(?, accepted_by), accepted_at = COALESCE(?, accepted_at), queue_state = ? WHERE id = ?`,
    [assignedTo, assignedTo, assignedTo ? ts : null, nextQueue, threadId],
  );
  await writeAudit({
    actorId: auth.user.id, actorName: auth.user.fullName, action: 'thread.assign',
    entityType: 'thread', entityId: threadId, before: { assignedTo: thread.assigned_to }, after: { assignedTo, queueState: nextQueue },
  }).catch(() => undefined);
  return { ok: true };
}

export async function setThreadState(threadId: string, auth: any, patch: { status?: 'open' | 'closed'; queueState?: QueueState }) {
  const thread = await one<any>('SELECT * FROM threads WHERE id = ?', [threadId]);
  if (!thread) throw notFound('گفت‌وگو یافت نشد.');
  if (auth.user.kind === 'customer') {
    if (patch.status !== 'closed' || patch.queueState) throw forbidden();
  }
  const status = patch.status ?? thread.status;
  let queueState = patch.queueState ?? thread.queue_state ?? normalizeQueueState(thread);
  if (status === 'closed') queueState = 'closed';
  if (status === 'open' && queueState === 'closed') queueState = thread.assigned_to ? 'in_progress' : 'new';
  await run('UPDATE threads SET status = ?, queue_state = ? WHERE id = ?', [status, queueState, threadId]);
  await writeAudit({
    actorId: auth.user.id, actorName: auth.user.fullName, action: 'thread.update_state',
    entityType: 'thread', entityId: threadId, before: { status: thread.status, queueState: thread.queue_state }, after: { status, queueState },
  }).catch(() => undefined);
  return { status, queueState };
}

const GUEST_SESSION_TTL_DAYS = 30;

export async function createGuestSession(input: { name?: string; phone?: string; message: string; ip?: string; userAgent?: string }) {
  const name = (input.name || '').trim().slice(0, 80) || 'مهمان وب‌سایت';
  const phone = (input.phone || '').trim().slice(0, 30) || null;
  const message = (input.message || '').trim();
  if (message.length < 2) throw badRequest('متن پیام خیلی کوتاه است.');
  if (message.length > 4000) throw badRequest('متن پیام خیلی طولانی است.');

  const ts = nowIso();
  const userId = id('usr');
  const threadId = id('thr');
  const sessionId = id('gcs');
  const token = randomBytes(24).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + GUEST_SESSION_TTL_DAYS * 24 * 3600 * 1000).toISOString();

  await tx(async (db) => {
    await db.run(
      `INSERT INTO users (id, kind, full_name, status, is_anonymous, created_at, updated_at)
       VALUES (?, 'customer', ?, 'active', 1, ?, ?)`,
      [userId, name, ts, ts],
    );
    await db.run(
      `INSERT INTO threads (id, scope, request_id, customer_id, subject, status, assigned_to, last_message_at, created_at, queue_state, channel, visitor_name, visitor_phone, guest_session_id)
       VALUES (?, 'general', NULL, ?, ?, 'open', NULL, ?, ?, 'new', 'web', ?, ?, ?)`,
      [threadId, userId, `گفت‌وگوی ${name}`, ts, ts, name, phone, sessionId],
    );
    const msgId = id('msg');
    const ident = { name, avatarFileId: null, jobTitle: null };
    await db.run(
      `INSERT INTO messages (id, thread_id, sender_id, sender_role, body, file_id, created_at, sender_name_snapshot, sender_avatar_file_id, sender_job_title, external_source)
       VALUES (?, ?, ?, 'customer', ?, NULL, ?, ?, ?, ?, 'web')`,
      [msgId, threadId, userId, message, ts, ident.name, ident.avatarFileId, ident.jobTitle],
    );
    await db.run(
      `INSERT INTO guest_chat_sessions (id, token_hash, user_id, thread_id, visitor_name, visitor_phone, ip, user_agent, created_at, last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [sessionId, tokenHash, userId, threadId, name, phone, input.ip ?? null, input.userAgent ?? null, ts, ts, expiresAt],
    );
  });

  await notifyStaffNewGuestMessage(name, phone, message, threadId).catch(() => undefined);
  const firstMsg = await one<any>('SELECT id FROM messages WHERE thread_id = ? ORDER BY created_at ASC LIMIT 1', [threadId]).catch(() => null);
  import('./messengers/service.js').then(({ notifyThreadToMessengers }) =>
    notifyThreadToMessengers(threadId, { id: firstMsg?.id || threadId, body: message, senderRole: 'customer' })
  ).catch(() => undefined);
  return { token, threadId, sessionId, expiresAt };
}

export async function loadGuestSession(token: string) {
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) throw notFound('نشست گفت‌وگو پیدا نشد.');
  const tokenHash = hashToken(token);
  const session = await one<any>(
    `SELECT s.*, t.status AS thread_status, t.queue_state, t.subject
     FROM guest_chat_sessions s JOIN threads t ON t.id = s.thread_id
     WHERE s.token_hash = ?`, [tokenHash]);
  if (!session) throw notFound('نشست گفت‌وگو پیدا نشد.');
  if (session.revoked_at) throw notFound('نشست گفت‌وگو معتبر نیست.');
  if (session.expires_at && new Date(session.expires_at).getTime() < Date.now()) throw notFound('نشست گفت‌وگو منقضی شده است.');
  await run('UPDATE guest_chat_sessions SET last_seen_at = ? WHERE id = ?', [nowIso(), session.id]).catch(() => undefined);
  return session;
}

export async function getGuestConversation(token: string) {
  const session = await loadGuestSession(token);
  const messages = await messageRows(session.thread_id);
  const thread = await one<any>('SELECT id, status, queue_state, subject, visitor_name, created_at FROM threads WHERE id = ?', [session.thread_id]);
  return {
    thread: { id: thread.id, status: thread.status, queueState: normalizeQueueState(thread), subject: thread.subject, visitorName: thread.visitor_name, createdAt: thread.created_at },
    messages: messages.map(mapMessage),
  };
}

export async function appendGuestMessage(token: string, body: string) {
  const session = await loadGuestSession(token);
  const text = (body || '').trim();
  if (text.length < 2) throw badRequest('متن پیام خیلی کوتاه است.');
  if (text.length > 4000) throw badRequest('متن پیام خیلی طولانی است.');
  const thread = await one<any>('SELECT * FROM threads WHERE id = ?', [session.thread_id]);
  if (!thread) throw notFound('گفت‌وگو پیدا نشد.');
  if (thread.status === 'closed') throw badRequest('این گفت‌وگو بسته شده است.');
  const count = await one<{ c: number }>('SELECT COUNT(*) AS c FROM messages WHERE thread_id = ?', [thread.id]);
  if (Number(count?.c ?? 0) >= 500) throw badRequest('سقف پیام‌های این گفت‌وگو پر شده است.');
  const ts = nowIso();
  const msgId = id('msg');
  await run(
    `INSERT INTO messages (id, thread_id, sender_id, sender_role, body, file_id, created_at, sender_name_snapshot, sender_avatar_file_id, sender_job_title, external_source)
     VALUES (?, ?, ?, 'customer', ?, NULL, ?, ?, NULL, NULL, 'web')`,
    [msgId, thread.id, session.user_id, text, ts, session.visitor_name || 'مهمان'],
  );
  await run(`UPDATE threads SET last_message_at = ?, status = 'open', queue_state = CASE WHEN queue_state = 'closed' THEN 'new' WHEN assigned_to IS NULL OR assigned_to = '' THEN 'new' ELSE 'in_progress' END WHERE id = ?`, [ts, thread.id]);
  await notifyStaffNewGuestMessage(session.visitor_name, session.visitor_phone, text, thread.id, msgId).catch(() => undefined);
  import('./messengers/service.js').then(({ notifyThreadToMessengers }) =>
    notifyThreadToMessengers(thread.id, { id: msgId, body: text, senderRole: 'customer' })
  ).catch(() => undefined);
  return getGuestConversation(token);
}

async function notifyStaffNewGuestMessage(name: string | null, phone: string | null, body: string, threadId: string, messageId?: string) {
  const thread = await one<any>('SELECT * FROM threads WHERE id = ?', [threadId]);
  if (!thread) return;
  const watchers = await threadWatchers(thread);
  const title = `پیام جدید مهمان${name ? `: ${name}` : ''}`;
  const notifBody = `${phone ? `شماره: ${phone} — ` : ''}${body.slice(0, 120)}`;
  for (const watcher of watchers) {
    await notifyUser(watcher.id, {
      title,
      body: notifBody,
      // Guest message text and phone numbers are private; never send them via paid SMS.
      sms: undefined,
      kind: 'info',
      link: threadLink(watcher.kind, threadId),
      eventType: 'message',
      idempotencyKey: `guest-message:${messageId ?? threadId}:${watcher.id}:${body.slice(0, 30)}`,
    }).catch(() => undefined);
  }
}
