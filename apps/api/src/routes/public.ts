import { Router } from 'express';
import fs from 'node:fs';
import { asyncRoute } from '../http/middleware.js';
import { getBool, getString, publicSettings } from '../modules/settings/service.js';
import { getFile, resolveStoragePath } from '../modules/media/service.js';
import { getServiceBySlug, listCategories, listServices, searchServices } from '../modules/catalog/service.js';
import { env } from '../env.js';
import { one } from '../db/index.js';
import { toPersianDigits } from '../lib/text.js';
import { param } from '../http/params.js';
import { hasPermission } from '../lib/permissions.js';
import { officeScope } from '../lib/scope.js';

export const publicRouter = Router();

/**
 * Self-hosted analytics bootstrap (GA4 / GTM).
 *
 * Served from 'self' so the strict CSP needs no 'unsafe-inline': this file
 * contains the standard dataLayer/gtag bootstrap and loads Google's external
 * loader only for IDs that passed settings validation (G-… / GTM-…). With no
 * IDs configured it returns an empty script. Public pages include it; admin,
 * staff and customer panels never do.
 */
publicRouter.get('/analytics.js', asyncRoute(async (_req, res) => {
  const ga = (await getString('seo.ga_measurement_id').catch(() => '')).trim();
  const gtm = (await getString('seo.gtm_container_id').catch(() => '')).trim();
  const gaValid = /^G-[A-Z0-9]{6,12}$/.test(ga);
  const gtmValid = /^GTM-[A-Z0-9]{4,10}$/.test(gtm);
  let js = '/* Pishkan analytics bootstrap — self-hosted, CSP-safe */\n';
  if (gtmValid) {
    // GTM wins when both are set: double-loading would double-count visits.
    js += `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});`
      + `var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';`
      + `j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;`
      + `f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${gtm}');\n`;
  } else if (gaValid) {
    js += `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}`
      + `window.gtag=gtag;gtag('js',new Date());gtag('config','${ga}',{anonymize_ip:true});`
      + `var s=document.createElement('script');s.async=true;`
      + `s.src='https://www.googletagmanager.com/gtag/js?id=${ga}';document.head.appendChild(s);\n`;
  }
  res.setHeader('content-type', 'application/javascript; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=300');
  res.send(js);
}));

publicRouter.get('/cities', asyncRoute(async (_req, res) => {
  res.json({ ok: true, data: await (await import('../db/index.js')).q('SELECT id, name, province FROM cities WHERE is_active=1 ORDER BY province,name') });
}));

/** Everything the web app needs before the user logs in. */
publicRouter.get('/bootstrap', asyncRoute(async (req, res) => {
  // 30 s browser reuse (never shared caches, never longer) so a hard reload
  // in the same minute does not re-download 65 KB of public settings;
  // maintenance enforcement and the watchdog are server-side and unaffected.
  res.setHeader('cache-control', 'private, max-age=30, stale-while-revalidate=60');
  const settings = await publicSettings();
  const categories = await listCategories();
  const [popular, newest] = await Promise.all([
    listServices({ onlyPublic: true, pageSize: 8, customerId: req.auth?.user.id }),
    listServices({ onlyPublic: true, pageSize: 6, sort: 'newest', customerId: req.auth?.user.id }),
  ]);

  const [serviceCount, customerCount, completedCount] = await Promise.all([
    one<{ c: number }>('SELECT COUNT(*) AS c FROM services WHERE is_published = 1'),
    one<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE kind = 'customer'"),
    one<{ c: number }>("SELECT COUNT(*) AS c FROM requests WHERE status = 'completed'"),
  ]);

  const authMethods = {
    staffOtp:await getBool('auth.staff_otp_enabled'),
    otp: await getBool('auth.customer_otp_enabled'),
    password: await getBool('auth.customer_password_enabled'),
    registrationOpen: await getBool('auth.customer_registration_open'),
    passwordReset: await getBool('auth.allow_customer_password_reset'),
  };

  res.json({
    ok: true,
    data: {
      version: env.version,
      settings,
      categories,
      popularServices: popular.items,
      newestServices: newest.items,
      stats: {
        services: Number(serviceCount?.c ?? 0),
        customers: Number(customerCount?.c ?? 0),
        completedRequests: Number(completedCount?.c ?? 0),
      },
      authMethods,
      maintenance: await getBool('maintenance.mode'),
      assistant: {
        enabled: await getBool('assistant.enabled'),
        name: await getString('assistant.name'),
        welcome: await getString('assistant.welcome'),
        disclaimer: await getString('assistant.disclaimer'),
      },
    },
  });
}));

publicRouter.get('/settings', asyncRoute(async (_req, res) => {
  res.json({ ok: true, data: await publicSettings() });
}));

