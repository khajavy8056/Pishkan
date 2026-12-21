import { officeScope } from '../lib/scope.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { created, ok, pagination } from '../http/respond.js';
import { tx, one, q, run, nowIso } from '../db/index.js';
import {
  archiveService, createCategory, createCustomService, createService, getServiceById,
  listCategories, listServices, updateCategory, updateService,
} from '../modules/catalog/service.js';
import { hasPermission } from '../lib/permissions.js';
import { getBool, getNumber } from '../modules/settings/service.js';
import { writeAudit } from '../modules/audit/service.js';
import { notifyRole, notifyUser } from '../modules/notifications/service.js';
import { createInvoice, voidInvoice } from '../modules/accounting/service.js';
import { addEvent, createRequest, getRequest } from '../modules/requests/service.js';
import { id } from '../lib/crypto.js';
import { param } from '../http/params.js';
import type { Request, Response } from 'express';
import { renderArtworkPng } from '../modules/catalog/artwork-render.js';
import { deletePreset, formFieldSchema, listPresets, savePreset } from '../modules/catalog/presets.js';
import { buildServicesWorkbook, applyServicesImport, previewServicesImport } from '../modules/catalog/pricing-excel.js';
import { archiveTimedService, listTimedServices, saveTimedService } from '../modules/catalog/timed-services.js';
import {
  applyFullServicesImport, buildFullServicesWorkbook, parseSections, previewFullServicesImport,
  SECTION_KEYS, SECTION_META,
} from '../modules/catalog/service-excel.js';
import multer from 'multer';

export const catalogRouter = Router();

/* ---------------------------- generated artwork --------------------------- */

/**
 * `GET /api/catalog/artwork/:file` and `/category/:file`
 *
 * A service or category created after the current APK was cut has no bundled
 * picture, so the app asks here and gets a WebP drawn from the slug itself
 * (see `artwork-render.ts`). Deliberately **before** `requireAuth`: the same
 * URL is used by the web panel and by <img> tags, and the picture contains
 * nothing but a colour and a generic glyph — no customer data.
 *
 * Cached hard: the bytes for a slug never change, so a phone fetches each one
 * once, ever.
 */
const ARTWORK_MAX_AGE = 'public, max-age=31536000, immutable';

async function sendArtwork(req: Request, res: Response, category: boolean) {
  const raw = String(req.params.file ?? '');
  const match = /^([a-z0-9][a-z0-9-]{0,79})\.webp$/.exec(raw);
  if (!match) {
    res.status(404).end();
    return;
  }
  const slug = match[1];
  const row = await one<{ title: string; categorySlug: string | null }>(
    category
      ? 'SELECT title, slug AS categorySlug FROM service_categories WHERE slug = ?'
      : `SELECT s.title AS title, c.slug AS categorySlug
           FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
          WHERE s.slug = ?`,
    [slug],
  );
  // Fail loudly rather than drawing art for a slug the catalogue does not
  // have: otherwise a typo silently produces a plausible-looking tile.
  if (!row) {
    res.status(404).end();
    return;
  }
  const png = await renderArtworkPng({
    slug,
    title: row.title ?? '',
    categorySlug: row.categorySlug ?? '',
    category,
    size: 320,
  });
  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Cache-Control', ARTWORK_MAX_AGE);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(png);
}

catalogRouter.get('/artwork/category/:file', asyncRoute(async (req, res) => sendArtwork(req, res, true)));
catalogRouter.get('/artwork/:file', asyncRoute(async (req, res) => sendArtwork(req, res, false)));

catalogRouter.use(requireAuth);

catalogRouter.get('/admin/timed-services', requirePermission('services.view'), asyncRoute(async (_req, res) => {
  ok(res, await listTimedServices({ admin: true }));
}));
catalogRouter.put('/admin/timed-services/:serviceId', requirePermission('services.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    title: z.string().max(180), shortDescription: z.string().max(500).optional(), description: z.string().max(5000).optional(),
    startsAt: z.string().min(1), endsAt: z.string().min(1), order: z.number().int().min(1).max(15).optional(),
    priority: z.number().int().min(1).max(10000).optional(), showWeb: z.boolean().optional(), showApp: z.boolean().optional(),
    showBeforeStart: z.boolean().optional(), showAfterEnd: z.boolean().optional(), image: z.string().max(1000).nullable().optional(),
    icon: z.string().max(1000).nullable().optional(), actionLabel: z.string().max(80).optional(), statusText: z.string().max(100).optional(),
    timerFormat: z.enum(['days_hours_minutes_seconds','days_hours','hours_minutes']).optional(), appearance: z.record(z.string(), z.unknown()).optional(),
    webImageUrl: z.string().max(1000).nullable().optional(), appImageUrl: z.string().max(1000).nullable().optional(),
    app3dImageUrl: z.string().max(1000).nullable().optional(), sourceUrl: z.string().max(1000).nullable().optional(),
    sourceTitle: z.string().max(240).optional(), verifiedAt: z.string().nullable().optional(),
    verificationStatus: z.enum(['unverified','verified']).optional(), isTestData: z.boolean().optional(), enabled: z.boolean().optional(),
  }).parse(req.body);
  const serviceId = param(req, 'serviceId');
  await saveTimedService(serviceId, body, req.auth!.user.id);
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'timed_service.save', entityType: 'service', entityId: serviceId, after: body, ip: req.ip });
  ok(res, (await listTimedServices({ admin: true })).find((item) => item.serviceId === serviceId));
}));
catalogRouter.delete('/admin/timed-services/:serviceId', requirePermission('services.edit'), asyncRoute(async (req, res) => {
  const serviceId = param(req, 'serviceId');
  await archiveTimedService(serviceId);
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'timed_service.archive', entityType: 'service', entityId: serviceId, ip: req.ip });
  ok(res, { archived: true });
}));

