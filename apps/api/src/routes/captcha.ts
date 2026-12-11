import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth, requirePermission, rateLimit } from '../http/middleware.js';
import { ok } from '../http/respond.js';
import { assessCaptchaPolicy, captchaAdminDiagnostics, captchaContextHash, checkCaptchaAnswer, createCaptchaChallenge, CAPTCHA_PREMIUM_GUIDES, testCaptchaProvider } from '../modules/captcha/service.js';
import { getString } from '../modules/settings/service.js';

export const captchaRouter = Router();

const challengeLimiter = rateLimit({ windowMs: 60_000, max: 60, message: 'تعداد درخواست‌های اعتبارسنجی امنیتی زیاد است. کمی بعد تلاش کنید.' });

captchaRouter.get('/public/config', challengeLimiter, asyncRoute(async (req, res) => {
  const query = z.object({
    purpose: z.enum(['login_staff', 'login_customer']),
    audience: z.enum(['staff', 'customer']),
    identifier: z.string().max(120).optional().default(''),
  }).parse(req.query);
  const policy = await assessCaptchaPolicy({ ...query, ip: req.ip });
  const provider = (await getString('captcha.provider')) || 'basic_slider';
  if (!policy.required) {
    return ok(res, { required: false, reason: policy.reason, provider });
  }
  const challenge = await createCaptchaChallenge({ ...query, ip: req.ip });
  return ok(res, { required: challenge.required, reason: challenge.reason, ...challenge.challenge });
}));

captchaRouter.post('/public/challenge', challengeLimiter, asyncRoute(async (req, res) => {
  const body = z.object({
    purpose: z.enum(['login_staff', 'login_customer']),
    audience: z.enum(['staff', 'customer']),
    identifier: z.string().max(120).optional().default(''),
  }).parse(req.body ?? {});
  const challenge = await createCaptchaChallenge({ ...body, ip: req.ip });
  return ok(res, { required: challenge.required, reason: challenge.reason, ...challenge.challenge });
}));

captchaRouter.post('/public/verify', challengeLimiter, asyncRoute(async (req, res) => {
  const body = z.object({
    challengeId: z.string().min(1).max(120),
    purpose: z.enum(['login_staff', 'login_customer']),
    audience: z.enum(['staff', 'customer']),
    identifier: z.string().max(120).optional().default(''),
    x: z.number().optional(),
    token: z.string().max(4096).optional(),
  }).parse(req.body ?? {});
  const result = await checkCaptchaAnswer({
    challengeId: body.challengeId,
    purpose: body.purpose,
    audience: body.audience,
    contextHash: captchaContextHash(body.purpose, body.audience, body.identifier),
    ip: req.ip,
    x: body.x,
    token: body.token,
  });
  if (!result.ok) return ok(res, { ok: false, code: result.code, message: result.message });
  return ok(res, { ok: true });
}));

captchaRouter.get('/admin/diagnostics', requireAuth, requirePermission('settings.read'), asyncRoute(async (_req, res) => {
  ok(res, await captchaAdminDiagnostics());
}));

captchaRouter.get('/admin/guide/:provider', requireAuth, requirePermission('settings.read'), asyncRoute(async (req, res) => {
  const provider = String(req.params.provider ?? '');
  const guide = CAPTCHA_PREMIUM_GUIDES[provider];
  if (!guide) return ok(res, { provider, guide: null });
  ok(res, { provider, guide });
}));

captchaRouter.post('/admin/test', requireAuth, requirePermission('settings.manage'), asyncRoute(async (req, res) => {
  const body = z.object({ provider: z.string().max(50).optional() }).parse(req.body ?? {});
  const result = await testCaptchaProvider(body.provider);
  ok(res, result);
}));
