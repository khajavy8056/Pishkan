/**
 * Anonymous chat for the maintenance holding page (migration 050).
 *
 * While the site is behind the maintenance gate, visitors cannot log in — and a
 * closed door with no way to ask for help is exactly when people panic. This is
 * a deliberately tiny, dependency-free channel: the static holding page talks
 * to these tables, the office answers from «پشتیبانی» (with the bypass code
 * during maintenance), and no user account is needed to start a conversation.
 *
 * The visitor side is addressed by an unguessable token (192 bits), never by
 * login. Name and phone are optional and are only used to call the visitor
 * back; they are only ever shown to the office (`support.view`).
 */
import { randomBytes } from 'node:crypto';
import { one, q, run, nowIso } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../../http/errors.js';
import { hasPermission } from '../../lib/permissions.js';
import { notifyRole } from '../notifications/service.js';
import { writeAudit } from '../audit/service.js';

const MAX_MESSAGE = 1000;
const MAX_NAME = 80;
const MAX_PHONE = 28;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;
const PHONE_RE = /^[+0-9][0-9 ()-]{4,26}$/;
/** Absolute cap per conversation — enough for a real dialogue, small enough to bound abuse. */
const MAX_MESSAGES_PER_CHAT = 300;

export type Actor = { id: string; name: string; kind: string; permissions: string[] | '*' };
type Sender = 'customer' | 'staff';

export interface MaintenanceChatMessageDto {
  id: string;
  sender: Sender;
  senderName: string | null;
  body: string;
  createdAt: string;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed ? trimmed.slice(0, max) : null;
}

function cleanBody(value: unknown): string {
  const text = cleanText(value, MAX_MESSAGE);
  if (!text || text.length < 2) throw badRequest('متن پیام خیلی کوتاه است.');
  return text;
}

function cleanPhone(value: unknown): string | null {
  const text = cleanText(value, MAX_PHONE);
  if (!text) return null;
  if (!PHONE_RE.test(text)) throw badRequest('شمارهٔ تماس معتبر نیست.');
  return text;
}

function messageDto(row: any): MaintenanceChatMessageDto {
  return {
    id: row.id,
    sender: row.sender,
    senderName: row.sender_name ?? null,
    body: row.body,
    createdAt: row.created_at,
  };
}

async function loadChatByToken(token: string) {
  if (!TOKEN_RE.test(token)) throw notFound('گفت‌وگو پیدا نشد.');
  const chat = await one<any>(`SELECT * FROM maintenance_chats WHERE token = ?`, [token]);
  if (!chat) throw notFound('گفت‌وگو پیدا نشد.');
  return chat;
}

async function loadChatOrThrow(chatId: string) {
  const chat = await one<any>(`SELECT * FROM maintenance_chats WHERE id = ?`, [chatId]);
  if (!chat) throw notFound('گفت‌وگو پیدا نشد.');
  return chat;
}

function assertStaff(actor: Actor) {
  if (!hasPermission(actor.permissions, 'support.view')) {
    throw forbidden('دسترسی مشاهدهٔ پشتیبانی را ندارید.');
  }
}

function preview(body: string, length = 120): string {
  return body.length > length ? `${body.slice(0, length)}…` : body;
}

async function notifyStaffNewMessage(name: string | null, phone: string | null, body: string): Promise<void> {
  const who = name ?? phone ?? 'راهنمای مهمان';
  await notifyRole(['super_admin', 'manager'], {
    title: 'پیام صفحهٔ تعمیرات',
    sms: { eventCode: 'maintenance_message', variables: { action: 'برای پاسخ، پنل پشتیبانی را باز کنید' } },
    body: `${who}: ${preview(body, 80)}`,
    link: '/admin/support',
    kind: 'info',
    eventType: 'maintenance_chat.new',
  }).catch(() => undefined);
}

export async function createMaintenanceChat(input: { name?: unknown; phone?: unknown; message: unknown }) {
  const message = cleanBody(input.message);
  const name = cleanText(input.name, MAX_NAME);
  const phone = cleanPhone(input.phone);
  const chatId = id('mch');
  const token = randomBytes(24).toString('base64url');
  const stamp = nowIso();
  await run(
    `INSERT INTO maintenance_chats (id, token, name, phone, status, staff_unread, created_at, last_message_at)
     VALUES (?, ?, ?, ?, 'open', 1, ?, ?)`,
    [chatId, token, name, phone, stamp, stamp],
  );
  await run(
    `INSERT INTO maintenance_chat_messages (id, chat_id, sender, sender_name, body, created_at)
     VALUES (?, ?, 'customer', ?, ?, ?)`,
    [id('mcm'), chatId, name, message, stamp],
  );
  await notifyStaffNewMessage(name, phone, message);
  return { token };
}

export async function getVisitorConversation(token: string) {
  const chat = await loadChatByToken(token);
  const messages = await q<any>(
    `SELECT * FROM maintenance_chat_messages WHERE chat_id = ? ORDER BY created_at ASC LIMIT ?`,
    [chat.id, MAX_MESSAGES_PER_CHAT],
  );
  return {
    status: chat.status as 'open' | 'closed',
    messages: messages.map(messageDto),
  };
}

