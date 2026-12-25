import { Router } from 'express';
import { z } from 'zod';
import { CUSTOM_VALIDATORS } from '../modules/settings/custom-validators.js';
import { asyncRoute, rateLimit, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, forbidden } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { param } from '../http/params.js';
import { env } from '../env.js';
import {
  adminSettingsView, getBool, getNumber, getSecret, getString, invalidateSettingsCache,
  resetSetting, updateSettings,
} from '../modules/settings/service.js';
import { sendTemplateTestSuite, sendTestSms, sendTestVoiceSms, smsConfig, smsLogs, smsReady, testConnection } from '../modules/sms/provider.js';
import { writeAudit } from '../modules/audit/service.js';
import { one, q, jsonParse } from '../db/index.js';
import { listSmsTemplates, saveSmsTemplate, saveSmsTemplateGroup, setSmsTemplateEnabled } from '../modules/sms/templates.js';
import { campaignDetails, campaignIssues, createCampaign, listCampaigns, previewCampaign, setCampaignState } from '../modules/sms/campaigns.js';
import { findUserById } from '../modules/auth/service.js';
import { verifyPassword } from '../lib/crypto.js';
import { availableProviders } from '../modules/payments/providers.js';
import { applyDomainMigration, buildDomainMigrationPreview, normalizeDomain } from '../modules/domain/migration.js';

export const settingsRouter = Router();

/** Public legal texts and contact details; this endpoint contains no secrets. */
settingsRouter.get('/legal', asyncRoute(async (_req, res) => {
  const [terms, privacy, configuredPhone, maintenancePhone, legacyPhone, officeName, lastUpdated] = await Promise.all([
    getString('site.terms'),
    getString('site.privacy'),
    getString('contact.phone'),
    getString('maintenance.support_phone'),
    getString('office.phone'),
    getString('office.name'),
    getString('legal.last_updated'),
  ]);
  ok(res, {
    terms,
    privacy,
    supportPhone: configuredPhone.trim() || maintenancePhone.trim() || legacyPhone.trim(),
    officeName,
    lastUpdated,
  });
}));

settingsRouter.use(requireAuth);

// A narrow reviewed allow-list, not settings.edit: the full settings API can
// alter payment policy, credentials, authorization and backups.
const TECHNICAL_SETTINGS = new Set([
  'services.auto_assign', 'services.auto_assign_strategy', 'services.max_active_cases_per_staff',
  'services.require_document_approval', 'services.default_estimated_days',
  'files.max_size_mb', 'files.allowed_types', 'files.process_images',
  'files.image_quality_mode', 'files.preview_max_width', 'support.intro',
]);
const requireTechnicalSettings = asyncRoute(async (req, _res, next) => {
  if (!['technical_lead', 'super_admin'].includes(req.auth!.user.roleCode ?? '')) throw forbidden();
  next();
});
settingsRouter.get('/technical/diagnostics', requireTechnicalSettings, asyncRoute(async (_req, res) => {
  const { dbLatency, memorySnapshot, diskSnapshot, requestStats } = await import('../modules/monitoring/metrics.js');
  const database=await dbLatency();
  const logs=await q<any>(`SELECT created_at,level,category,action,result,request_id,duration_ms FROM system_logs
    WHERE category IN ('api','server','database','network','background') AND level IN ('WARNING','ERROR','CRITICAL')
    ORDER BY created_at DESC LIMIT 50`);
  ok(res, { version:env.version, database, memory:memorySnapshot(), disk:diskSnapshot(env.uploadDir), api:requestStats().window,
    logs:logs.map(r=>({createdAt:r.created_at,level:r.level,category:r.category,action:r.action,result:r.result,requestId:r.request_id,durationMs:r.duration_ms})) });
}));
settingsRouter.get('/technical', requireTechnicalSettings, asyncRoute(async (_req, res) => {
  const view = await adminSettingsView();
  ok(res, { settings: view.settings.filter((item) => TECHNICAL_SETTINGS.has(item.key) && !item.isSecret) });
}));
settingsRouter.put('/technical', requireTechnicalSettings, asyncRoute(async (req, res) => {
  const body = z.object({ values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }).strict().parse(req.body);
  if (!Object.keys(body.values).length || Object.keys(body.values).some((key) => !TECHNICAL_SETTINGS.has(key))) throw forbidden('تنظیم خارج از محدودهٔ فنی است.');
  const result = await updateSettings(body.values, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  invalidateSettingsCache();
  ok(res, { updated: result.updated });
}));

/** Full admin settings view, grouped for the UI. Secrets never leave the server. */
settingsRouter.get('/admin', requirePermission('settings.view'), asyncRoute(async (_req, res) => {
  const view = await adminSettingsView();
  ok(res, {
    ...view,
    meta: {
      nodeEnv: env.nodeEnv,
      version: env.version,
      dbDriver: env.dbDriver,
      encryptionConfigured: Boolean(env.encryptionKey),
      smsConfigured: await smsReady(),
      gatewayConfigured: (await availableProviders()).length > 0,
    },
  });
}));

settingsRouter.put('/admin', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
    confirmCritical: z.boolean().optional(),
  }).parse(req.body);

  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body.values)) {
    patch[key] = value === null ? '' : value;
  }

  const result = await updateSettings(patch, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip }, { confirmCritical: body.confirmCritical });
  invalidateSettingsCache();
  ok(res, { updated: result.updated, message: 'تنظیمات ذخیره شد.' });
}));