catalogRouter.post('/cities', requirePermission('services.edit'), asyncRoute(async (req,res) => {
  const body=z.object({name:z.string().min(2).max(80),province:z.string().min(2).max(80)}).parse(req.body);
  const cityId=id('city');
  await run('INSERT INTO cities(id,name,province) VALUES(?,?,?)',[cityId,body.name.trim(),body.province.trim()]);
  created(res,{id:cityId,...body});
}));

/* ------------------------------ admin: read ------------------------------- */

catalogRouter.get('/admin/categories', requirePermission('categories.view'), asyncRoute(async (_req, res) => {
  ok(res, await listCategories({ includeInactive: true }));
}));

catalogRouter.get('/admin/services', requirePermission('services.view'), asyncRoute(async (req, res) => {
  const { page, pageSize } = pagination(req, { pageSize: 30 });
  const result = await listServices({
    page, pageSize,
    categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    sort: 'order',
  });
  ok(res, result.items, { total: result.total, page, pageSize });
}));

/* --------------------- admin: اکسل قیمت و زمان خدمات --------------------- */
// «اسلاگ» ستون ثابت است؛ فقط قیمت و مدت و تنظیمات فوری از فایل خوانده می‌شود.
const pricingImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!/\.xlsx$/i.test(file.originalname)) {
      return cb(badRequest('فقط فایل .xlsx ساخته‌شده توسط خروجی «پیکان» پذیرفته می‌شود.'));
    }
    cb(null, true);
  },
}).single('file');

/** `GET /api/catalog/admin/services/export` — خروجی اکسل قیمت/زمان/فوری همه خدمات */
catalogRouter.get('/admin/services/export', requirePermission('services.edit'), asyncRoute(async (_req, res) => {
  const file = await buildServicesWorkbook();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="pishkan-services-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file);
}));

/**
 * `POST /api/catalog/admin/services/import?mode=dry-run|apply`
 * پیش‌فرض dry-run است: فقط گزارش تغییرات. با mode=apply اگر حتی یک ردیف خطا
 * داشته باشد کل عملیات لغو می‌شود و هیچ چیزی تغییر نمی‌کند (و پیش از اعمال،
 * یک نسخه پشتیبان فقط‌دیتابیس ساخته می‌شود).
 */
catalogRouter.post('/admin/services/import', requirePermission('services.edit'), (req, res, next) => {
  pricingImportUpload(req, res, (err: any) => {
    if (err) return next(err);
    (async () => {
      const file = (req as any).file as Express.Multer.File | undefined;
      if (!file) throw badRequest('فایلی انتخاب نشده است.');
      const apply = String(req.query.mode ?? 'dry-run') === 'apply';
      if (apply) {
        const result = await applyServicesImport(file.buffer, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
        ok(res, result);
      } else {
        ok(res, await previewServicesImport(file.buffer));
      }
    })().catch(next);
  });
});

/* ------------------ admin: اکسل کامل خدمات (همهٔ بخش‌ها) ------------------ */
// خروجی چندبرگه‌ای با انتخاب بخش‌ها؛ ورودی بخش‌ها را خودکار از سرستون‌ها تشخیص
// می‌دهد و می‌تواند خدمت تازه بسازد. جزئیات قرارداد در service-excel.ts.
const fullImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!/\.xlsx$/i.test(file.originalname)) {
      return cb(badRequest('فقط فایل .xlsx ساخته‌شده توسط خروجی «پیکان» پذیرفته می‌شود.'));
    }
    cb(null, true);
  },
}).single('file');

/** `GET /api/catalog/admin/services/full-export?sections=base,pricing,…` */
catalogRouter.get('/admin/services/full-export', requirePermission('services.edit'), asyncRoute(async (req, res) => {
  const sections = parseSections(req.query.sections);
  const file = await buildFullServicesWorkbook(sections);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="pishkan-services-full-${sections.join('-')}-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file);
}));

/** `GET /api/catalog/admin/services/full-export/sections` — فهرست بخش‌های قابل انتخاب */
catalogRouter.get('/admin/services/full-export/sections', requirePermission('services.edit'), asyncRoute(async (_req, res) => {
  ok(res, SECTION_KEYS.map((key) => ({ key, ...SECTION_META[key] })));
}));