export async function appendVisitorMessage(token: string, body: unknown) {
  const chat = await loadChatByToken(token);
  if (chat.status !== 'open') throw badRequest('این گفت‌وگو بسته شده است.');
  const message = cleanBody(body);
  const count = await one<{ c: number }>(
    `SELECT COUNT(*) AS c FROM maintenance_chat_messages WHERE chat_id = ?`, [chat.id],
  );
  if (Number(count?.c ?? 0) >= MAX_MESSAGES_PER_CHAT) {
    throw badRequest('سقف پیام‌های این گفت‌وگو پر شده است؛ لطفاً بعداً دوباره پیام بدهید.');
  }
  const stamp = nowIso();
  await run(
    `INSERT INTO maintenance_chat_messages (id, chat_id, sender, sender_name, body, created_at)
     VALUES (?, ?, 'customer', ?, ?, ?)`,
    [id('mcm'), chat.id, chat.name, message, stamp],
  );
  await run(
    `UPDATE maintenance_chats SET last_message_at = ?, staff_unread = staff_unread + 1 WHERE id = ?`,
    [stamp, chat.id],
  );
  const fresh = await one<any>(`SELECT staff_unread FROM maintenance_chats WHERE id = ?`, [chat.id]);
  if (Number(fresh?.staff_unread ?? 0) === 1) {
    await notifyStaffNewMessage(chat.name, chat.phone, message);
  }
  return getVisitorConversation(token);
}

/* ------------------------------- staff side ------------------------------- */

export async function listMaintenanceChats(actor: Actor) {
  assertStaff(actor);
  const rows = await q<any>(
    `SELECT c.*,
            (SELECT body FROM maintenance_chat_messages m WHERE m.chat_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_body,
            (SELECT COUNT(*) FROM maintenance_chat_messages m WHERE m.chat_id = c.id) AS message_count
       FROM maintenance_chats c
      ORDER BY (c.status = 'open') DESC, c.last_message_at DESC
      LIMIT 100`,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name ?? null,
    phone: row.phone ?? null,
    status: row.status as 'open' | 'closed',
    unreadForStaff: Number(row.staff_unread ?? 0),
    messageCount: Number(row.message_count ?? 0),
    lastMessage: row.last_body ? preview(row.last_body, 140) : null,
    createdAt: row.created_at,
    lastMessageAt: row.last_message_at,
  }));
}

export async function getMaintenanceChat(actor: Actor, chatId: string) {
  assertStaff(actor);
  const chat = await loadChatOrThrow(chatId);
  await run(`UPDATE maintenance_chats SET staff_unread = 0 WHERE id = ?`, [chat.id]);
  const messages = await q<any>(
    `SELECT * FROM maintenance_chat_messages WHERE chat_id = ? ORDER BY created_at ASC LIMIT ?`,
    [chat.id, MAX_MESSAGES_PER_CHAT],
  );
  return {
    id: chat.id,
    name: chat.name ?? null,
    phone: chat.phone ?? null,
    status: chat.status as 'open' | 'closed',
    createdAt: chat.created_at,
    messages: messages.map(messageDto),
  };
}

export async function replyToMaintenanceChat(actor: Actor, chatId: string, body: unknown) {
  assertStaff(actor);
  const chat = await loadChatOrThrow(chatId);
  if (chat.status !== 'open') throw badRequest('این گفت‌وگو بسته شده است؛ اول آن را باز کنید.');
  const message = cleanBody(body);
  const stamp = nowIso();
  await run(
    `INSERT INTO maintenance_chat_messages (id, chat_id, sender, sender_name, body, created_at)
     VALUES (?, ?, 'staff', ?, ?, ?)`,
    [id('mcm'), chat.id, actor.name, message, stamp],
  );
  await run(
    `UPDATE maintenance_chats SET last_message_at = ?, staff_unread = 0 WHERE id = ?`,
    [stamp, chat.id],
  );
  await writeAudit({
    actorId: actor.id, actorName: actor.name, action: 'maintenance_chat.reply',
    entityType: 'maintenance_chat', entityId: chat.id,
  }).catch(() => undefined);
  return getMaintenanceChat(actor, chat.id);
}

export async function setMaintenanceChatStatus(actor: Actor, chatId: string, status: 'open' | 'closed') {
  assertStaff(actor);
  const chat = await loadChatOrThrow(chatId);
  await run(`UPDATE maintenance_chats SET status = ? WHERE id = ?`, [status, chat.id]);
  await writeAudit({
    actorId: actor.id, actorName: actor.name,
    action: status === 'closed' ? 'maintenance_chat.close' : 'maintenance_chat.reopen',
    entityType: 'maintenance_chat', entityId: chat.id,
  }).catch(() => undefined);
  return getMaintenanceChat(actor, chat.id);
}
