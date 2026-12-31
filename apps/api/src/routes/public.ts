import { Router } from 'express';
import fs from 'node:fs';
import { asyncRoute } from '../http/middleware.js';
import { getBool, getString, publicSettings } from '../modules/settings/service.js';
import { getFile, resolveStoragePath } from '../modules/media/service.js';
import { getServiceBySlug, listCategories, listServices, searchServices } from '../modules/catalog/service.js';
import { timedServiceWindow, listTimedServices, watchTimedService, unwatchTimedService, isTimedServiceWatched, statusFor } from '../modules/catalog/timed-services.js';
import { one } from '../db/index.js';
import { param } from '../http/params.js';
import { hasPermission } from '../lib/permissions.js';
import { officeScope } from '../lib/scope.js';
import { readDomainMigrationState, isMigrationActive, probeDomain, writeDomainMigrationState } from '../modules/domain/migration-state.js';
import { newYearOffer } from '../modules/promo/new-year.js';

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

/**
 * The New Year corner card's offer.
 *
 * Public and cacheable for a minute: it carries nothing but the code the office
 * chose to advertise, its percentage and its window. `active` is the only field
 * the client needs to decide whether to render the card at all, and it is true
 * only while the code can actually be redeemed — see `modules/promo/new-year.ts`.
 */
publicRouter.get('/new-year', asyncRoute(async (_req, res) => {
  const offer = await newYearOffer();
  res.setHeader('cache-control', 'public, max-age=60');
  res.json({
    ok: true,
    data: {
      enabled: offer.enabled,
      active: offer.active,
      code: offer.active || offer.reason === 'scheduled' ? offer.code : null,
      percent: offer.percent,
      title: offer.title,
      minAmount: offer.minAmount,
      startsAt: offer.startsAt,
      expiresAt: offer.expiresAt,
      reason: offer.reason,
    },
  });
}));

publicRouter.get('/cities', asyncRoute(async (_req, res) => {
  res.json({ ok: true, data: await (await import('../db/index.js')).q('SELECT id, name, province FROM cities WHERE is_active=1 ORDER BY province,name') });
}));

/** One-time/public download link for the generated DNS zone file (used during migration). */
publicRouter.get('/domain-migration/zone/:token', asyncRoute(async (req, res) => {
  const token = String(req.params.token || '').trim();
  const state = readDomainMigrationState();
  const expected = String(state.zoneDownloadToken || '').trim();
  if (!token || !expected || token !== expected) {
    res.status(404).type('text/plain; charset=utf-8').send('Not found');
    return;
  }

  const filePath = String(state.zoneFilePath || '').trim();
  const isCompleted = state.status === 'completed';

  // After migration is completed and file was already downloaded, remove/disable.
  if (isCompleted && state.zoneDownloadedAt) {
    try { if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* ignore */ }
    res.status(404).type('text/plain; charset=utf-8').send('Not found');
    return;
  }

  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).type('text/plain; charset=utf-8').send('Not found');
    return;
  }

  const name = `${state.newDomain || 'domain'}.zone.txt`;
  const content = fs.readFileSync(filePath, 'utf8');

  // Mark as downloaded.
  try {
    writeDomainMigrationState({ ...state, zoneDownloadedAt: state.zoneDownloadedAt || new Date().toISOString() });
  } catch { /* ignore */ }

  // If migration is already completed, clean up file after serving.
  if (isCompleted) {
    try { fs.unlinkSync(filePath); } catch { /* ignore */ }
  }

  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="${name.replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
  res.setHeader('cache-control', 'no-store');
  res.send(content);
}));

