import { Router } from 'express';
import { asyncRoute, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest } from '../http/errors.js';
import { planPurge, recentRequests, runPurge, type PurgeScope } from '../modules/maintenance/test-data.js';
import { writeAudit } from '../modules/audit/service.js';

/**
 * Test-data cleanup for the admin panel.
 *
 * Preview is read-only and cheap enough to open on demand; the purge needs the
 * typed confirmation word in the body, the `system.edit` permission, and refuses
 * when the planned dependency closure contains a table nobody has allowlisted.
 */
export const maintenanceRouter = Router();
maintenanceRouter.use(requireAuth);

const SCOPES = new Set<PurgeScope>(['all', 'financial', 'files']);

function readScope(value: unknown): PurgeScope {
  const scope = String(value ?? 'all') as PurgeScope;
  if (!SCOPES.has(scope)) throw badRequest('دامنهٔ پاک‌سازی نامعتبر است.');
  return scope;
}

maintenanceRouter.get('/test-data', requirePermission('system.view'), asyncRoute(async (req, res) => {
  const scope = readScope(req.query.scope);
  const [plan, requests] = await Promise.all([planPurge(scope), recentRequests()]);
  res.json({ data: { plan, requests, confirmationWord: 'PURGE-TEST' } });
}));

maintenanceRouter.post('/test-data/purge', requirePermission('system.edit'), asyncRoute(async (req, res) => {
  const scope = readScope(req.body?.scope);
  if (String(req.body?.confirm ?? '').trim() !== 'PURGE-TEST') {
    throw badRequest('برای انجام پاک‌سازی، عبارت PURGE-TEST را دقیقاً وارد کنید.');
  }

  const plan = await planPurge(scope);
  if (plan.blocked.length || plan.cyclic.length) {
    throw badRequest(`پاک‌سازی متوقف شد: جدول‌های بدون مجوز (${[...plan.blocked, ...plan.cyclic].join(', ')}).`);
  }

  const report = await runPurge(scope);
  await writeAudit({
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.fullName,
    action: 'maintenance.purge_test_data',
    entityType: 'system',
    before: { plan: { counts: plan.counts, wallets: plan.wallets, files: plan.files } },
    after: report,
    ip: req.ip,
  });
  res.json({ data: report });
}));