/** Validate an optional JSON import without publishing or modifying settings. */
settingsRouter.post('/admin/validate-hero-slides', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ value: z.string().max(200_000) }).parse(req.body);
  try {
    const value = CUSTOM_VALIDATORS['landing.hero_slides']!(body.value);
    ok(res, { value });
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : 'فهرست اسلایدها معتبر نیست.');
  }
}));

settingsRouter.post('/admin/reset', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ key: z.string().min(3) }).parse(req.body);
  await resetSetting(body.key, { id: req.auth!.user.id, name: req.auth!.user.fullName });
  ok(res, { message: 'مقدار پیش‌فرض بازگردانده شد.' });
}));

/* Promotional messages cost money and expose a customer audience: super-admin only. */
const requireCampaignAdmin = asyncRoute(async (req, _res, next) => {
  if (req.auth?.user.roleCode !== 'super_admin' || req.auth.user.kind !== 'admin') throw forbidden();
  const user = await findUserById(req.auth.user.id);
  if (!user || user.status !== 'active') throw forbidden();
  next();
});
const campaignActor = (req: any) => ({id:req.auth.user.id, name:req.auth.user.fullName, ip:req.ip});

const broadcastPushSchema = z.object({
    requestKey: z.string().uuid(), title: z.string().trim().min(1).max(100), body: z.string().trim().min(1).max(500),
    audience: z.enum(['customers', 'staff', 'all']), web: z.boolean(), app: z.boolean(),
    webLink: z.string().trim().max(300).refine((value) => !value || (value.startsWith('/') && !value.startsWith('//') && !/[\\\\\u0000-\u0020]/.test(value))),
    appLink: z.enum(['', '/app', '/app/services', '/app/requests', '/app/documents', '/app/wallet', '/app/payments', '/app/support', '/app/notifications', '/app/profile']),
    password: z.string().min(1).max(200), confirm: z.literal(true),
  }).strict();