publicRouter.get('/categories', asyncRoute(async (_req, res) => {
  res.json({ ok: true, data: await listCategories() });
}));

publicRouter.get('/services', asyncRoute(async (req, res) => {
  const result = await listServices({
    onlyPublic: true,
    categorySlug: typeof req.query.category === 'string' ? req.query.category : undefined,
    search: typeof req.query.q === 'string' ? req.query.q : undefined,
    sort: ['order', 'newest', 'price_asc', 'price_desc'].includes(String(req.query.sort))
      ? (req.query.sort as 'order' | 'newest' | 'price_asc' | 'price_desc')
      : undefined,
    page: Number(req.query.page ?? 1),
    pageSize: Number(req.query.pageSize ?? 24),
    customerId: req.auth?.user.id,
  });
  res.json({ ok: true, data: result.items, meta: { total: result.total, page: result.page, pageSize: result.pageSize } });
}));

publicRouter.get('/services/:slug', asyncRoute(async (req, res) => {
  const service = await getServiceBySlug(param(req, 'slug'));
  const canViewAdmin = Boolean(req.auth && req.auth.user.kind !== 'customer' && hasPermission(req.auth.permissions, 'services.view'));
  const isCustomOwner = Boolean(req.auth?.user.kind === 'customer' && service?.ownerCustomerId === req.auth.user.id);
  const canViewPrivateCustom = Boolean(req.auth && officeScope(req.auth) && canViewAdmin);
  if (!service || (!service.isPublished && !canViewAdmin && !isCustomOwner)) {
    return res.status(404).json({ ok: false, error: { code: 'not_found', message: 'خدمت یافت نشد.' } });
  }
  // Custom services are private to their owner and authorized office staff.
  if (service.isCustom && !isCustomOwner && !canViewPrivateCustom) {
    return res.status(404).json({ ok: false, error: { code: 'not_found', message: 'خدمت یافت نشد.' } });
  }
  res.json({
    ok: true,
    data: {
      ...service,
      acceptingRequests: service.acceptingRequests && (await getBool('services.accepting_requests')),
      showPrices: await getBool('services.show_prices_publicly'),
    },
  });
}));

publicRouter.get('/search', asyncRoute(async (req, res) => {
  const query = String(req.query.q ?? '').trim();
  if (query.length < 2) return res.json({ ok: true, data: [], meta: { query } });
  const results = await searchServices(query, { limit: Number(req.query.limit ?? 8), customerId: req.auth?.user.id });
  res.json({ ok: true, data: results, meta: { query, count: results.length } });
}));

/** Public status page (no sensitive information). */
publicRouter.get('/status', asyncRoute(async (_req, res) => {
  const showPublic = await getBool('maintenance.healthcheck_public');
  if (!showPublic) return res.status(404).json({ ok: false, error: { code: 'not_found', message: 'صفحه وضعیت غیرفعال است.' } });
  const row = await one<{ c: number }>('SELECT COUNT(*) AS c FROM services WHERE is_published = 1');
  res.json({
    ok: true,
    data: {
      status: 'operational',
      version: env.version,
      services: Number(row?.c ?? 0),
      office: {
        name: await getString('office.name'),
        phone: await getString('office.phone'),
        workingHours: await getString('office.working_hours'),
        supportPhone: toPersianDigits(await getString('maintenance.support_phone')),
      },
      maintenance: await getBool('maintenance.mode'),
      message: await getString('maintenance.message'),
      checkedAt: new Date().toISOString(),
    },
  });
}));

/** Public brand logo (the file pointed to by `site.logo_file_id`). */
publicRouter.get('/brand-asset/logo', asyncRoute(async (_req, res) => {
  const fileId = (await getString('site.logo_file_id')).trim();
  if (!fileId) return res.status(404).json({ ok: false, error: { code: 'not_found', message: 'لوگویی تنظیم نشده است.' } });
  const file = await getFile(fileId).catch(() => null);
  if (!file || !String(file.mime ?? '').startsWith('image/')) {
    return res.status(404).json({ ok: false, error: { code: 'not_found', message: 'لوگو یافت نشد.' } });
  }
  const absolute = resolveStoragePath(file.storage_key);
  if (!fs.existsSync(absolute)) return res.status(404).json({ ok: false, error: { code: 'not_found', message: 'لوگو یافت نشد.' } });
  res.setHeader('content-type', file.mime);
  res.setHeader('content-disposition', 'inline');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('cache-control', 'public, max-age=300');
  if (file.sha256) res.setHeader('etag', `"logo-${file.sha256.slice(0, 32)}"`);
  fs.createReadStream(absolute).on('error', () => { if (!res.headersSent) res.status(500).end(); }).pipe(res);
}));
