import { Router } from 'express';
import { asyncRoute, rateLimit } from '../http/middleware.js';
import { ok } from '../http/respond.js';
import { processWebhook } from '../modules/messages/messengers/service.js';
import type { MessengerProvider } from '../modules/messages/messengers/types.js';

export const messengerWebhookRouter = Router();
const webhookLimiter = rateLimit({ windowMs: 60_000, max: 120, message: 'Too many webhook requests' });
messengerWebhookRouter.use(webhookLimiter);

function handler(provider: MessengerProvider) {
  return asyncRoute(async (req, res) => {
    const result = await processWebhook(provider, req.body, req.headers as any, String(req.query.secret ?? ''));
    if (!result.ok) {
      return res.status(401).json({ ok: false, message: result.message || 'invalid' });
    }
    ok(res, { ok: true });
  });
}

messengerWebhookRouter.post('/telegram', handler('telegram'));
messengerWebhookRouter.post('/bale', handler('bale'));
messengerWebhookRouter.post('/rubika', handler('rubika'));