/** Push-only broadcast: separate channels, never the shared inbox or retry loop. */
settingsRouter.post('/broadcasts/push', requireCampaignAdmin, rateLimit({ windowMs: 60_000, max: 10, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = broadcastPushSchema.parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.status !== 'active' || !await verifyPassword(body.password, user.password_hash)) throw badRequest('رمز عبور مدیر کل صحیح نیست.');
  const { password: _password, confirm: _confirm, ...input } = body;
  const { sendBroadcastPush } = await import('../modules/notifications/broadcast.js');
  const result = await sendBroadcastPush(req.auth!.user.id, input);
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'broadcast.push', entityType: 'broadcast', entityId: input.requestKey,
    after: { audience: input.audience, web: input.web, app: input.app, users: result.users, webAccepted: result.web.accepted,
      webUnconfirmed: result.web.unconfirmed ?? 0, webUnknown: result.web.unknown ?? false,
      appAccepted: result.app.accepted, appFailed: result.app.failed, appUnknown: result.app.unknown ?? false, repeated: result.repeated }, ip: req.ip });
  ok(res, result);
}));
/** Inspect the original actor's attempt without sending again or exposing message contents. */
settingsRouter.get('/broadcasts/push/:requestKey', requireCampaignAdmin, rateLimit({ windowMs: 60_000, max: 30, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const requestKey = z.string().uuid().parse(param(req, 'requestKey'));
  const { broadcastPushStatus } = await import('../modules/notifications/broadcast.js');
  ok(res, await broadcastPushStatus(req.auth!.user.id, requestKey));
}));
/** Durable push queue: confirm a fresh task count before snapshotting recipients. */
settingsRouter.post('/broadcasts/queue/preview', requireCampaignAdmin, asyncRoute(async (req, res) => {
  const input = z.object({ audience: z.enum(['customers', 'staff', 'all']), web: z.boolean(), app: z.boolean() }).strict().parse(req.body);
  const { previewBroadcastQueue } = await import('../modules/notifications/broadcast-queue.js');
  ok(res, await previewBroadcastQueue(input));
}));
settingsRouter.get('/broadcasts/queue', requireCampaignAdmin, asyncRoute(async (req, res) => {
  const { listBroadcastQueue } = await import('../modules/notifications/broadcast-queue.js');
  ok(res, await listBroadcastQueue(req.auth!.user.id));
}));
settingsRouter.get('/broadcasts/queue/:requestKey', requireCampaignAdmin, asyncRoute(async (req, res) => {
  const key = z.string().uuid().parse(param(req, 'requestKey'));
  const { broadcastQueueDetails } = await import('../modules/notifications/broadcast-queue.js');
  ok(res, await broadcastQueueDetails(req.auth!.user.id, key));
}));
settingsRouter.post('/broadcasts/queue', requireCampaignAdmin, rateLimit({ windowMs: 60_000, max: 10, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = broadcastPushSchema.extend({ confirmedTasks: z.number().int().min(1).max(20_000) }).parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.status !== 'active' || !await verifyPassword(body.password, user.password_hash)) throw badRequest('رمز عبور مدیر کل صحیح نیست.');
  const { password: _password, confirm: _confirm, confirmedTasks, ...input } = body;
  const { createBroadcastQueue } = await import('../modules/notifications/broadcast-queue.js');
  const result = await createBroadcastQueue(req.auth!.user.id, input, confirmedTasks);
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'broadcast.queue_create', entityType: 'broadcast', entityId: input.requestKey,
    after: { audience: input.audience, web: input.web, app: input.app, tasks: result.total, repeated: result.repeated }, ip: req.ip });
  ok(res, result);
}));
settingsRouter.post('/broadcasts/queue/:requestKey/control', requireCampaignAdmin, rateLimit({ windowMs: 60_000, max: 15, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const key = z.string().uuid().parse(param(req, 'requestKey'));
  const body = z.object({ action: z.enum(['pause', 'resume', 'cancel']), channel: z.enum(['web', 'app']).optional(),
    password: z.string().min(1).max(200), confirm: z.literal(true) }).strict().parse(req.body);
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.status !== 'active' || !await verifyPassword(body.password, user.password_hash)) throw badRequest('رمز عبور مدیر کل صحیح نیست.');
  const { controlBroadcastQueue } = await import('../modules/notifications/broadcast-queue.js');
  const result = await controlBroadcastQueue(req.auth!.user.id, key, body.action, body.channel);
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: `broadcast.queue_${body.action}`,
    entityType: 'broadcast', entityId: key, after: { channel: body.channel ?? null, status: result.status }, ip: req.ip });
  ok(res, result);
}));
settingsRouter.get('/sms/campaigns/preview', requireCampaignAdmin, asyncRoute(async (_req,res) => { ok(res,await previewCampaign()); }));
settingsRouter.get('/sms/campaigns', requireCampaignAdmin, asyncRoute(async (_req,res) => { ok(res,await listCampaigns()); }));
settingsRouter.get('/sms/campaigns/:id/issues', requireCampaignAdmin, asyncRoute(async (req,res) => { ok(res,await campaignIssues(param(req,'id'),Number(req.query.offset ?? 0))); }));
settingsRouter.get('/sms/campaigns/:id', requireCampaignAdmin, asyncRoute(async (req,res) => { ok(res,await campaignDetails(param(req,'id'))); }));
settingsRouter.post('/sms/campaigns', requireCampaignAdmin, rateLimit({windowMs:60_000,max:10,key:(req)=>req.auth!.user.id}), asyncRoute(async (req,res) => {
  const body = z.object({message:z.string().trim().min(1).max(500),requestKey:z.string().uuid()}).parse(req.body);
  ok(res,await createCampaign(body.message,body.requestKey,campaignActor(req)));
}));
settingsRouter.post('/sms/campaigns/:id/:action', requireCampaignAdmin, rateLimit({windowMs:60_000,max:15,key:(req)=>req.auth!.user.id}), asyncRoute(async (req,res) => {
  const action = z.enum(['start','pause','resume','cancel']).parse(param(req,'action'));
  const body = z.object({confirm:z.literal(true),count:z.number().int().nonnegative().optional(),password:z.string().min(1).max(200).optional(),consent:z.boolean().optional()}).parse(req.body);
  if (action === 'start' || action === 'resume') {
    if (!body.consent) throw badRequest('تأیید مسئولیت ارسال و مجوز دریافت لازم است.');
    const user = await findUserById(req.auth!.user.id);
    if (!user || user.status !== 'active' || !body.password || !await verifyPassword(body.password,user.password_hash)) throw badRequest('رمز عبور مدیر کل صحیح نیست.');
  }
  ok(res,await setCampaignState(param(req,'id'),action,campaignActor(req),body.count));
}));