/** Public migration status for the old-domain holding page / progress UI. */
publicRouter.get('/domain-migration/status', asyncRoute(async (req, res) => {
  const state = readDomainMigrationState();
  let next = state;

  // While waiting for DNS/SSL, probe the new domain and update status.
  if (state.status === 'waiting_dns' && state.newDomain) {
    const probe = await probeDomain(state.newDomain);
    const checks = { dnsOk: probe.dnsOk, httpsOk: probe.httpsOk, checkedAt: new Date().toISOString(), message: probe.message };
    if (probe.httpsOk) {
      next = {
        ...state,
        status: 'completed',
        completedAt: state.completedAt || new Date().toISOString(),
        currentStep: 'completed',
        progressPercent: 100,
        checks,
        steps: (state.steps || []).map((s) => {
          if (s.key === 'wait_dns') return { ...s, status: 'done', message: probe.message, at: new Date().toISOString() };
          if (s.key === 'finalize') return { ...s, status: 'done', message: 'Completed', at: new Date().toISOString() };
          if (s.status === 'pending' || s.status === 'running') return { ...s, status: 'done', at: s.at || new Date().toISOString() };
          return s;
        }),
      };
      try { writeDomainMigrationState(next); } catch { /* ignore */ }
    } else {
      next = { ...state, checks };
      try { writeDomainMigrationState(next); } catch { /* ignore */ }
    }
  }

  // Cleanup zone file once migration is completed and the file was downloaded.
  if (next.status === 'completed' && next.zoneDownloadedAt && next.zoneFilePath) {
    try {
      if (fs.existsSync(next.zoneFilePath)) {
        fs.unlinkSync(next.zoneFilePath);
      }
    } catch { /* ignore */ }
  }

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase().split(',')[0].trim().split(':')[0];
  const oldDomainNorm = String(next.oldDomain || '').toLowerCase().trim();
  const newDomainNorm = String(next.newDomain || '').toLowerCase().trim();
  const isOldHost = !!oldDomainNorm && (host === oldDomainNorm || host === `www.${oldDomainNorm}`);
  const isNewHost = !!newDomainNorm && (host === newDomainNorm || host === `www.${newDomainNorm}`);

  // Scheduled display window for old-domain migration page (Tehran time).
  // Default: 2026-12-10 00:00:00+03:30 -> 18:55:00+03:30. Can be overridden via
  // migration state fields scheduleStartAt/scheduleEndAt (ISO strings).
  const stateAny = next as any;
  const scheduleStartMsRaw = Date.parse(String(stateAny.scheduleStartAt || '2026-12-09T20:30:00Z'));
  const scheduleEndMsRaw = Date.parse(String(stateAny.scheduleEndAt || '2026-12-10T15:25:00Z'));
  const scheduleStartMs = Number.isFinite(scheduleStartMsRaw) ? scheduleStartMsRaw : Date.parse('2026-12-09T20:30:00Z');
  const scheduleEndMs = Number.isFinite(scheduleEndMsRaw) ? scheduleEndMsRaw : Date.parse('2026-12-10T15:25:00Z');
  const nowMs = Date.now();
  const hasScheduleOverride = !!(stateAny.scheduleStartAt || stateAny.scheduleEndAt);
  const isTakpishkhanMigration = newDomainNorm === 'takpishkhan.com' || newDomainNorm === 'www.takpishkhan.com';
  const inScheduledWindow = (isTakpishkhanMigration || hasScheduleOverride) && nowMs < scheduleEndMs;
  const scheduledPercent = Math.max(0, Math.min(100, Math.round(((Math.min(nowMs, scheduleEndMs) - scheduleStartMs) / (scheduleEndMs - scheduleStartMs)) * 100)));

  let showMigrationPage = isMigrationActive(next) && isOldHost;
  let showMovedPage = next.status === 'completed' && isOldHost;
  let progressPercent = typeof next.progressPercent === 'number' ? next.progressPercent : 0;
  let displayStatus = next.status;

  // If migration is completed but we are still before the scheduled reveal time,
  // keep showing migration page on old domain with time-based progress.
  if (isOldHost && (next.status === 'completed' || isMigrationActive(next)) && inScheduledWindow) {
    showMigrationPage = true;
    showMovedPage = false;
    progressPercent = scheduledPercent;
    displayStatus = 'running';
  }

  // After scheduled window, if migration completed, show moved page.
  if (isOldHost && next.status === 'completed' && !inScheduledWindow) {
    showMigrationPage = false;
    showMovedPage = true;
    progressPercent = 100;
    displayStatus = 'completed';
  }

  // During scheduled window, redirect new domain to old domain (old domain shows transfer progress).
  const redirectNewToOld = !!(
    inScheduledWindow
    && isNewHost
    && !isOldHost
    && oldDomainNorm
    && newDomainNorm
    && oldDomainNorm !== newDomainNorm
    && (next.status === 'completed' || isMigrationActive(next))
  );

  res.setHeader('cache-control', 'no-store');
  res.json({
    ok: true,
    data: {
      active: isMigrationActive(next),
      status: displayStatus,
      oldDomain: next.oldDomain || '',
      newDomain: next.newDomain || '',
      startedAt: next.startedAt || null,
      updatedAt: next.updatedAt || null,
      completedAt: next.completedAt || null,
      error: next.error || null,
      currentStep: next.currentStep || null,
      progressPercent,
      steps: (next.steps || []).map((s) => ({ key: s.key, label: s.label, status: s.status, message: s.message || '', at: s.at || null })),
      checks: next.checks || null,
      zoneFilePath: next.zoneFilePath || null,
      zoneDownloadUrl: next.zoneDownloadUrl || null,
      host,
      isOldHost,
      isNewHost,
      showMigrationPage,
      showMovedPage,
      redirectNewToOld,
      redirectToOldUrl: redirectNewToOld ? `https://${next.oldDomain}` : null,
      schedule: {
        startAt: new Date(scheduleStartMs).toISOString(),
        endAt: new Date(scheduleEndMs).toISOString(),
        now: new Date(nowMs).toISOString(),
        timeBasedProgress: inScheduledWindow,
      },
    },
  });
}));

