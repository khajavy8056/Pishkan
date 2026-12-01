import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, rateLimit, requireAuth } from '../http/middleware.js';
import { created, ok } from '../http/respond.js';
import { param } from '../http/params.js';
import {
  appendVisitorMessage, createMaintenanceChat, getMaintenanceChat,
  getVisitorConversation, listMaintenanceChats, replyToMaintenanceChat,
  setMaintenanceChatStatus,
} from '../modules/maintenance-chat/service.js';

export const maintenanceChatRouter = Router();

/**
 * Anonymous support chat used *only* from the maintenance holding page.
 *
 * The visitor side is unauthenticated by design (there is nothing to log in to
 * while the site is gated) but is rate-limited per IP and addressed by an
 * unguessable token. The staff side is ordinary authenticated staff with
 * `support.view`, so during maintenance the office only needs the bypass code.
 */
const actorOf = (req: any) => ({
  id: req.auth.user.id,
  name: req.auth.user.fullName,
  kind: req.auth.user.kind,
  permissions: req.auth.permissions,
});

const visitorLimiter = rateLimit({
  windowMs: 60_000, max: 10,
  message: 'تعداد پیام‌ها زیاد است. یک دقیقه دیگر تلاش کنید.',
});
// The holding page polls the conversation every few seconds; reads need a
// looser (still tight) bucket than writes.
const readLimiter = rateLimit({
  windowMs: 60_000, max: 60,
  message: 'کمی بعد دوباره تلاش کنید.',
});
const createLimiter = rateLimit({
  windowMs: 60 * 60_000, max: 20,
  message: 'امکان شروع گفت‌وگوی جدید در حال حاضر نیست. بعداً تلاش کنید.',
});

const createSchema = z.object({
  name: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(28).optional(),
  message: z.string().trim().min(2).max(1000),
});

maintenanceChatRouter.post('/chats', createLimiter, asyncRoute(async (req, res) => {
  const input = createSchema.parse(req.body ?? {});
  created(res, await createMaintenanceChat(input));
}));

maintenanceChatRouter.get('/chats/:token', readLimiter, asyncRoute(async (req, res) => {
  ok(res, await getVisitorConversation(param(req, 'token')));
}));

maintenanceChatRouter.post('/chats/:token/messages', visitorLimiter, asyncRoute(async (req, res) => {
  const body = z.object({ body: z.string().trim().min(2).max(1000) }).parse(req.body ?? {});
  ok(res, await appendVisitorMessage(param(req, 'token'), body.body));
}));

/* ------------------------------- staff side -------------------------------- */

maintenanceChatRouter.get('/staff/chats', requireAuth, asyncRoute(async (req, res) => {
  ok(res, await listMaintenanceChats(actorOf(req)));
}));

maintenanceChatRouter.get('/staff/chats/:id', requireAuth, asyncRoute(async (req, res) => {
  ok(res, await getMaintenanceChat(actorOf(req), param(req, 'id')));
}));

maintenanceChatRouter.post('/staff/chats/:id/messages', requireAuth, asyncRoute(async (req, res) => {
  const body = z.object({ body: z.string().trim().min(2).max(1000) }).parse(req.body ?? {});
  ok(res, await replyToMaintenanceChat(actorOf(req), param(req, 'id'), body.body));
}));

maintenanceChatRouter.post('/staff/chats/:id/status', requireAuth, asyncRoute(async (req, res) => {
  const body = z.object({ status: z.enum(['open', 'closed']) }).parse(req.body ?? {});
  ok(res, await setMaintenanceChatStatus(actorOf(req), param(req, 'id'), body.status));
}));