/* ---------------------------------- SMS ----------------------------------- */

settingsRouter.get('/sms/urgent-recipients', requirePermission('settings.view'), asyncRoute(async (_req, res) => {
  const users = await q<{ id: string; full_name: string }>("SELECT id, full_name FROM users WHERE kind='staff' AND status='active' ORDER BY full_name");
  const selected = jsonParse<unknown>(await getString('sms.urgent_recipients'), []);
  const available = new Set(users.map((user) => user.id));
  ok(res, { users: users.map((user) => ({ id: user.id, name: user.full_name })), selected: Array.isArray(selected) ? selected.filter((id) => typeof id === 'string' && available.has(id)) : [] });
}));
settingsRouter.put('/sms/urgent-recipients', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ selected: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)).max(200) }).parse(req.body);
  const selected = [...new Set(body.selected)];
  if (selected.length) {
    const users = await q<{ id: string }>(`SELECT id FROM users WHERE kind='staff' AND status='active' AND id IN (${selected.map(() => '?').join(',')})`, selected);
    if (users.length !== selected.length) throw badRequest('یک یا چند کارمند انتخاب‌شده فعال نیستند.');
  }
  await updateSettings({ 'sms.urgent_recipients': JSON.stringify(selected) }, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  ok(res, { selected });
}));

settingsRouter.get('/sms/templates', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const provider = z.enum(['melipayamak', 'payam_resan']).default('melipayamak').parse(req.query.provider);
  ok(res, await listSmsTemplates(provider));
}));

settingsRouter.put('/sms/template-groups/:groupCode', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    bodyId: z.string().max(50), patternText: z.string().max(500), provider: z.enum(['melipayamak', 'payam_resan']).optional(),
  }).parse(req.body);
  const templates = await saveSmsTemplateGroup({ groupCode: param(req, 'groupCode'), ...body }, { id: req.auth!.user.id });
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'sms.template_group.update',
    entityType: 'sms_template_group', entityId: param(req, 'groupCode'),
    after: { groupCode: param(req, 'groupCode'), eventCount: templates.length, provider: body.provider ?? 'melipayamak' }, ip: req.ip,
  });
  ok(res, templates);
}));

settingsRouter.put('/sms/templates/:eventCode/enabled', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ enabled: z.boolean(), provider: z.enum(['melipayamak', 'payam_resan']).optional() }).parse(req.body);
  const template = await setSmsTemplateEnabled({ eventCode: param(req, 'eventCode'), ...body }, { id: req.auth!.user.id });
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'sms.template_event.toggle',
    entityType: 'sms_template', entityId: template.eventCode,
    after: { eventCode: template.eventCode, enabled: template.enabled, provider: body.provider ?? 'melipayamak' }, ip: req.ip,
  });
  ok(res, template);
}));