/** Everything the web app needs before the user logs in. */
publicRouter.get('/bootstrap', asyncRoute(async (req, res) => {
  // 30 s browser reuse (never shared caches, never longer) so a hard reload
  // in the same minute does not re-download 65 KB of public settings;
  // maintenance enforcement and the watchdog are server-side and unaffected.
  res.setHeader('cache-control', 'private, max-age=30, stale-while-revalidate=60');
  const settings = await publicSettings();
  // A category with no published service is an empty shelf: public surfaces
  // hide it until the office adds a service to it. Admin screens still list it.
  const categories = (await listCategories()).filter((category) => category.serviceCount > 0);
  const [popular, newest] = await Promise.all([
    listServices({ onlyPublic: true, pageSize: 8, customerId: req.auth?.user.id }),
    listServices({ onlyPublic: true, pageSize: 6, sort: 'newest', customerId: req.auth?.user.id }),
  ]);

  const [serviceCount, customerCount, completedCount] = await Promise.all([
    one<{ c: number }>('SELECT COUNT(*) AS c FROM services WHERE is_published = 1'),
    one<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE kind = 'customer' AND (is_anonymous IS NULL OR is_anonymous = 0)"),
    one<{ c: number }>("SELECT COUNT(*) AS c FROM requests WHERE status = 'completed'"),
  ]);

  const authMethods = {
    staffOtp:await getBool('auth.staff_otp_enabled'),
    otp: true,
    password: false,
    registrationOpen: await getBool('auth.customer_registration_open'),
    passwordReset: false,
  };

  res.json({
    ok: true,
    data: {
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
  res.json({ ok: true, data: (await listCategories()).filter((category) => category.serviceCount > 0) });
}));

publicRouter.get('/timed-services', asyncRoute(async (req, res) => {
  const audience = req.query.audience === 'app' ? 'app' : 'web';
  res.setHeader('Cache-Control', 'no-store');
  // One live display switch controls both landing surfaces. Keep the endpoint
  // authoritative so cached clients and the website's polling rail agree.
  if (!(await getBool('landing.timed_services_enabled'))) {
    res.json({ ok: true, data: [] });
    return;
  }
  res.json({ ok: true, data: await listTimedServices({ audience }) });
}));

/** «خبرم کن»: remember the interest so the next window can announce itself. */
publicRouter.post('/timed-services/:serviceId/watch', asyncRoute(async (req, res) => {
  if (!req.auth) {
    return res.status(401).json({ ok: false, error: { code: 'unauthorized', message: 'برای اطلاع‌رسانی از فعال‌شدن دوباره، وارد حساب کاربری شوید.' } });
  }
  await watchTimedService(param(req, 'serviceId'), req.auth.user.id);
  res.json({ ok: true, data: { watching: true } });
}));

publicRouter.delete('/timed-services/:serviceId/watch', asyncRoute(async (req, res) => {
  if (!req.auth) {
    return res.status(401).json({ ok: false, error: { code: 'unauthorized', message: 'وارد حساب کاربری شوید.' } });
  }
  await unwatchTimedService(param(req, 'serviceId'), req.auth.user.id);
  res.json({ ok: true, data: { watching: false } });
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
  const timed = await timedServiceWindow(service.id);
  const now = Date.now();
  const preRegistration = Boolean(timed && timed.enabled && !timed.archived_at
    && timed.show_before_start && now < Date.parse(timed.starts_at) && now < Date.parse(timed.ends_at));
  // The window itself drives the page after expiry: the detail stays public
  // for search engines, but registration is closed and the customer is offered
  // the «خبرم کن» callback instead of a dead submit button.
  const timedStatus = timed && timed.enabled && !timed.archived_at
    ? statusFor({ starts_at: timed.starts_at, ends_at: timed.ends_at, archived_at: timed.archived_at })
    : null;
  const timedClosed = timedStatus === 'ended' || (timed != null && (!timed.enabled || Boolean(timed.archived_at)));
  res.json({
    ok: true,
    data: {
      ...service,
      acceptingRequests: service.acceptingRequests && (await getBool('services.accepting_requests')) && !timedClosed,
      showPrices: await getBool('services.show_prices_publicly'),
      preRegistration,
      preRegistrationUntil: preRegistration ? timed.starts_at : null,
      timedStatus,
      timedStartsAt: timed?.starts_at ?? null,
      timedEndsAt: timed?.ends_at ?? null,
      watching: await isTimedServiceWatched(service.id, req.auth?.user.id),
    },
  });
}));

publicRouter.get('/search', asyncRoute(async (req, res) => {
  const query = String(req.query.q ?? '').trim();
  if (query.length < 2) return res.json({ ok: true, data: [], meta: { query } });
  const results = await searchServices(query, { limit: Number(req.query.limit ?? 8), customerId: req.auth?.user.id });
  res.json({ ok: true, data: results, meta: { query, count: results.length } });
}));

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