/** `POST /api/catalog/admin/services/full-import?mode=dry-run|apply` */
catalogRouter.post('/admin/services/full-import', requirePermission('services.edit'), (req, res, next) => {
  fullImportUpload(req, res, (err: any) => {
    if (err) return next(err);
    (async () => {
      const file = (req as any).file as Express.Multer.File | undefined;
      if (!file) throw badRequest('فایلی انتخاب نشده است.');
      const apply = String(req.query.mode ?? 'dry-run') === 'apply';
      if (apply) {
        const result = await applyFullServicesImport(file.buffer, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
        ok(res, result);
      } else {
        ok(res, await previewFullServicesImport(file.buffer));
      }
    })().catch(next);
  });
});

catalogRouter.get('/admin/services/:id', requirePermission('services.view'), asyncRoute(async (req, res) => {
  const service = await getServiceById(param(req, 'id'));
  if (!service) throw notFound('خدمت یافت نشد.');
  const stats = await one<{ total: number; open: number; revenue: number }>(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN status NOT IN ('completed','cancelled','rejected') THEN 1 ELSE 0 END) AS open,
       0 AS revenue
     FROM requests WHERE service_id = ?`, [service.id],
  );
  const revenue = req.auth!.user.roleCode === 'technical_lead' ? null : await one<{ total: number }>(
    `SELECT COALESCE(SUM(p.amount),0) AS total FROM payments p JOIN invoices i ON i.id = p.invoice_id
     WHERE i.service_id = ? AND i.purpose='service' AND p.purpose <> 'wallet_topup' AND p.status = 'confirmed'`, [service.id],
  );
  ok(res, { ...service, stats: { total: Number(stats?.total ?? 0), open: Number(stats?.open ?? 0), revenue: revenue ? Number(revenue.total ?? 0) : null } });
}));

/* --------------------------- admin: field palette -------------------------- */

/**
 * `GET /api/catalog/admin/form-field-presets?q=`
 *
 * The «فیلدهای آماده» palette. Three sources merged (built-in shapes, every
 * field the catalogue already defines, and what this office saved on purpose) —
 * see `modules/catalog/presets.ts` for why a scan rather than a maintained list.
 *
 * `q` is searched the way the service catalogue is searched, i.e. after Persian
 * normalisation, so «ملي» finds «ملی» and a key typed in English works too.
 */
catalogRouter.get('/admin/form-field-presets', requirePermission('services.view'), asyncRoute(async (req, res) => {
  const items = await listPresets({
    query: typeof req.query.q === 'string' ? req.query.q : '',
    limit: Number(req.query.limit ?? 80),
  });
  ok(res, items, { total: items.length });
}));

/**
 * `POST /api/catalog/admin/form-field-presets`
 *
 * Make a field the office just wrote reusable *now*, before the service is even
 * saved. `source` becomes `manual`, which is also the rank: the deliberate
 * standard for a key wins over whatever drifted into the catalogue.
 */
catalogRouter.post('/admin/form-field-presets', requirePermission('services.edit'), asyncRoute(async (req, res) => {
  const preset = await savePreset(req.body, { id: req.auth!.user.id });
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'field-preset.save',
    entityType: 'form_field_preset', entityId: preset.key, after: { key: preset.key, label: preset.label, type: preset.type }, ip: req.ip,
  });
  created(res, preset);
}));

/** Only a saved preset can be deleted; the catalogue's own fields are the scan's. */
catalogRouter.delete('/admin/form-field-presets/:key', requirePermission('services.edit'), asyncRoute(async (req, res) => {
  await deletePreset(param(req, 'key'));
  ok(res, { message: 'فیلد آماده حذف شد.' });
}));

/* ------------------------------ admin: write ------------------------------ */

// `formFieldSchema` lives in `modules/catalog/presets.ts` and is imported here,
// so a palette entry can never be something the service schema would reject.

const serviceSeoSchema = z.object({
  metaTitle: z.string().max(120).optional(),
  metaDescription: z.string().max(320).optional(),
  keywords: z.union([z.array(z.string().max(60)).max(30), z.string().max(500)]).optional(),
  focusKeyword: z.string().max(80).optional(),
  h1Title: z.string().max(140).optional(),
  canonicalUrl: z.string().max(500).optional(),
  robotsIndex: z.boolean().optional(),
  robotsFollow: z.boolean().optional(),
  ogTitle: z.string().max(120).optional(),
  ogDescription: z.string().max(320).optional(),
  ogImage: z.string().max(1000).optional(),
  twitterCard: z.enum(['summary', 'summary_large_image']).optional(),
  aiSummary: z.string().max(1200).optional(),
  faq: z.array(z.object({
    question: z.string().max(300),
    answer: z.string().max(2000),
  })).max(20).optional(),
}).passthrough().optional();

const serviceGuideSchema = z.object({
  intro: z.string().max(6000).optional(),
  whoCanApply: z.array(z.string().max(300)).max(15).optional(),
  prepare: z.array(z.string().max(300)).max(15).optional(),
  steps: z.array(z.object({
    title: z.string().min(1).max(200),
    description: z.string().max(1000).optional(),
  })).max(20).optional(),
  tips: z.array(z.string().max(400)).max(20).optional(),
  warnings: z.array(z.string().max(400)).max(10).optional(),
  durationNote: z.string().max(500).optional(),
  costNote: z.string().max(500).optional(),
}).passthrough().optional();

const serviceSchema = z.object({
  title: z.string().min(3).max(200).optional(),
  slug: z.string().max(80).optional(),
  categoryId: z.string().nullable().optional(),
  summary: z.string().max(300).optional(),
  description: z.string().max(8000).optional(),
  image: z.string().max(500).nullable().optional(),
  icon: z.string().max(500).nullable().optional(),
  form: z.array(formFieldSchema).optional(),
  documents: z.array(z.object({
    key: z.string().min(2).max(41).optional(),
    title: z.string().min(2).max(200),
    required: z.boolean().default(false),
    note: z.string().max(300).optional(),
    documentType: z.string().max(40).optional(),
  })).optional(),
  workflow: z.array(z.object({
    title: z.string().min(2).max(200),
    description: z.string().max(1000).optional(),
    role: z.string().max(60).optional(),
    requiresDocument: z.boolean().optional(),
    requiresVerificationCode: z.boolean().optional(),
    kind: z.enum(['action', 'waiting_customer', 'waiting_organization', 'followup', 'delivery']).optional(),
  })).optional(),
  coverage: z.enum(['nationwide','cities']).optional(),
  cityIds: z.array(z.string()).max(2000).optional(),
  urgentEnabled: z.boolean().optional(),
  urgentPercent: z.number().int().min(0).max(500).optional(),
  urgentMinutes: z.number().int().min(1).max(5_256_000).optional(),
  urgentDays: z.number().int().min(1).max(3650).optional(),
  urgentCapacity: z.number().int().min(0).max(1000).optional(),
  baseFee: z.number().min(0).max(10_000_000_000).optional(),
  discountPercent: z.number().min(0).max(100).optional(),
  estimatedMinutes: z.number().int().min(1).max(5_256_000).optional(),
  estimatedDays: z.number().int().min(1).max(3650).optional(),
  paymentMethods: z.array(z.enum(['online', 'wallet'])).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  contactNotice: z.string().max(500).nullable().optional(),
  hasExternalCosts: z.boolean().optional(),
  requiresManagerApproval: z.boolean().optional(),
  requiresVerificationCode: z.boolean().optional(),
  externalCostsNote: z.string().max(1000).nullable().optional(),
  externalCostItems: z.array(z.object({
    title: z.string().min(2).max(200),
    amount: z.number().min(0).max(10_000_000_000),
  })).max(20).optional(),
  isPublished: z.boolean().optional(),
  acceptingRequests: z.boolean().optional(),
  needsReview: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
  seo: serviceSeoSchema,
  guide: serviceGuideSchema,
});

catalogRouter.post('/categories', requirePermission('categories.create'), asyncRoute(async (req, res) => {
  const body = z.object({
    title: z.string().min(2).max(120),
    description: z.string().max(500).optional(),
    icon: z.string().max(500).optional(),
    color: z.string().max(20).optional(),
    image: z.string().max(500).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
  }).parse(req.body);
  const categoryId = await createCategory(body, { id: req.auth!.user.id, name: req.auth!.user.fullName });
  created(res, { id: categoryId });
}));

catalogRouter.patch('/categories/:id', requirePermission('categories.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    title: z.string().min(2).max(120).optional(),
    description: z.string().max(500).optional(),
    icon: z.string().max(500).optional(),
    color: z.string().max(20).optional(),
    image: z.string().max(500).optional(),
    sortOrder: z.number().int().optional(),
    isActive: z.boolean().optional(),
  }).parse(req.body);
  await updateCategory(param(req, 'id'), body, { id: req.auth!.user.id, name: req.auth!.user.fullName });
  ok(res, { message: 'دسته‌بندی به‌روزرسانی شد.' });
}));

catalogRouter.post('/services', requirePermission('services.create'), asyncRoute(async (req, res) => {
  const body = serviceSchema.parse(req.body);
  if (!body.title) throw badRequest('عنوان خدمت الزامی است.');
  const service = await createService(body as any, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  created(res, service);
}));

catalogRouter.patch('/services/:id', requirePermission('services.edit'), asyncRoute(async (req, res) => {
  const body = serviceSchema.parse(req.body);
  const service = await updateService(param(req, 'id'), body as any, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  ok(res, service);
}));

catalogRouter.delete('/services/:id', requirePermission('services.delete'), asyncRoute(async (req, res) => {
  await archiveService(param(req, 'id'), { id: req.auth!.user.id, name: req.auth!.user.fullName });
  ok(res, { message: 'خدمت بایگانی شد. پرونده‌های قبلی دست‌نخورده می‌مانند.' });
}));

/* ------------------------------ custom services --------------------------- */

catalogRouter.get('/custom-services', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  const isCustomer = auth.user.kind === 'customer';
  if (!isCustomer && !hasPermission(auth.permissions, 'services.view')) throw forbidden();
  const rows = await q<any>(
    `SELECT s.*, o.id AS offer_id, o.status AS offer_status, o.amount AS offer_amount, o.expires_at,
            c.full_name AS customer_name
     FROM services s
     LEFT JOIN custom_service_offers o ON o.service_id = s.id
     LEFT JOIN users c ON c.id = s.owner_customer_id
     WHERE s.is_custom = 1 ${isCustomer ? 'AND s.owner_customer_id = ?' : ''}
     ORDER BY s.created_at DESC LIMIT 200`,
    isCustomer ? [auth.user.id] : [],
  );
  ok(res, rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    customerId: r.owner_customer_id,
    customerName: r.customer_name,
    baseFee: Number(r.base_fee),
    discountPercent: Number(r.discount_percent),
    offerId: r.offer_id,
    offerStatus: r.offer_status,
    offerAmount: r.offer_amount === null ? null : Number(r.offer_amount),
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  })));
}));

/** Create a private service + offer + invoice for a specific customer. */
catalogRouter.post('/custom-services', requirePermission('services.create'), asyncRoute(async (req, res) => {
  const body = z.object({
    customerId: z.string().min(3),
    title: z.string().min(3).max(200),
    description: z.string().min(10).max(5000),
    summary: z.string().max(300).optional(),
    coverage: z.enum(['nationwide','cities']).optional(),
  cityIds: z.array(z.string()).max(2000).optional(),
  urgentEnabled: z.boolean().optional(),
  urgentPercent: z.number().int().min(0).max(500).optional(),
  urgentMinutes: z.number().int().min(1).max(5_256_000).optional(),
  urgentDays: z.number().int().min(1).max(3650).optional(),
  urgentCapacity: z.number().int().min(0).max(1000).optional(),
  baseFee: z.number().min(0),
    discountPercent: z.number().min(0).max(100).optional(),
    estimatedMinutes: z.number().int().min(1).max(5_256_000).optional(),
    estimatedDays: z.number().int().min(1).max(3650).optional(),
    documents: z.array(z.object({ key: z.string().min(2).max(41).optional(), title: z.string().min(2).max(200), required: z.boolean() })).optional(),
    workflow: z.array(z.object({
      title: z.string().min(2).max(200),
      description: z.string().max(500).optional(),
      role: z.string().max(60).optional(),
      requiresDocument: z.boolean().optional(),
      requiresVerificationCode: z.boolean().optional(),
      kind: z.enum(['action', 'waiting_customer', 'waiting_organization', 'followup', 'delivery']).optional(),
    })).optional(),
    form: z.array(formFieldSchema).optional(),
    message: z.string().max(1000).optional(),
    expiryHours: z.number().int().min(1).max(720).optional(),
    createInvoice: z.boolean().optional(),
    hasExternalCosts: z.boolean().optional(),
    requiresManagerApproval: z.boolean().optional(),
    requiresVerificationCode: z.boolean().optional(),
    externalCostsNote: z.string().max(1000).nullable().optional(),
    externalCostItems: z.array(z.object({
      title: z.string().min(2).max(200),
      amount: z.number().min(0).max(10_000_000_000),
    })).max(20).optional(),
    /** Creator takes the case after acceptance instead of the free pool. */
    assignToCreator: z.boolean().optional(),
    /** Linked customer intake this offer answers, when converted from one. */
    customRequestId: z.string().min(3).optional(),
  }).parse(req.body);

  const service = await createCustomService(body, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  const expiryHours = body.expiryHours ?? await getNumber('services.custom_offer_expiry_hours');
  const expiresAt = new Date(Date.now() + expiryHours * 3_600_000).toISOString();

  const amount = Math.round(body.baseFee - (body.baseFee * (body.discountPercent ?? 0)) / 100);
  let invoiceId: string | null = null;
  let offerInvoice: { number: string; total: number } | null = null;
  if (body.createInvoice !== false && amount > 0) {
    const invoice = await createInvoice({
      customerId: body.customerId,
      serviceId: service.id,
      kind: 'custom',
      title: `پیشنهاد خدمت اختصاصی: ${body.title}`,
      items: [{ title: body.title, qty: 1, unitPrice: body.baseFee, amount: body.baseFee }],
      discount: Math.round((body.baseFee * (body.discountPercent ?? 0)) / 100),
      notes: 'این فاکتور برای خدمت اختصاصی صادر شده است و پس از تأیید مشتری قابل پرداخت است.',
    }, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
    invoiceId = invoice!.id;
    offerInvoice = { number: invoice!.number, total: invoice!.total };
  }

  const offerId = id('off');
  await run(
    `INSERT INTO custom_service_offers (id, service_id, customer_id, invoice_id, amount, status, message, expires_at, created_by, created_at, assign_to_creator)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    [offerId, service.id, body.customerId, invoiceId, amount, body.message ?? null, expiresAt, req.auth!.user.id, nowIso(), body.assignToCreator ? 1 : 0],
  );
  if (body.customRequestId) {
    await run(
      `UPDATE custom_requests SET status = 'priced', offer_id = ?, handled_by = ?, updated_at = ?
       WHERE id = ? AND customer_id = ? AND status = 'pending'`,
      [offerId, req.auth!.user.id, nowIso(), body.customRequestId, body.customerId],
    );
  }

  await notifyUser(body.customerId, {
    title: 'پیشنهاد خدمت اختصاصی',
    body: `${body.title} — مبلغ ${amount.toLocaleString('fa-IR')} ریال`,
    kind: 'info',
    link: '/app/custom-offers',
    eventType: offerInvoice ? 'invoice_created' : 'request',
    idempotencyKey: `custom-offer:${offerId}`,
    sms: offerInvoice
      ? { eventCode: 'invoice_created', variables: { invoice_number: offerInvoice.number, amount: String(offerInvoice.total) } }
      : { eventCode: 'custom_offer', variables: { service_title: body.title, amount: String(amount) } },
    smsAdditional: offerInvoice ? [{ eventCode: 'custom_offer', variables: {
      service_title: body.title, amount: String(offerInvoice.total),
    } }] : [],
  }).catch(() => undefined);

  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'custom_service.create',
    entityType: 'service', entityId: service.id, after: { customerId: body.customerId, amount, invoiceId }, ip: req.ip,
  });

  created(res, { service, offerId, invoiceId, amount, expiresAt });
}));