settingsRouter.put('/sms/templates/:eventCode', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    bodyId: z.string().max(50), patternText: z.string().max(500), enabled: z.boolean(), provider: z.enum(['melipayamak', 'payam_resan']).optional(),
  }).parse(req.body);
  const template = await saveSmsTemplate({ eventCode: param(req, 'eventCode'), ...body }, { id: req.auth!.user.id });
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'sms.template.update',
    entityType: 'sms_template', entityId: template.eventCode,
    after: { eventCode: template.eventCode, enabled: template.enabled, configured: template.validationStatus === 'configured' }, ip: req.ip,
  });
  ok(res, template);
}));

settingsRouter.post('/sms/test-connection', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const result = await testConnection();
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'sms.test_connection',
    entityType: 'settings', entityId: 'sms', after: { ok: result.ok, message: result.message }, ip: req.ip,
  });
  ok(res, result);
}));

settingsRouter.post('/sms/test-send', requirePermission('settings.edit'), rateLimit({ windowMs: 60_000, max: 5 }), asyncRoute(async (req, res) => {
  const body = z.object({ mobile: z.string().min(10).max(20) }).parse(req.body);
  // Explicit destination is required; the panel never sends without user action.
  const result = await sendTestSms(body.mobile);
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'sms.test_send',
    entityType: 'settings', entityId: 'sms', after: { ok: result.ok, error: result.error }, ip: req.ip,
  });
  ok(res, {
    ok: result.ok,
    message: result.ok ? (result.channel === 'voice' ? 'پیامک رد شد و درخواست تماس صوتی جایگزین پذیرفته شد؛ دریافت تماس را بررسی کنید.' : 'درخواست پیامک آزمایشی پذیرفته شد؛ دریافت پیامک را بررسی کنید.') : result.error,
    channel: result.channel ?? 'sms',
    checkedAt: result.checkedAt,
    messageId: result.messageId,
  });
}));

/**
 * Test-send every ACTIVE template to one explicit number, through the real
 * production path with fake variables. One click proves both audiences
 * (customer + staff) and every enabled pattern; disabled or unconfigured
 * templates are deliberately not sent. Distinct from `/sms/test-send`, which
 * only proves the OTP line.
 */
settingsRouter.post('/sms/templates/test-send', requirePermission('settings.edit'), rateLimit({ windowMs: 60_000, max: 3 }), asyncRoute(async (req, res) => {
  const body = z.object({ mobile: z.string().min(10).max(20) }).parse(req.body);
  const result = await sendTemplateTestSuite(body.mobile);
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'sms.template_test',
    entityType: 'settings', entityId: 'sms_templates',
    after: { ok: result.ok, total: result.total, sent: result.sent, failed: result.failed, provider: result.provider }, ip: req.ip,
  });
  ok(res, result);
}));

settingsRouter.post('/sms/test-voice', requirePermission('settings.edit'), rateLimit({ windowMs: 60_000, max: 5 }), asyncRoute(async (req, res) => {
  const body = z.object({ mobile: z.string().min(10).max(20), confirm: z.literal(true) }).parse(req.body);
  const result = await sendTestVoiceSms(body.mobile);
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'sms.test_voice',
    entityType: 'settings', entityId: 'sms', after: { ok: result.ok, error: result.error }, ip: req.ip,
  });
  ok(res, {
    ok: result.ok,
    message: result.ok ? 'درخواست تماس صوتی پذیرفته شد؛ دریافت تماس را بررسی کنید.' : result.error,
    checkedAt: result.checkedAt, messageId: result.messageId,
  });
}));

settingsRouter.get('/sms/logs', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const logs = await smsLogs(Number(req.query.limit ?? 50));
  ok(res, logs.items, { total: logs.total });
}));

/** Redacted view of SMS credentials for the panel. */
settingsRouter.get('/sms/credentials', requirePermission('settings.view'), asyncRoute(async (_req, res) => {
  const cfg = await smsConfig();
  ok(res, {
    provider: cfg.provider,
    authMode: cfg.provider === 'melipayamak' ? cfg.authMode : null,
    username: cfg.provider === 'melipayamak' && cfg.username ? `${cfg.username.slice(0, 2)}•••` : '',
    senderLine: cfg.provider === 'payam_resan' ? await getString('sms.payam_resan_sender') : cfg.senderLine,
    hasPassword: cfg.provider === 'melipayamak' && Boolean(await getSecret('sms.password')),
    hasApiKey: Boolean(await getSecret(cfg.provider === 'payam_resan' ? 'sms.payam_resan_api_key' : 'sms.api_key')),
    enabled: await getBool('sms.enabled'),
    otpTemplate: cfg.provider === 'melipayamak' ? await getString('sms.otp_template_id') : '',
    dailyLimit: await getNumber('sms.daily_limit'),
  });
}));

