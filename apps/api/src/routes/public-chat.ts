import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, rateLimit } from '../http/middleware.js';
import { created, ok } from '../http/respond.js';
import { badRequest } from '../http/errors.js';
import { param } from '../http/params.js';
import { createGuestSession, getGuestConversation, appendGuestMessage, loadGuestSession } from '../modules/messages/support.js';
import { getBool } from '../modules/settings/service.js';
import { messageRows, mapMessage } from '../modules/messages/support.js';

export const publicChatRouter = Router();

const startLimiter = rateLimit({ windowMs: 60 * 60_000, max: 10, message: 'درخواست‌های زیاد. کمی بعد دوباره تلاش کنید.' });
const msgLimiter = rateLimit({ windowMs: 60_000, max: 20, message: 'تعداد پیام‌ها زیاد است. کمی بعد تلاش کنید.' });
const readLimiter = rateLimit({ windowMs: 60_000, max: 90, message: 'کمی بعد دوباره تلاش کنید.' });

publicChatRouter.post('/start', startLimiter, asyncRoute(async (req, res) => {
  const enabled = await getBool('support.guest_chat_enabled').catch(() => true);
  if (!enabled) throw badRequest('چت آنلاین در حال حاضر غیرفعال است.');
  const body = z.object({
    name: z.string().trim().max(80).optional(),
    phone: z.string().trim().max(30).optional(),
    message: z.string().trim().min(2).max(4000),
  }).parse(req.body ?? {});
  const result = await createGuestSession({
    name: body.name,
    phone: body.phone,
    message: body.message,
    ip: req.ip,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
  });
  created(res, result);
}));

publicChatRouter.get('/:token', readLimiter, asyncRoute(async (req, res) => {
  ok(res, await getGuestConversation(param(req, 'token')));
}));

publicChatRouter.get('/:token/sync', readLimiter, asyncRoute(async (req, res) => {
  const session = await loadGuestSession(param(req, 'token'));
  const after = typeof req.query.after === 'string' ? req.query.after.slice(0, 40) : '';
  const rows = await messageRows(session.thread_id, after);
  ok(res, { messages: rows.map(mapMessage), threadStatus: session.thread_status, queueState: session.queue_state });
}));

publicChatRouter.post('/:token/messages', msgLimiter, asyncRoute(async (req, res) => {
  const body = z.object({ body: z.string().trim().min(2).max(4000) }).parse(req.body ?? {});
  ok(res, await appendGuestMessage(param(req, 'token'), body.body));
}));