catalogRouter.get('/offers', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  const rows = await q<any>(
    `SELECT o.*, s.title, s.description, s.slug, u.full_name AS customer_name
     FROM custom_service_offers o JOIN services s ON s.id = o.service_id JOIN users u ON u.id = o.customer_id
     ${auth.user.kind === 'customer' ? 'WHERE o.customer_id = ?' : !officeScope(auth) ? 'WHERE o.created_by = ?' : ''} ORDER BY o.created_at DESC LIMIT 100`,
    auth.user.kind === 'customer' || !officeScope(auth) ? [auth.user.id] : [],
  );
  ok(res, rows.map((r) => ({
    id: r.id,
    serviceId: r.service_id,
    serviceSlug: r.slug,
    title: r.title,
    description: r.description,
    customerName: r.customer_name,
    amount: Number(r.amount),
    status: r.status,
    message: r.message,
    invoiceId: r.invoice_id,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    expired: r.expires_at ? new Date(r.expires_at).getTime() < Date.now() : false,
  })));
}));

/** Customer accepts the offer: a request is created and the workflow starts. */
catalogRouter.post('/offers/:id/accept', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden();
  const result = await tx(async()=>{
  await run('UPDATE custom_service_offers SET status=status WHERE id=?',[param(req,'id')]);
  const offer = await one<any>('SELECT * FROM custom_service_offers WHERE id = ? AND customer_id = ?', [param(req, 'id'), req.auth!.user.id]);
  if (!offer) throw notFound('پیشنهاد یافت نشد.');
  if (offer.status !== 'pending') throw conflict('این پیشنهاد قبلاً بررسی شده است.');
  if (offer.expires_at && new Date(offer.expires_at).getTime() < Date.now()) {
    await run('UPDATE custom_service_offers SET status = ? WHERE id = ? AND status = \'pending\'', ['expired', offer.id]);
    return { expired: true as const };
  }

  const service = await getServiceById(offer.service_id);
  if (!service) throw notFound('خدمت یافت نشد.');

  // A custom service has no public booking form; collect the service's required fields.
  const body = z.object({
    formData: z.record(z.string(), z.any()).default({}),
    paymentMethod: z.string().optional(),
  }).parse(req.body ?? {});

  const request = await createRequest({
    serviceId: service.id,
    existingInvoiceId: offer.invoice_id ?? undefined,
    customerId: req.auth!.user.id,
    formData: body.formData,
    paymentMethod: body.paymentMethod,
  }, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });

  await run('UPDATE custom_service_offers SET status = ?, decided_at = ?, request_id = ? WHERE id = ?', ['accepted', nowIso(), request?.id ?? null, offer.id]);
  if (request) {
    await addEvent({
      requestId: request.id, type: 'system', message: 'مشتری پیشنهاد خدمت اختصاصی را تأیید کرد.',
      actorId: req.auth!.user.id, actorName: req.auth!.user.fullName,
    });
    if (offer.assign_to_creator && offer.created_by && request.assignedTo !== offer.created_by) {
      // The defining expert chose to run this case themselves; only skip the
      // pool when they are still an active staff account.
      const creator = await one<any>("SELECT id FROM users WHERE id = ? AND kind IN ('staff','admin') AND status = 'active'", [offer.created_by]);
      if (creator) {
        const { assignRequest } = await import('../modules/requests/service.js');
        await assignRequest(request.id, offer.created_by, { id: 'system', name: 'واگذاری به کارشناس تعریف‌کننده' }).catch(() => undefined);
        const { notifyUser: notifyCreator } = await import('../modules/notifications/service.js');
        await notifyCreator(offer.created_by, {
          title: 'پروندهٔ اختصاصی به شما واگذار شد',
          sms: { eventCode: 'custom_assigned', variables: { service_title: service.title } },
          body: `${service.title} — مشتری پیشنهاد شما را تأیید کرد و انجام آن با شماست.`,
          kind: 'success',
          link: `/staff/requests/${request.id}`,
        }).catch(() => undefined);
      }
    }
  }
  return { expired: false as const, request };
  });
  if (result.expired) throw conflict('مهلت این پیشنهاد به پایان رسیده است.');
  ok(res, { request: result.request, message: 'پیشنهاد تأیید شد و گردش کار آغاز شد.' });
}));