/* --------------------------------- email ---------------------------------- */

settingsRouter.post('/email/test-connection', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const { verifySmtp } = await import('../modules/email/provider.js');
  const result = await verifySmtp();
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'email.test_connection',
    entityType: 'settings', entityId: 'email', after: { ok: result.ok }, ip: req.ip,
  });
  ok(res, { ok: result.ok, message: result.ok ? 'اتصال SMTP برقرار است.' : (result.error ?? 'اتصال برقرار نشد.') });
}));

settingsRouter.post('/email/test-send', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ to: z.string().email().optional() }).parse(req.body ?? {});
  // Explicit destination, or the configured test recipient — never a silent default.
  const to = (body.to ?? (await getString('email.test_recipient'))).trim();
  if (!to) throw badRequest('نشانی مقصد را وارد کنید یا «ایمیل مقصد آزمایشی» را در تنظیمات ذخیره کنید.');
  const { sendTemplateEmail } = await import('../modules/email/provider.js');
  const result = await sendTemplateEmail({ to, template: 'test', userId: req.auth!.user.id, transactional: true });
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'email.test_send',
    entityType: 'settings', entityId: 'email', after: { ok: result.ok, provider: result.provider }, ip: req.ip,
  });
  ok(res, {
    ok: result.ok,
    message: result.ok
      ? (result.provider === 'console' ? 'در حالت شبیه‌ساز توسعه رندر شد (ارسال واقعی انجام نشد)؛ هاست SMTP تنظیم کنید تا واقعاً ارسال شود.' : 'ایمیل آزمایشی ارسال شد.')
      : (result.error ?? 'ارسال ناموفق بود.'),
    provider: result.provider,
    devPreview: result.devPreview,
  });
}));

settingsRouter.get('/email/logs', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
  const rows = await q<any>('SELECT id, user_id, to_email, purpose, subject, provider, status, error, created_at, sent_at FROM email_logs ORDER BY created_at DESC LIMIT ?', [limit]);
  const total = await one<{ c: number }>('SELECT COUNT(*) AS c FROM email_logs');
  // Bodies are never returned here even when log_body is on — the list is for
  // delivery diagnostics, and bodies may contain one-time links.
  ok(res, rows.map((r) => ({
    id: r.id, userId: r.user_id, to: r.to_email, purpose: r.purpose, subject: r.subject,
    provider: r.provider, status: r.status, error: r.error, createdAt: r.created_at, sentAt: r.sent_at,
  })), { total: Number(total?.c ?? 0) });
}));

/* --------------------------------- domain --------------------------------- */

/**
 * Domain self-check. This does NOT buy a domain or configure DNS automatically;
 * it validates configuration consistency and reachability and returns precise
 * manual steps when something is missing.
 */

/* ----------------------------- domain migration --------------------------- */

const domainMigrationSchema = z.object({
  newDomain: z.string().min(3).max(253),
  serverIp: z.string().max(64).optional().default(''),
  mailHost: z.string().max(63).optional().default('mail'),
  includeWww: z.boolean().optional().default(true),
  includeApiSubdomain: z.boolean().optional().default(false),
  apiSubdomain: z.string().max(253).optional().default('api'),
  dkimTxt: z.string().max(4000).optional().default(''),
  dmarcRua: z.string().max(200).optional().default(''),
  ttl: z.number().int().min(60).max(86400).optional().default(3600),
});

settingsRouter.post('/domain-migration/preview', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const body = domainMigrationSchema.parse(req.body ?? {});
  const preview = await buildDomainMigrationPreview(body);
  // zone file can be large-ish but is text; return metadata + zoneFile.
  ok(res, preview);
}));