catalogRouter.post('/offers/:id/decline', asyncRoute(async (req, res) => {
  const body = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
  const result = await tx(async () => {
    await run('UPDATE custom_service_offers SET status = status WHERE id = ?', [param(req, 'id')]);
    const offer = await one<any>('SELECT * FROM custom_service_offers WHERE id = ?', [param(req, 'id')]);
    if (!offer) throw notFound('پیشنهاد یافت نشد.');
    const isOwner = req.auth!.user.kind === 'customer' && offer.customer_id === req.auth!.user.id;
    if (!isOwner && !hasPermission(req.auth!.permissions, 'services.edit')) throw forbidden();
    if (offer.status !== 'pending') throw conflict('این پیشنهاد قبلاً بررسی شده است.');
    if (offer.expires_at && new Date(offer.expires_at).getTime() < Date.now()) {
      await run('UPDATE custom_service_offers SET status = ? WHERE id = ? AND status = \'pending\'', ['expired', offer.id]);
      return { expired: true as const };
    }
    if (offer.invoice_id) await voidInvoice(offer.invoice_id, body.reason ?? 'رد پیشنهاد خدمت اختصاصی', { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
    const changed = await run('UPDATE custom_service_offers SET status = ?, decided_at = ?, message = ? WHERE id = ? AND status = \'pending\'', ['declined', nowIso(), body.reason ?? offer.message, offer.id]);
    if (!changed.changes) throw conflict('این پیشنهاد قبلاً بررسی شده است.');
    return { expired: false as const, offer, declinedByCustomer: isOwner };
  });
  if (result.expired) throw conflict('مهلت این پیشنهاد به پایان رسیده است.');
  const { offer } = result;
  if (result.declinedByCustomer) {
    const staffNotice = {
      title: 'مشتری پیشنهاد خدمت اختصاصی شما را رد کرد',
      sms: { eventCode: 'custom_offer_declined' as const, variables: { decision: 'رد کرد' } },
      body: body.reason ?? '',
      kind: 'warning' as const,
      link: '/admin/custom-services',
      idempotencyKey: `custom-offer-declined:${offer.id}:customer`,
    };
    if (offer.created_by) await notifyUser(offer.created_by, staffNotice).catch(() => undefined);
    else await notifyRole(['super_admin', 'manager'], staffNotice).catch(() => undefined);
  } else {
    await notifyUser(offer.customer_id, {
      title: 'پیشنهاد خدمت اختصاصی رد شد',
      sms: { eventCode: 'custom_offer_rejected', variables: { result: 'رد شد' } },
      body: body.reason ?? '',
      kind: 'warning',
      link: '/app/custom-offers',
      idempotencyKey: `custom-offer-declined:${offer.id}:office`,
    }).catch(() => undefined);
  }
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'custom_offer.decline',
    entityType: 'offer', entityId: offer.id, after: { reason: body.reason }, ip: req.ip,
  });
  ok(res, { message: 'پیشنهاد رد شد.' });
}));

/** Public catalogue for logged-in customers (includes their private services). */
/* ------------------- customer-initiated custom requests ------------------- */

const CUSTOM_REQUEST_LABELS: Record<string, string> = {
  pending: 'در دست بررسی', priced: 'قیمت‌گذاری شده', rejected: 'رد شده', cancelled: 'لغوشده',
};

function mapCustomRequest(r: any) {
  return {
    id: r.id, customerId: r.customer_id, customerName: r.customer_name ?? null,
    customerMobile: r.customer_mobile ?? null,
    title: r.title, description: r.description, status: r.status,
    statusLabel: CUSTOM_REQUEST_LABELS[r.status] ?? r.status,
    staffNote: r.staff_note, offerId: r.offer_id,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

/** A customer describes a need that is not in the public catalogue. */
catalogRouter.post('/custom-requests', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden('ثبت درخواست اختصاصی از پنل مشتری انجام می‌شود.');
  if (!(await getBool('services.allow_custom_services'))) {
    throw badRequest('درخواست خدمت اختصاصی در حال حاضر فعال نیست.');
  }
  const body = z.object({
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().min(10).max(4000),
  }).parse(req.body);
  const requestId = id('cur');
  const now = nowIso();
  await run(
    `INSERT INTO custom_requests (id, customer_id, title, description, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
    [requestId, req.auth!.user.id, body.title, body.description, now, now],
  );
  await notifyRole(['super_admin', 'manager', 'service_expert'], {
    title: 'درخواست اختصاصی تازه از مشتری',
    sms: { eventCode: 'custom_request_new', variables: { request_title: body.title } },
    body: `${req.auth!.user.fullName}: «${body.title}» — در بخش خدمت اختصاصی آن را قیمت‌گذاری کنید.`,
    kind: 'info',
    link: '/staff/custom-services',
    idempotencyKey: `custom-request:${requestId}`,
  }).catch(() => undefined);
  created(res, mapCustomRequest({
    id: requestId, customer_id: req.auth!.user.id, title: body.title, description: body.description,
    status: 'pending', staff_note: null, offer_id: null, created_at: now, updated_at: now,
  }));
}));

catalogRouter.get('/custom-requests', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (auth.user.kind === 'customer') {
    const rows = await q<any>(
      'SELECT * FROM custom_requests WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100',
      [auth.user.id],
    );
    return ok(res, rows.map(mapCustomRequest));
  }
  if (!hasPermission(auth.permissions, 'services.create') && !officeScope(auth)) throw forbidden();
  const rows = await q<any>(
    `SELECT cr.*, u.full_name AS customer_name, u.mobile AS customer_mobile
     FROM custom_requests cr JOIN users u ON u.id = cr.customer_id
     ORDER BY CASE cr.status WHEN 'pending' THEN 0 ELSE 1 END, cr.created_at DESC LIMIT 200`,
  );
  ok(res, rows.map(mapCustomRequest));
}));

catalogRouter.post('/custom-requests/:id/reject', requirePermission('services.create'), asyncRoute(async (req, res) => {
  const body = z.object({ note: z.string().trim().min(3).max(1000) }).parse(req.body);
  const row = await one<any>('SELECT * FROM custom_requests WHERE id = ?', [param(req, 'id')]);
  if (!row) throw notFound('درخواست اختصاصی یافت نشد.');
  if (row.status !== 'pending') throw conflict('این درخواست قبلاً تعیین تکلیف شده است.');
  await run(
    `UPDATE custom_requests SET status = 'rejected', staff_note = ?, handled_by = ?, updated_at = ? WHERE id = ?`,
    [body.note, req.auth!.user.id, nowIso(), row.id],
  );
  await notifyUser(row.customer_id, {
    title: 'نتیجهٔ بررسی درخواست اختصاصی شما',
    body: `«${row.title}»: ${body.note}`,
    kind: 'warning', link: '/app/offers',
    idempotencyKey: `custom-request-rejected:${row.id}`,
    sms: { eventCode: 'custom_request_result', variables: { result: 'رد شد' } },
  }).catch(() => undefined);
  ok(res, mapCustomRequest({ ...row, status: 'rejected', staff_note: body.note }));
}));

catalogRouter.post('/custom-requests/:id/cancel', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden();
  const row = await one<any>('SELECT * FROM custom_requests WHERE id = ? AND customer_id = ?', [param(req, 'id'), req.auth!.user.id]);
  if (!row) throw notFound('درخواست اختصاصی یافت نشد.');
  if (row.status !== 'pending') throw conflict('فقط درخواست در دست بررسی قابل لغو است.');
  await run(`UPDATE custom_requests SET status = 'cancelled', updated_at = ? WHERE id = ?`, [nowIso(), row.id]);
  ok(res, mapCustomRequest({ ...row, status: 'cancelled' }));
}));

catalogRouter.get('/mine', asyncRoute(async (req, res) => {
  const result = await listServices({ onlyPublic: true, customerId: req.auth!.user.id, pageSize: 100 });
  ok(res, result.items.filter((s) => s.isCustom));
}));

/** Estimated price preview, used by the customer booking form. */
catalogRouter.get('/services/:id/quote', asyncRoute(async (req, res) => {
  const service = await getServiceById(param(req, 'id'));
  if (!service) throw notFound('خدمت یافت نشد.');
  const canViewAdmin = req.auth!.user.kind !== 'customer' && hasPermission(req.auth!.permissions, 'services.view');
  const isCustomOwner = req.auth!.user.kind === 'customer' && service.ownerCustomerId === req.auth!.user.id;
  const canViewPrivateCustom = officeScope(req.auth!) && canViewAdmin;
  if ((!service.isPublished && !canViewAdmin && !isCustomOwner) || (service.isCustom && !canViewPrivateCustom && !isCustomOwner)) {
    throw notFound('خدمت یافت نشد.');
  }
  const taxPercent = await getNumber('accounting.tax_percent');
  const tax = Math.round((service.finalFee * taxPercent) / 100);
  ok(res, {
    serviceId: service.id,
    baseFee: service.baseFee,
    discountPercent: service.discountPercent,
    discount: service.baseFee - service.finalFee,
    taxPercent,
    tax,
    total: service.finalFee + tax,
    estimatedDays: service.estimatedDays,
    needsReview: service.needsReview,
    acceptingRequests: service.acceptingRequests && (await getBool('services.accepting_requests')),
    paymentMethods: service.paymentMethods,
  });
}));