settingsRouter.post('/domain-migration/zone', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const body = domainMigrationSchema.parse(req.body ?? {});
  const preview = await buildDomainMigrationPreview(body);
  const filename = `${preview.newDomain}.zone.txt`;
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="${filename}"`);
  res.send(preview.zoneFile);
}));

settingsRouter.post('/domain-migration/apply', requirePermission('settings.edit'), rateLimit({ windowMs: 60_000, max: 5, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = domainMigrationSchema.extend({
    confirm: z.string().max(80),
    rewriteUserEmails: z.boolean().optional().default(true),
    rewriteMailboxRecords: z.boolean().optional().default(true),
  }).parse(req.body ?? {});
  const result = await applyDomainMigration({
    ...body,
    confirm: body.confirm,
    rewriteUserEmails: body.rewriteUserEmails,
    rewriteMailboxRecords: body.rewriteMailboxRecords,
  });
  await writeAudit({
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.fullName,
    action: 'settings.domain_migration_apply',
    entityType: 'setting',
    entityId: 'domain',
    after: { newDomain: result.newDomain, appliedSettingKeys: result.appliedSettingKeys, rewrittenUsers: result.rewrittenUsers, rewrittenMailboxes: result.rewrittenMailboxes },
    ip: req.ip,
  });
  ok(res, result);
}));

settingsRouter.get('/domain-check', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const primary = (await getString('domain.primary')).replace(/^https?:\/\//, '').replace(/\/$/, '');
  const api = (await getString('domain.api')).replace(/^https?:\/\//, '').replace(/\/$/, '');
  const publicUrl = await getString('domain.public_url');
  const sslMode = await getString('domain.ssl_mode');
  const proxy = await getString('domain.proxy_provider');
  const targetIp = await getString('domain.dns_target_ip');

  const checks: { key: string; label: string; status: 'ok' | 'warning' | 'error'; message: string }[] = [];

  checks.push(primary
    ? { key: 'domain.primary', label: 'دامنه اصلی', status: 'ok', message: primary }
    : { key: 'domain.primary', label: 'دامنه اصلی', status: 'warning', message: 'دامنه اصلی تنظیم نشده است؛ سامانه با IP یا دامنه موقت در دسترس است.' });

  if (publicUrl && !/^https:\/\//.test(publicUrl)) {
    checks.push({ key: 'domain.public_url', label: 'نشانی عمومی', status: 'error', message: 'نشانی عمومی باید با https شروع شود.' });
  } else if (publicUrl) {
    checks.push({ key: 'domain.public_url', label: 'نشانی عمومی', status: 'ok', message: publicUrl });
  }

  if (sslMode === 'flexible') {
    checks.push({ key: 'domain.ssl_mode', label: 'حالت SSL', status: 'error', message: 'حالت Flexible امن نیست. Full (strict) را انتخاب کنید.' });
  } else {
    checks.push({ key: 'domain.ssl_mode', label: 'حالت SSL', status: 'ok', message: sslMode });
  }

  if (proxy === 'cloudflare' && !targetIp) {
    checks.push({ key: 'dns', label: 'رکورد DNS', status: 'warning', message: 'IP سرور ثبت نشده است؛ رکورد A را در Cloudflare به IP سرور اشاره دهید.' });
  }

  // Reachability check of the configured public URL (non-fatal).
  if (publicUrl && /^https:\/\//.test(publicUrl)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const response = await fetch(`${publicUrl.replace(/\/$/, '')}/api/health/live`, { signal: controller.signal });
      clearTimeout(timer);
      checks.push({
        key: 'https', label: 'دسترسی HTTPS', status: response.ok ? 'ok' : 'error',
        message: response.ok ? 'سامانه از طریق دامنه عمومی پاسخ می‌دهد.' : `پاسخ نامعتبر از دامنه: HTTP ${response.status}`,
      });
    } catch {
      checks.push({ key: 'https', label: 'دسترسی HTTPS', status: 'warning', message: 'بررسی از داخل سرور انجام شد و پاسخ نگرفت؛ ممکن است DNS یا فایروال هنوز آماده نباشد.' });
    }
  }

  ok(res, {
    checks,
    expected: {
      aRecord: primary ? [{ type: 'A', name: '@', value: targetIp || '<IP سرور>' }] : [],
      apiRecord: api ? [{ type: 'A', name: api, value: targetIp || '<IP سرور>' }] : [],
      acme: 'گواهی Let\'s Encrypt روی سرور با certbot نصب می‌شود؛ Cloudflare را روی Full (strict) نگه دارید.',
    },
    steps: [
      'دامنه را از یک ثبت‌کننده معتبر تهیه کنید و Nameserverهای Cloudflare را در پنل ثبت‌کننده تنظیم کنید.',
      'در Cloudflare رکورد A با نام @ به IP سرور و در صورت نیاز رکورد A برای زیردامنه API بسازید.',
      'برای رکوردهای وب و API وضعیت Proxy را روشن نگه دارید (نارنجی).',
      'SSL/TLS را روی Full (strict) تنظیم کنید و گواهی مبدأ را با certbot نصب کنید.',
      'در Nginx، server_name را به دامنه تغییر دهید و سرویس را ری‌استارت کنید.',
      'نشانی عمومی و دامنه API را در همین صفحه ذخیره کنید و دوباره بررسی کنید.',
    ],
  });
}));

/* --------------------------------- health --------------------------------- */

/** Technical status shown inside the admin panel. */
settingsRouter.get('/system-health', requirePermission('system.view'), asyncRoute(async (_req, res) => {
  const migrations = await one<{ c: number }>('SELECT COUNT(*) AS c FROM schema_migrations');
  const lastMigration = await one<{ name: string; applied_at: string }>(
    'SELECT name, applied_at FROM schema_migrations ORDER BY name DESC LIMIT 1',
  );
  const counts = await q<{ name: string; c: number }>(`SELECT 'services' AS name, COUNT(*) AS c FROM services
    UNION ALL SELECT 'requests', COUNT(*) FROM requests
    UNION ALL SELECT 'customers', COUNT(*) FROM users WHERE kind = 'customer' AND (is_anonymous IS NULL OR is_anonymous = 0)
    UNION ALL SELECT 'staff', COUNT(*) FROM users WHERE kind <> 'customer'
    UNION ALL SELECT 'invoices', COUNT(*) FROM invoices
    UNION ALL SELECT 'payments', COUNT(*) FROM payments`).catch(() => [] as any);

  const { backupStatus } = await import('../modules/system/backup.js');
  ok(res, {
    version: env.version,
    environment: env.nodeEnv,
    driver: env.dbDriver,
    uptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    migrations: { count: Number(migrations?.c ?? 0), last: lastMigration },
    records: Object.fromEntries(counts.map((r: { name: string; c: number }) => [r.name, Number(r.c)])),
    backup: await backupStatus(),
    sms: { enabled: await getBool('sms.enabled'), provider: await getString('sms.provider') },
    payment: {
      online: await getBool('payments.enabled'),
      gateways: await availableProviders(),
    },
    settingsLastUpdated: (await adminSettingsView()).lastUpdated,
  });
}));

/** Export settings without secrets (safe for backups and migration). */
settingsRouter.get('/export', requirePermission('settings.view'), asyncRoute(async (_req, res) => {
  const view = await adminSettingsView();
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="pishkan-settings-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify({
    exportedAt: new Date().toISOString(),
    version: env.version,
    values: Object.fromEntries(view.settings.filter((s) => !s.isSecret).map((s) => [s.key, s.value])),
    secretsOmitted: view.settings.filter((s) => s.isSecret).map((s) => s.key),
  }, null, 2));
}));

settingsRouter.post('/import', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
    confirmCritical: z.boolean().optional(),
  }).parse(req.body);
  const result = await updateSettings(body.values as Record<string, unknown>, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip }, { confirmCritical: body.confirmCritical });
  ok(res, { updated: result.updated });
}));

settingsRouter.post('/maintenance-mode', requirePermission('settings.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ enabled: z.boolean(), message: z.string().max(500).optional() }).parse(req.body);
  if (body.enabled && req.auth!.user.kind !== 'admin') throw forbidden('فقط مدیر کل می‌تواند حالت تعمیرات را فعال کند.');
  await updateSettings(
    { 'maintenance.mode': body.enabled, ...(body.message ? { 'maintenance.message': body.message } : {}) },
    { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip },
  );
  ok(res, { message: body.enabled ? 'حالت تعمیرات فعال شد.' : 'حالت تعمیرات غیرفعال شد.' });
}));
