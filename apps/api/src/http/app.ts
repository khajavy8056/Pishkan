import { automationRouter } from '../routes/automation.js';
import { officeRouter } from '../routes/office.js';
import { payrollRouter } from '../routes/payroll.js';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../env.js';
import { resolveSession } from '../modules/auth/service.js';
import { errorHandler, notFoundHandler, requestId, rateLimit, captureRouteMount, safeRouteDiagnostic } from './middleware.js';
import { forbidden } from './errors.js';
import { getBool, getString } from '../modules/settings/service.js';
import { healthRouter } from '../routes/health.js';
import { publicRouter } from '../routes/public.js';
import { authRouter } from '../routes/auth.js';
import { catalogRouter } from '../routes/catalog.js';
import { requestsRouter } from '../routes/requests.js';
import { customersRouter } from '../routes/customers.js';
import { staffRouter } from '../routes/staff.js';
import { shiftsRouter } from '../routes/shifts.js';
import { accountingRouter } from '../routes/accounting.js';
import { messagesRouter } from '../routes/messages.js';
import { settingsRouter } from '../routes/settings.js';
import { maintenanceRouter } from '../routes/maintenance.js';
import { filesRouter } from '../routes/files.js';
import { documentsRouter } from '../routes/documents.js';
import { assistantRouter } from '../routes/assistant.js';
import { toursRouter } from '../routes/tours.js';
import { dashboardRouter } from '../routes/dashboard.js';
import { systemRouter } from '../routes/system.js';
import { paymentsRouter } from '../routes/payments.js';
import { captchaRouter } from '../routes/captcha.js';
import { walletRouter } from '../routes/wallet.js';
import { monitoringRouter } from '../routes/monitoring.js';
import { discountsRouter } from '../routes/discounts.js';
import { referralsRouter } from '../routes/referrals.js';
import { supportRouter } from '../routes/support.js';
import { maintenanceChatRouter } from '../routes/maintenance-chat.js';
import { publicChatRouter } from '../routes/public-chat.js';
import { messengerWebhookRouter } from '../routes/messenger-webhooks.js';
import { pushRouter } from '../routes/push.js';
import { notificationEngineRouter } from '../routes/notification-engine.js';
import { notificationsRouter } from '../routes/notifications.js';
import { mailboxesRouter } from '../routes/mailboxes.js';
import { mobileRouter } from '../routes/mobile.js';
import { blogRouter, blogSeoRouter, publicBlogRouter } from '../routes/blog.js';
import { guardRouter } from '../routes/guard.js';
import { recordRequest } from '../modules/monitoring/metrics.js';
import { routeClass, setDiagnosticReason, setRequestStage } from '../lib/request-context.js';
import { logEvent, setMinimumLevel } from '../modules/logging/service.js';
import { blockedUntil, isExemptAuth } from '../modules/guard/service.js';
import { observeHttpStatus, observeRequestPath, isExploitPath } from '../modules/guard/detectors.js';
import { HttpError } from './errors.js';

function rateLimitConfig() {
  const configured = Number(process.env.RATE_LIMIT_PER_MINUTE ?? 300);
  return { windowMs: 60_000, max: Number.isSafeInteger(configured) && configured > 0 ? configured : 300 };
}

/** Reject cross-site state-changing requests made with cookie auth. */
function originGuard(req: Request, _res: Response, next: NextFunction) {
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!mutating) return next();
  const origin = req.header('origin');
  if (!origin) {
    // Fetch Metadata is supplied by browsers but not by native/server clients.
    if (req.header('sec-fetch-site') === 'cross-site') return next(forbidden('درخواست از مبدأ نامعتبر رد شد.'));
    return next();
  }
  try {
    const parsed = new URL(origin);
    // An Origin is a serialized origin, never a URL with a path or credentials.
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) throw new Error('invalid origin');
    const requestOrigin = new URL(`${req.protocol}://${req.get('host')}`).origin;
    const allowed = new Set(env.corsOrigins.map((o) => { try { return new URL(o).origin; } catch { return ''; } }));
    allowed.add(requestOrigin);
    if (allowed.has(parsed.origin)) return next();
  } catch { /* invalid origin header */ }
  return next(forbidden('درخواست از مبدأ نامعتبر رد شد.'));
}

export async function createApp(): Promise<Express> {
  const app = express();
  app.set('trust proxy', env.trustProxy ? 1 : false);
  app.disable('x-powered-by');

  const customCsp = await import('../modules/settings/service.js')
    .then((m) => m.getString('security.content_security_policy'))
    .catch(() => '');
  const customDirectives = customCsp ? JSON.parse(customCsp) as Record<string, unknown> : null;
  const customUpgrade = customDirectives && ('upgrade-insecure-requests' in customDirectives || 'upgradeInsecureRequests' in customDirectives);
  // Match nginx's own HSTS (pishkan-shared.conf: max-age=31536000) so the
  // edge never sends two conflicting max-age values (was helmet's default
  // 15552000 = 180 days, flagged by the site audit as under one year).
  const hsts = env.isProd && (await getBool('security.hsts').catch(() => true))
    ? { maxAge: 31536000, includeSubDomains: true }
    : false as const;

  // Helmet defaults to upgrade-insecure-requests. On an HTTP LAN origin this
  // upgrades the SPA's own JS/CSS to HTTPS, but the local Windows server does
  // not speak TLS. Keep the upgrade on HTTPS, including trusted TLS proxies.
  // An explicitly configured CSP directive still takes precedence.
  const securityHeaders = (secure: boolean) => helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: customDirectives
        ? { defaultSrc: ["'self'"], ...(!secure && !customUpgrade ? { 'upgrade-insecure-requests': null } : {}), ...customDirectives }
        : {
            'default-src': ["'self'"],
            'img-src': ["'self'", 'data:', 'blob:'],
            'script-src': ["'self'"],
            'style-src': ["'self'", "'unsafe-inline'"],
            'font-src': ["'self'", 'data:'],
            'connect-src': ["'self'"],
            'frame-ancestors': ["'self'"],
            'object-src': ["'none'"],
            'base-uri': ["'self'"],
            'form-action': ["'self'"],
            ...(!secure ? { 'upgrade-insecure-requests': null } : {}),
          },
    },
    crossOriginEmbedderPolicy: false,
    hsts,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  const secureHeaders = securityHeaders(true);
  const httpHeaders = securityHeaders(false);
  app.use((req, res, next) => (req.secure ? secureHeaders : httpHeaders)(req, res, next));

  // Gzip everything compressible (JS/CSS/JSON/HTML/SVG) — before this, the
  // 645 KB entry bundle crossed the wire uncompressed. SSE must stream raw,
  // unbuffered, so the live-notification channel is exempted.
  app.use(compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.path.startsWith('/api/notifications/stream')) return false;
      return compression.filter(req, res);
    },
  }));

  // SEO integrations (GA4/GTM/Enamad) need their exact origins in the CSP.
  // The extension is settings-driven and additive: with nothing configured
  // the strict default stays byte-for-byte unchanged. Analytics bootstrap is
  // a self-hosted script (/api/public/analytics.js), so no 'unsafe-inline'.
  app.use(async (req, res, next) => {
    try {
      const [ga, gtm, enamadEnabled, contactMapEnabled] = await Promise.all([
        getString('seo.ga_measurement_id').catch(() => ''),
        getString('seo.gtm_container_id').catch(() => ''),
        getBool('site.enamad_enabled').catch(() => false),
        req.path.replace(/\/+$/, '') === '/contact' ? getBool('contact.map_enabled').catch(() => true) : Promise.resolve(false),
      ]);
      if (!ga && !gtm && !enamadEnabled && !contactMapEnabled) return next();
      const current = res.getHeader('Content-Security-Policy');
      if (typeof current !== 'string') return next();
      let csp = current;
      const addTo = (directive: string, sources: string[]) => {
        const re = new RegExp(`${directive}\\s([^;]+)`);
        if (re.test(csp)) {
          csp = csp.replace(re, (m, list) => `${directive} ${list} ${sources.filter((s) => !String(list).includes(s)).join(' ')}`.trim());
        } else {
          csp += `; ${directive} ${sources.join(' ')}`;
        }
      };
      if (ga || gtm) {
        addTo('script-src', ['https://www.googletagmanager.com', 'https://www.google-analytics.com']);
        addTo('connect-src', ['https://www.google-analytics.com', 'https://analytics.google.com', 'https://www.googletagmanager.com']);
        addTo('img-src', ['https://www.google-analytics.com', 'https://www.googletagmanager.com']);
      }
      if (enamadEnabled) {
        addTo('img-src', ['https://trustseal.enamad.ir', 'https://logo.enamad.ir']);
        addTo('frame-src', ['https://trustseal.enamad.ir']);
      }
      if (contactMapEnabled) addTo('frame-src', ['https://www.openstreetmap.org']);
      res.setHeader('Content-Security-Policy', csp);
    } catch { /* keep the strict default on any settings read failure */ }
    next();
  });

  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=()');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!req.path.startsWith('/api/health')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Assign correlation before parsers so malformed and oversized bodies also
  // carry an id. No body or query string is copied to diagnostics.
  app.use(requestId);
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(cookieParser());
  app.use((_req, _res, next) => { setRequestStage('api_dispatch'); next(); });

  // CORS for split-origin deployments (web on :5173, api on :3000 in development)
  app.use((req, res, next) => {
    const origin = req.header('origin');
    if (origin && env.corsOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-request-id, idempotency-key');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });

  app.use(originGuard);

  // Bounded process-local API throttle. Deployment docs require a single API
  // process; shared/distributed deployments need an external limiter.
  const { windowMs, max } = rateLimitConfig();
  app.use('/api', rateLimit({ windowMs, max, includePath: false }));

  // Real API telemetry: every call feeds the monitoring counters and the
  // structured log. Query strings are never logged (they may contain tokens).
  const logLevelMinimum = await getString('monitoring.log_level').catch(() => 'INFO');
  setMinimumLevel(logLevelMinimum);
  app.use('/api', (req, res, next) => {
    const started = Date.now();
    // Capture while Express is inside the /api mount; req.path/baseUrl can
    // change again by the time the response finishes.
    const apiPath = req.path;
    res.on('finish', () => {
      const durationMs = Date.now() - started;
      // The live stream is an open connection, not a slow endpoint: recording its
      // minutes as request latency would poison every duration metric in the
      // monitoring panel while telling nobody anything true about the API.
      if (!apiPath.startsWith('/notifications/stream')) recordRequest({ durationMs, status: res.statusCode, path: routeClass(`/api${apiPath}`) });
      if (apiPath.startsWith('/health') || apiPath.startsWith('/notifications/stream')) return;
      if (res.statusCode >= 500 && req.traceErrorCode) return; // errorHandler already recorded it
      // A successful live-log refresh must not create another DEBUG entry in
      // the very list it is refreshing. Failed/denied reads remain visible.
      if (req.method === 'GET' && apiPath === '/monitoring/logs' && res.statusCode < 400) return;
      // Guard detectors: 403/404 bursts per IP (429 is caught in the limiter itself).
      if (!(req as any).guardBlocked && [403, 404].includes(res.statusCode)) {
        observeHttpStatus(res.statusCode, req.ip, req.path, req.method);
      }
      // errorHandler already recorded this rejection, including its code.
      if (res.statusCode >= 400 && req.traceErrorCode) return;
      const isDenied = res.statusCode === 401 || res.statusCode === 403;
      const slow = durationMs >= 2000 && res.statusCode < 400;
      // Normal successful login/logout is intentionally not an operational log.
      if (res.statusCode < 400 && apiPath.startsWith('/auth/')) return;
      const method = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ? req.method : 'OTHER';
      const group = routeClass(`/api${apiPath}`);
      void logEvent({
        level: res.statusCode >= 500 ? 'ERROR' : isDenied ? 'SECURITY' : res.statusCode >= 400 || slow ? 'WARNING' : 'DEBUG',
        category: res.statusCode >= 500 ? 'server' : isDenied ? 'security' : 'api',
        action: res.statusCode >= 500 ? 'api.error' : res.statusCode >= 400 ? 'api.rejected' : slow ? 'api.slow' : 'api.request',
        result: isDenied ? 'denied' : res.statusCode >= 400 ? 'failure' : 'success',
        actorId: req.auth?.user.id, actorName: req.auth?.user.fullName, actorRole: req.auth?.user.roleCode,
        ip: req.ip, requestId: req.requestId, durationMs, errorCode: req.traceErrorCode,
        message: `API ${group}: ${res.statusCode}`,
        details: { stage: 'api', status: res.statusCode, method, routeClass: group, ...safeRouteDiagnostic(req) },
      });
    });
    next();
  });

  // attach session (cookie or bearer)
  app.use(async (req, _res, next) => {
    try {
      const bearer = req.header('authorization')?.replace(/^Bearer\s+/i, '');
      const token = bearer || (req.cookies?.[env.sessionCookie] as string | undefined) || '';
      if (!token && /^\/api\/(?:v1\/)?auth\/me\/?$/.test(req.path)) setDiagnosticReason('session_missing');
      if (token) {
        const ctx = await resolveSession(token, { ip: req.ip, userAgent: req.header('user-agent') });
        if (ctx) {
          req.auth = ctx;
          // Presence heartbeat for fair automatic assignment: at most one
          // write per user per minute, never allowed to fail the request.
          if (ctx.user.kind !== 'customer') {
            const userId = ctx.user.id;
            const now = new Date();
            const staleBefore = new Date(now.getTime() - 60_000).toISOString();
            void import('../db/index.js')
              .then(({ run }) => run(
                'UPDATE users SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)',
                [now.toISOString(), userId, staleBefore],
              ))
              .catch(() => undefined);
          }
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  // Enrollment-gated sessions can only inspect their own status, enroll, defer
  // or log out. This gate precedes every router, including /api/v1 aliases.
  app.use((req, _res, next) => {
    if (!req.auth?.mfaEnrollmentPending || !req.path.startsWith('/api/')) return next();
    const safePath = req.path.replace(/^\/api\/v1\//, '/api/');
    const allowed = new Set([
      'GET /api/auth/me', 'GET /api/auth/mfa/status',
      'POST /api/auth/mfa/setup', 'POST /api/auth/mfa/enable',
      'POST /api/auth/mfa/defer', 'POST /api/auth/mfa/sms/challenge', 'POST /api/auth/mfa/sms/enable', 'POST /api/auth/logout', 'POST /api/auth/logout-all',
    ]);
    if (allowed.has(`${req.method} ${safePath}`)) return next();
    return next(new HttpError(403, 'ابتدا ورود دومرحله‌ای را تنظیم کنید یا در صورت داشتن فرصت، این بار رد کنید.', 'mfa_enrollment_required'));
  });

  /* ------------------------- Takh Pishkhan Guard --------------------------- */
  // Known exploit-path probes are reported even when the path 404s outside /api.
  // Active IP blocks are enforced here; loopback/trusted IPs and (by default)
  // authenticated staff/admin sessions are exempt so the guard can never lock
  // the office out of its own system.
  app.use((req, res, next) => {
    observeRequestPath(req.ip, req.path, req.method);
    void (async () => {
      const until = await blockedUntil(req.ip);
      if (!until) return next();
      if (await isExemptAuth(req.auth)) return next();
      (req as any).guardBlocked = true;
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 1000))));
      next(new HttpError(403, 'دسترسی این نشانی IP به‌طور موقت توسط گارد امنیتی مسدود شده است. بعداً دوباره تلاش کنید.', 'guard_blocked'));
    })().catch(next);
  });

  /* ------------------------------- API routes ------------------------------ */
  app.use('/api',(_req,res,next)=>{res.setHeader('Cache-Control','no-store');next()});
  app.use(['/api/guard','/api/v1/guard'], captureRouteMount(['/api/guard','/api/v1/guard']), guardRouter);
  app.use(['/api/health','/api/v1/health'], captureRouteMount(['/api/health','/api/v1/health']), healthRouter);
  app.use(['/api/public','/api/v1/public'], captureRouteMount(['/api/public','/api/v1/public']), publicRouter);
  app.use(['/api/auth','/api/v1/auth'], captureRouteMount(['/api/auth','/api/v1/auth']), authRouter);
  app.use(['/api/catalog','/api/v1/catalog'], captureRouteMount(['/api/catalog','/api/v1/catalog']), catalogRouter);
  app.use(['/api/automation','/api/v1/automation'], captureRouteMount(['/api/automation','/api/v1/automation']), automationRouter);
  app.use(['/api/office','/api/v1/office'], captureRouteMount(['/api/office','/api/v1/office']), officeRouter);
  app.use(['/api/requests','/api/v1/requests'], captureRouteMount(['/api/requests','/api/v1/requests']), requestsRouter);
  app.use(['/api/customers','/api/v1/customers'], captureRouteMount(['/api/customers','/api/v1/customers']), customersRouter);
  app.use(['/api/staff','/api/v1/staff'], captureRouteMount(['/api/staff','/api/v1/staff']), staffRouter);
  app.use(['/api/shifts','/api/v1/shifts'], captureRouteMount(['/api/shifts','/api/v1/shifts']), shiftsRouter);
  app.use(['/api/accounting','/api/v1/accounting'], captureRouteMount(['/api/accounting','/api/v1/accounting']), accountingRouter);
  app.use(['/api/payroll','/api/v1/payroll'], captureRouteMount(['/api/payroll','/api/v1/payroll']), payrollRouter);
  app.use(['/api/messages','/api/v1/messages'], captureRouteMount(['/api/messages','/api/v1/messages']), messagesRouter);
  app.use(['/api/settings','/api/v1/settings'], captureRouteMount(['/api/settings','/api/v1/settings']), settingsRouter);
  app.use(['/api/files','/api/v1/files'], captureRouteMount(['/api/files','/api/v1/files']), filesRouter);
  app.use(['/api/documents','/api/v1/documents'], captureRouteMount(['/api/documents','/api/v1/documents']), documentsRouter);
  app.use(['/api/assistant','/api/v1/assistant'], captureRouteMount(['/api/assistant','/api/v1/assistant']), assistantRouter);
  app.use(['/api/tours','/api/v1/tours'], captureRouteMount(['/api/tours','/api/v1/tours']), toursRouter);
  app.use(['/api/dashboard','/api/v1/dashboard'], captureRouteMount(['/api/dashboard','/api/v1/dashboard']), dashboardRouter);
  app.use(['/api/system','/api/v1/system'], captureRouteMount(['/api/system','/api/v1/system']), systemRouter);
  app.use(['/api/maintenance','/api/v1/maintenance'], captureRouteMount(['/api/maintenance','/api/v1/maintenance']), maintenanceRouter);
  app.use(['/api/payments','/api/v1/payments'], captureRouteMount(['/api/payments','/api/v1/payments']), paymentsRouter);
  app.use(['/api/captcha','/api/v1/captcha'], captureRouteMount(['/api/captcha','/api/v1/captcha']), captchaRouter);
  app.use(['/api/wallet','/api/v1/wallet'], captureRouteMount(['/api/wallet','/api/v1/wallet']), walletRouter);
  app.use(['/api/monitoring','/api/v1/monitoring'], captureRouteMount(['/api/monitoring','/api/v1/monitoring']), monitoringRouter);
  app.use(['/api/discount-codes','/api/v1/discount-codes'], captureRouteMount(['/api/discount-codes','/api/v1/discount-codes']), discountsRouter);
  app.use(['/api/referrals','/api/v1/referrals'], captureRouteMount(['/api/referrals','/api/v1/referrals']), referralsRouter);
  app.use(['/api/support','/api/v1/support'], captureRouteMount(['/api/support','/api/v1/support']), supportRouter);
  app.use(['/api/maintenance-chat','/api/v1/maintenance-chat'], captureRouteMount(['/api/maintenance-chat','/api/v1/maintenance-chat']), maintenanceChatRouter);
  app.use(['/api/public/chat','/api/v1/public/chat'], captureRouteMount(['/api/public/chat','/api/v1/public/chat']), publicChatRouter);
  app.use(['/api/webhooks/messenger','/api/v1/webhooks/messenger'], captureRouteMount(['/api/webhooks/messenger','/api/v1/webhooks/messenger']), messengerWebhookRouter);
  app.use(['/api/push','/api/v1/push'], captureRouteMount(['/api/push','/api/v1/push']), pushRouter);
  // «مرکز مدیریت اعلان‌ها» — the engine's own surface: devices, queue, providers,
  // per-device test send. Separate from /api/push, which stays the compatibility
  // surface the shipped APKs already call.
  app.use(['/api/notification-engine','/api/v1/notification-engine'], captureRouteMount(['/api/notification-engine','/api/v1/notification-engine']), notificationEngineRouter);
  app.use(['/api/notifications','/api/v1/notifications'], captureRouteMount(['/api/notifications','/api/v1/notifications']), notificationsRouter);
  app.use(['/api/mailboxes','/api/v1/mailboxes'], captureRouteMount(['/api/mailboxes','/api/v1/mailboxes']), mailboxesRouter);
  app.use(['/api/app','/api/v1/app'], captureRouteMount(['/api/app','/api/v1/app']), mobileRouter);
  app.use(['/api/blog','/api/v1/blog'], captureRouteMount(['/api/blog','/api/v1/blog']), blogRouter);
  app.use(['/api/public/blog','/api/v1/public/blog'], captureRouteMount(['/api/public/blog','/api/v1/public/blog']), publicBlogRouter);
  app.use(blogSeoRouter);

  /* -------------------------- static web application ----------------------- */
  // The SPA can be served from several layouts: a repo checkout started from the
  // repository root, a packaged install started from elsewhere, or a deploy that
  // copies the build to dist/web. Resolve against both the working directory and
  // this module's own location so the API never loses the UI because of `cd`.
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'apps/web/dist'),
    path.resolve(process.cwd(), 'dist/web'),
    path.resolve(moduleDir, '../../../web/dist'),
    path.resolve(moduleDir, '../../web/dist'),
    path.resolve(moduleDir, '../../../../web/dist'),
  ];
  const dist = candidates.find((candidate) => fs.existsSync(path.join(candidate, 'index.html'))) ?? null;
  const uploadsPublic = path.join(env.uploadDir, 'public');
  const timedArtwork = [path.resolve(process.cwd(), 'apps/api/public/timed-services'), path.resolve(process.cwd(), 'public/timed-services'), path.resolve(moduleDir, '../../public/timed-services')].find((candidate) => fs.existsSync(candidate));
  if (timedArtwork) app.use('/timed-artwork', express.static(timedArtwork, { maxAge: '7d', fallthrough: true }));

  if (fs.existsSync(uploadsPublic)) {
    app.use('/uploads/public', express.static(uploadsPublic, { maxAge: '7d', fallthrough: true }));
  }

  // Sensitive probe paths (/.env, /.git/config, wp-login, …) must always 404 —
  // never be masked by the SPA fallback returning a 200 index.html. This runs
  // before static serving so a built frontend cannot make a probe look valid.
  app.use((req, res, next) => {
    if (isExploitPath(req.path)) {
      res.status(404).json({ ok: false, error: { code: 'not_found', message: 'یافت نشد.' } });
      return;
    }
    next();
  });

  if (dist) {
    app.use(express.static(dist, {
      index: false,
      // `dist/blog/` holds the uploaded blog images (covers/inline). Without
      // this, express would 301 /blog → /blog/ and the SPA fallback would
      // strip the slash back — a redirect loop that masks the SSR blog list.
      redirect: false,
      maxAge: '1h',
      setHeaders: (res, filePath) => {
        const normalized = filePath.split(path.sep).join('/');
        // Vite fingerprints everything under /assets/ — safe to cache forever.
        if (normalized.includes('/assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          return;
        }
        // Fonts, artwork, icons: content-stable public files — a week.
        if (/\.(?:woff2?|png|webp|jpe?g|svg|ico)$/i.test(normalized)) {
          res.setHeader('Cache-Control', 'public, max-age=604800');
        }
      },
    }));
    const fontLink = '</fonts/vazirmatn-arabic.woff2>; rel=preload; as=font; type=font/woff2; crossorigin';
    const heroLink = '</images/landing-hero-building-1024.webp>; rel=preload; as=image; fetchpriority=high; imagesrcset="/images/landing-hero-building-640.webp 640w, /images/landing-hero-building-1024.webp 1024w, /images/landing-hero-building.webp 1536w"; imagesizes="(min-width: 1024px) 46rem, 100vw"';
    const spaTemplate = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');

    const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    // Google truncates a SERP title at roughly 600px (~65–70 Persian/Latin
    // characters), so anything longer loses its tail anyway — and a title that
    // is cut mid-sentence reads as spam. These two helpers keep every title
    // inside the budget: `fitTitle` drops the brand suffix first (the page
    // name is what ranks), and `injectMeta` applies a hard ellipsis clamp so
    // no title source — settings, a service row, a blog post — can exceed it.
    const TITLE_MAX = 70;
    const fitTitle = (page: string, brand = '') => {
      const clean = page.replace(/\s+/g, ' ').trim();
      const suffix = brand.trim() ? ` | ${brand.replace(/\s+/g, ' ').trim()}` : '';
      if (!suffix) return clean;
      if (clean.length + suffix.length <= TITLE_MAX) return `${clean}${suffix}`;
      // A long catalogue title keeps its meaning without the brand suffix.
      return clean.length <= TITLE_MAX ? clean : `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…`;
    };
    const clampTitle = (value: string) => {
      const clean = value.replace(/\s+/g, ' ').trim();
      return clean.length <= TITLE_MAX ? clean : `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…`;
    };
    const injectMeta = async (html: string, meta: { title?: string; description?: string; keywords?: string; canonical?: string; image?: string; noindex?: boolean; robots?: string; ogTitle?: string; ogDescription?: string; ogType?: 'website' | 'article'; siteName?: string; jsonLd?: unknown; twitterCard?: 'summary' | 'summary_large_image'; body?: string }) => {
      // The shell ships static fallback social/robots tags so a plain copy of
      // index.html (dev server, static host) is still complete. Any page this
      // renderer personalises must not also carry those defaults, or crawlers
      // would see two og:title / twitter:card values and may take the stale one.
      let out = html.replace(/^[ \t]*<meta (?:property="og:[^"]+"|name="(?:twitter:[^"]+|robots|keywords)")[^>]*\/>\r?\n/gm, '');
      if (meta.title) out = out.replace(/<title>[^<]*<\/title>/, `<title>${escHtml(clampTitle(meta.title))}</title>`);
      if (meta.description) out = out.replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escHtml(meta.description)}" />`);
      const extra: string[] = [];
      const robots = meta.robots || (meta.noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1');
      if (robots) extra.push(`<meta name="robots" content="${escHtml(robots)}" />`);
      if (meta.keywords) extra.push(`<meta name="keywords" content="${escHtml(meta.keywords)}" />`);
      if (meta.canonical) {
        const safe = escHtml(meta.canonical);
        extra.push(`<link rel="canonical" href="${safe}" />`);
        extra.push(`<meta property="og:url" content="${safe}" />`);
      }
      const ogTitle = meta.ogTitle || meta.title;
      const ogDescription = meta.ogDescription || meta.description;
      if (ogTitle) {
        extra.push(`<meta property="og:title" content="${escHtml(ogTitle)}" />`);
        extra.push(`<meta name="twitter:title" content="${escHtml(ogTitle)}" />`);
      }
      if (ogDescription) {
        extra.push(`<meta property="og:description" content="${escHtml(ogDescription)}" />`);
        extra.push(`<meta name="twitter:description" content="${escHtml(ogDescription)}" />`);
      }
      extra.push(`<meta property="og:type" content="${escHtml(meta.ogType || 'website')}" />`);
      extra.push('<meta property="og:locale" content="fa_IR" />');
      if (meta.siteName) extra.push(`<meta property="og:site_name" content="${escHtml(meta.siteName)}" />`);
      // An office that has not uploaded a logo/OG image yet still needs a
      // preview card: every page falls back to the cover shipped inside the
      // web bundle. Without this the injected tags replaced the shell's static
      // default with nothing, so shared links rendered without any image.
      const imageSource = String(meta.image ?? '').trim() || '/images/og-cover.jpg';
      const isDefaultCover = imageSource === '/images/og-cover.jpg';
      {
        // Social crawlers insist on an absolute image URL; a relative
        // /images/og-cover.jpg renders no preview card at all. Resolve against
        // the canonical origin, which is already absolute by this point.
        let imageUrl = imageSource;
        if (!/^https?:\/\//i.test(imageUrl)) {
          try {
            const origin = new URL(meta.canonical ?? '').origin;
            imageUrl = `${origin}${imageUrl.startsWith('/') ? '' : '/'}${imageUrl}`;
          } catch { /* no canonical to resolve against; leave as published */ }
        }
        const safe = escHtml(imageUrl);
        extra.push(`<meta property="og:image" content="${safe}" />`);
        // Dimensions are only known for the bundled cover; an upload of any
        // size would otherwise advertise a wrong 1200x630 box.
        if (isDefaultCover) {
          extra.push('<meta property="og:image:width" content="1200" />');
          extra.push('<meta property="og:image:height" content="630" />');
        }
        extra.push(`<meta name="twitter:image" content="${safe}" />`);
      }
      // The card type follows the image: a page without one cannot render a
      // large-image card, but an explicit seo.twitter_card still wins.
      const cardType = meta.twitterCard || (meta.image ? 'summary_large_image' : 'summary');
      extra.push(`<meta name="twitter:card" content="${escHtml(cardType)}" />`);
      if (meta.jsonLd) extra.push(`<script type="application/ld+json">${JSON.stringify(meta.jsonLd).replace(/</g, '\\u003c')}</script>`);
      // C-02: verification tags and the analytics bootstrap belong in the RAW
      // HTML too. A crawler (and Google's verification fetch) sees the server
      // response before any React effect runs — client-only injection was
      // invisible to both. Same origin + settings-validated IDs, so the strict
      // CSP needs nothing extra.
      if (!meta.noindex) {
        const gscToken = (await getString('seo.google_site_verification').catch(() => '')).trim();
        if (gscToken) extra.push(`<meta name="google-site-verification" content="${escHtml(gscToken)}" />`);
        const bingToken = (await getString('seo.bing_site_verification').catch(() => '')).trim();
        if (bingToken) extra.push(`<meta name="msvalidate.01" content="${escHtml(bingToken)}" />`);
        const gaId = (await getString('seo.ga_measurement_id').catch(() => '')).trim();
        const gtmId = (await getString('seo.gtm_container_id').catch(() => '')).trim();
        if (/^G-[A-Z0-9]{6,12}$/.test(gaId) || /^GTM-[A-Z0-9]{4,10}$/.test(gtmId)) {
          // data-pishkan-analytics lets trust-seo.tsx detect the server tag and
          // skip re-injecting after hydration (one bootstrap, no double count).
          extra.push('<script src="/api/public/analytics.js" async data-pishkan-analytics="1"></script>');
        }
      }
      // ZERO-05: pre-hydration semantic body for crawlers and no-JS readers.
      // React's createRoot() replaces the entire #root contents on mount, so
      // this snapshot disappears the moment the app boots — it cannot cause a
      // hydration mismatch (the app never hydrates this markup).
      // Every indexable page gets a pre-hydration <h1>: pages with a rich
      // semantic body already start with one, and the remaining routes
      // (/download, /assistant, /legal, /contact, /login, /register) used to
      // ship the shell with no heading at all. Private/404 shells are skipped
      // on purpose — they are noindex and must not flash site chrome.
      const heading = !meta.body && !meta.noindex && meta.title
        ? seoShell(`<h1>${escHtml(clampTitle(meta.title))}</h1>${meta.description ? `<p>${escHtml(meta.description)}</p>` : ''}`)
        : meta.body;
      if (heading) out = out.replace('<div id="root">', `<div id="root">${heading}`);
      if (extra.length) out = out.replace('</head>', `    ${extra.join('\n    ')}\n  </head>`);

      // A New Year loading screen, and only while its code is redeemable.
      //
      // The splash already covers the crawlable snapshot (see boot-splash.css),
      // so this costs nothing in layout or SEO: it decorates the same loading
      // screen every visitor sees, with the greeting and the code the checkout
      // will accept. `newYearOffer()` is the single judge of that — the day the
      // office disables or exhausts the code, the splash returns to its plain
      // form with no code change and no deploy.
      if (!meta.noindex) {
        try {
          const { newYearOffer } = await import('../modules/promo/new-year.js');
          const offer = await newYearOffer();
          if (offer.active && offer.code) {
            const percent = offer.percent == null
              ? ''
              : `${new Intl.NumberFormat('fa-IR').format(Number(offer.percent))}٪ تخفیف`;
            out = out.replace(
              '<div id="boot-splash" role="status"',
              '<div id="boot-splash" class="boot-splash--newyear" role="status"',
            );
            const block = '<p class="boot-splash__greeting">سال نو مبارک</p>'
              + `<p class="boot-splash__offer">${percent ? `${escHtml(percent)} ` : ''}روی همهٔ خدمات، با این کد در پایان ثبت درخواست.</p>`
              + `<p class="boot-splash__code">${escHtml(offer.code)}</p>`;
            // Greeting above the progress bar, label beneath it — the same
            // reading order the stylesheet lays out for the plain splash.
            out = out.replace('<div class="boot-splash__track"', `${block}<div class="boot-splash__track"`);
          }
        } catch {
          // A broken promotion must never break the shell: the plain splash stays.
        }
      }
      return out;
    };

    // ZERO-05 helpers. Every interpolated value goes through escHtml first
    // (esc) or through textOnly+esc for rich text — zero raw HTML reaches the
    // page, so a hostile title/description/content string cannot break out.
    const esc = escHtml;
    const textOnly = (value: unknown) =>
      String(value ?? '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    // The shell is styled from the external boot-splash.css rather than an inline
    // <style>: a page-sent CSP that names a nonce silently drops 'unsafe-inline',
    // and the crawler content would then paint as unstyled text for anyone whose
    // bundle was slow or blocked.
    const seoShell = (inner: string) => `<div class="seo-fallback">${inner}</div>`;
    const seoLi = (href: string, label: string) => `<li><a href="${esc(href)}">${esc(label)}</a></li>`;

    app.get(/^(?!\/api\/|\/uploads\/).*/, async (req, res) => {
      // ZERO-02: 103 Early Hints are opt-in (ENABLE_EARLY_HINTS=true). The
      // unconditional 103 raced the proxied response behind Cloudflare and
      // surfaced as HEAD 520s / multi-second stalls; the plain Link header on
      // the normal 200 still preloads the font (and the landing hero).
      const links = req.path === '/' ? [fontLink, heroLink] : [fontLink];
      if (req.method === 'GET') {
        if (process.env.ENABLE_EARLY_HINTS === 'true') {
          try {
            (res as unknown as { writeEarlyHints?: (hints: { link: string[] }) => void })
              .writeEarlyHints?.({ link: links });
          } catch { /* early hints are strictly optional */ }
        }
        res.setHeader('Link', links.join(', '));
      }
      res.setHeader('Cache-Control', 'no-cache');

      // Mirrors the <Route> tree in apps/web/src/main.tsx: every real client
      // route (public entry pages, private panels and redirects). Anything
      // outside this list is a genuine 404 below — never a soft-404 shell.
      const SPA_EXACT = new Set([
        '/', '/panel', '/dashboard', '/services', '/blog', '/assistant', '/download', '/legal', '/contact',
        '/login', '/login-admin', '/register', '/invite', '/reset-password', '/verify-email',
        '/app', '/staff', '/admin',
      ]);
      const SPA_PREFIX = ['/services/', '/blog/', '/invite/', '/app/', '/staff/', '/admin/'];
      const isSpaRoute = (p: string) => SPA_EXACT.has(p) || SPA_PREFIX.some((pre) => p.startsWith(pre));
      const urlPath = req.path.replace(/\/+$/, '') || '/';

      try {
        const legacyList = urlPath === '/services' || urlPath === '/blog';
        const search = new URLSearchParams(req.originalUrl.split('?').slice(1).join('?'));
        const oldCategory = legacyList ? search.get('category')?.trim() : '';
        if (oldCategory && oldCategory !== '.' && oldCategory !== '..') {
          search.delete('category');
          const prefix = urlPath === '/services' ? '/category' : '/blog/category';
          return res.redirect(301, `${prefix}/${encodeURIComponent(oldCategory)}${search.size ? `?${search}` : ''}`);
        }
        const catalogueCategory = urlPath.match(/^\/category\/([^/]+)$/);
        const blogCategory = urlPath.match(/^\/blog\/category\/([^/]+)$/);
        if (req.path !== urlPath && urlPath.startsWith('/') && !urlPath.startsWith('//') && !urlPath.includes('\\')
            && (catalogueCategory || blogCategory || /^\/(?:services|blog|assistant|download|legal)(?:\/[^/]+)?$/.test(urlPath))) {
          return res.redirect(301, `${urlPath}${search.size ? `?${search}` : ''}`);
        }
        const serviceMatch = urlPath.match(/^\/services\/([^/]+)$/);
        if (serviceMatch) {
          const slug = decodeURIComponent(serviceMatch[1]);
          const { getServiceBySlug, ssrCatalogue } = await import('../modules/catalog/service.js');
          const { getString, getBool } = await import('../modules/settings/service.js');
          const service = await getServiceBySlug(slug);
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          if (service && service.isPublished && !service.isCustom) {
            const seo = (service as any).seo || {};
            const fallbackDesc = (service.summary || service.description || '').replace(/\s+/g, ' ').trim().slice(0, 160);
            const desc = String(seo.metaDescription || '').trim() || fallbackDesc;
            const canonical = (typeof seo.canonicalUrl === 'string' && /^https?:\/\/[^\s]+$/i.test(seo.canonicalUrl.trim()))
              ? seo.canonicalUrl.trim()
              : `${base}/services/${encodeURIComponent(service.slug)}`;
            const resolveUrl = (value: unknown) => {
              const v = String(value || '').trim();
              if (!v) return undefined;
              if (/^https?:\/\//i.test(v)) return v;
              return `${base}${v.startsWith('/') ? '' : '/'}${v}`;
            };
            const image = resolveUrl(seo.ogImage) || resolveUrl(service.image);
            const title = String(seo.metaTitle || '').trim() || fitTitle(service.title, `خدمات ${siteName}`);
            const ogTitle = String(seo.ogTitle || '').trim() || title;
            const ogDescription = String(seo.ogDescription || '').trim() || desc;
            const showPrices = await getBool('services.show_prices_publicly').catch(() => true);
            const noindex = seo.robotsIndex === false || seo.noindex === true;
            const nofollow = seo.robotsFollow === false || seo.nofollow === true;
            const faqItems = Array.isArray(seo.faq)
              ? seo.faq.filter((f: any) => f && String(f.question || '').trim() && String(f.answer || '').trim()).slice(0, 20)
              : [];
            const serviceKeywords = [
              ...((Array.isArray(seo.keywords) ? seo.keywords : []).map((k: any) => String(k || '').trim()).filter(Boolean)),
              ...(String(seo.focusKeyword || '').trim() ? [String(seo.focusKeyword).trim()] : []),
              ...((Array.isArray((service as any).tags) ? (service as any).tags : []).map((k: any) => String(k || '').trim()).filter(Boolean)),
              String((service as any).categoryTitle || '').trim(),
              String(service.title || '').trim(),
            ].filter(Boolean).filter((v: string, i: number, a: string[]) => a.indexOf(v) === i).slice(0, 25);
            const serviceId = `${canonical}#service`;
            const serviceJsonLd: Record<string, unknown> = {
              '@type': 'Service',
              '@id': serviceId,
              name: service.title,
              alternateName: [String(seo.h1Title || '').trim(), String(seo.focusKeyword || '').trim()].filter((v, i, a) => Boolean(v) && v !== service.title && a.indexOf(v) === i)[0] || undefined,
              description: desc || undefined,
              url: canonical,
              image,
              serviceType: (service as any).categoryTitle || undefined,
              category: (service as any).categoryTitle || undefined,
              provider: { '@type': 'Organization', name: siteName, url: base || undefined },
              areaServed: { '@type': 'Country', name: 'IR' },
              availableChannel: { '@type': 'ServiceChannel', serviceUrl: canonical, availableLanguage: ['fa', 'fa-IR'] },
              ...(serviceKeywords.length ? { keywords: serviceKeywords.join(', ') } : {}),
              ...(showPrices && Number(service.finalFee) > 0
                ? {
                    offers: {
                      '@type': 'Offer',
                      priceCurrency: 'IRR',
                      price: String(Math.round(Number(service.finalFee))),
                      url: canonical,
                      availability: service.acceptingRequests ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
                    },
                  }
                : {}),
            };
            const categoryTitle = String((service as any).categoryTitle || '').trim();
            const categorySlug = String((service as any).categorySlug || '').trim();
            const graph: Record<string, unknown>[] = [
              serviceJsonLd,
              {
                '@type': 'BreadcrumbList',
                itemListElement: [
                  { '@type': 'ListItem', position: 1, name: 'صفحه اصلی', item: `${base}/` },
                  { '@type': 'ListItem', position: 2, name: 'خدمات', item: `${base}/services` },
                  ...(categoryTitle ? [{ '@type': 'ListItem', position: 3, name: categoryTitle, item: `${base}/category/${encodeURIComponent(categorySlug || categoryTitle)}` }] : []),
                  { '@type': 'ListItem', position: categoryTitle ? 4 : 3, name: service.title, item: canonical },
                ],
              },
              {
                '@type': 'WebPage',
                '@id': `${canonical}#webpage`,
                name: ogTitle,
                description: ogDescription || desc || undefined,
                url: canonical,
                inLanguage: 'fa-IR',
                ...(String(seo.aiSummary || '').trim() ? { abstract: String(seo.aiSummary).trim() } : {}),
                isPartOf: { '@type': 'WebSite', name: siteName, url: base || undefined },
                about: { '@id': serviceId },
                mainEntity: { '@id': serviceId },
              },
            ];
            const workflowSteps = Array.isArray((service as any).workflow) ? (service as any).workflow : [];
            if (workflowSteps.length >= 2) {
              graph.push({
                '@type': 'HowTo',
                '@id': `${canonical}#howto`,
                name: `مراحل انجام ${service.title}`,
                description: desc || `مراحل ثبت و انجام خدمت ${service.title} در ${siteName}.`,
                inLanguage: 'fa-IR',
                step: workflowSteps.map((s: any, i: number) => ({
                  '@type': 'HowToStep',
                  position: i + 1,
                  name: String(s?.title || `مرحله ${i + 1}`).trim(),
                  text: String(s?.description || s?.title || `مرحله ${i + 1}`).trim(),
                })),
              });
            }
            if (faqItems.length) {
              graph.push({
                '@type': 'FAQPage',
                '@id': `${canonical}#faq`,
                name: `پرسش‌های متداول ${service.title}`,
                mainEntity: faqItems.map((f: any) => ({
                  '@type': 'Question',
                  name: String(f.question).trim(),
                  acceptedAnswer: { '@type': 'Answer', text: String(f.answer).trim() },
                })),
              });
            }
            const jsonLd = { '@context': 'https://schema.org', '@graph': graph };
            const robots = noindex
              ? `noindex, ${nofollow ? 'nofollow' : 'follow'}`
              : `index, ${nofollow ? 'nofollow' : 'follow'}, max-image-preview:large, max-snippet:-1, max-video-preview:-1`;
            const keywords = serviceKeywords.join(', ');
            // ZERO-05: pre-hydration body with the service's own real content.
            const snapshot = await ssrCatalogue().catch(() => null);
            const related = (categorySlug
              ? (snapshot?.services ?? []).filter((s: any) => s.categorySlug === categorySlug && s.slug !== service.slug)
              : []
            ).slice(0, 5);
            const documents = Array.isArray(service.documents) ? service.documents : [];
            const serviceBody = seoShell(`
              <h1>${esc(String(seo.h1Title || '').trim() || service.title)}</h1>
              <p>${esc(textOnly(service.summary || desc))}</p>
              ${documents.length ? `<h2>مدارک لازم</h2><ul>${documents.map((d: any) => `<li>${esc(String(d?.title || '').trim())}${d?.required ? ' (الزامی)' : ''}</li>`).join('')}</ul>` : ''}
              ${workflowSteps.length >= 2 ? `<h2>مراحل انجام</h2><ol>${workflowSteps.map((s: any) => `<li>${esc(String(s?.title || '').trim())}${s?.description ? ` — ${esc(textOnly(s.description))}` : ''}</li>`).join('')}</ol>` : ''}
              ${faqItems.length ? `<h2>پرسش‌های متداول</h2>${faqItems.map((f: any) => `<h3>${esc(String(f.question).trim())}</h3><p>${esc(textOnly(f.answer))}</p>`).join('')}` : ''}
              ${related.length ? `<h2>خدمات مرتبط</h2><ul>${related.map((s: any) => seoLi(`/services/${encodeURIComponent(String(s.slug))}`, String(s.title))).join('')}</ul>` : ''}
            `);
            return res.type('html').send(await injectMeta(spaTemplate, {
              title,
              description: desc || `جزئیات خدمت ${service.title}، مدارک لازم، زمان انجام و ثبت درخواست آنلاین در ${siteName}.`,
              keywords: keywords || undefined,
              canonical,
              image,
              // Without an image a large-image card is pointless, so fall back
              // to the automatic behaviour (summary); an explicit choice on a
              // service that has artwork still wins.
              twitterCard: image ? (seo.twitterCard === 'summary' ? 'summary' : 'summary_large_image') : undefined,
              jsonLd,
              noindex,
              robots,
              ogTitle,
              ogDescription,
              siteName,
              body: serviceBody,
            }));
          }
          // ZERO-04: an unknown service slug is a real 404 (never a 200 shell)
          // carrying noindex and the live brand name in its title.
          return res.status(404).type('html').send(await injectMeta(spaTemplate, {
            noindex: true,
            title: `خدمت یافت نشد | ${siteName}`,
            description: `خدمتی با این نشانی در ${siteName} یافت نشد.`,
            canonical: `${base}${urlPath}`,
            siteName,
          }));
        }

        if (urlPath === '/blog' || blogCategory) {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
          const category = blogCategory ? decodeURIComponent(blogCategory[1]) : '';
          const tag = typeof req.query.tag === 'string' ? req.query.tag.trim() : '';
          const hasFilter = Boolean(q || tag);
          const canonical = hasFilter
            ? `${base}/blog`
            : (category ? `${base}/blog/category/${encodeURIComponent(category)}` : `${base}/blog`);
          let categoryTitle = category;
          if (category) {
            try {
              const { listCategories } = await import('../modules/blog/service.js');
              const cats = await listCategories({ publicOnly: true });
              const match = (cats as any[]).find((c: any) => String(c.slug || '') === category);
              if (!match) throw new Error('Unknown category');
              categoryTitle = String(match.title);
            } catch { return res.status(404).type('html').send(await injectMeta(spaTemplate, { noindex: true })); }
          }
          const title = categoryTitle
            ? fitTitle(categoryTitle, `بلاگ ${siteName}`)
            : (tag ? `مطالب با برچسب ${tag} | بلاگ ${siteName}` : `بلاگ ${siteName} | آموزش، راهنما و اخبار خدمات`);
          const description = categoryTitle
            ? `مطالب و آموزش‌های دسته ${categoryTitle} در بلاگ ${siteName}.`
            : (tag
              ? `مطالب مرتبط با ${tag} در بلاگ ${siteName}.`
              : `تازه‌ترین آموزش‌ها، راهنمای خدمات و اخبار ${siteName} را در بلاگ بخوانید.`);
          const ogImageSetting = (await getString('seo.og_image_url').catch(() => '')).trim();
          const logo = (await getString('site.logo_url').catch(() => '')).trim();
          const resolve = (v: string) => {
            const s = String(v || '').trim();
            if (!s) return undefined;
            if (/^https?:\/\//i.test(s)) return s;
            return `${base}${s.startsWith('/') ? '' : '/'}${s}`;
          };
          const image = resolve(ogImageSetting) || resolve(logo);
          const breadcrumb = {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
              { '@type': 'ListItem', position: 2, name: 'بلاگ', item: `${base}/blog` },
              ...(category ? [{ '@type': 'ListItem', position: 3, name: categoryTitle, item: canonical }] : []),
            ],
          };
          const graph: Record<string, unknown>[] = [
            { '@type': 'CollectionPage', '@id': `${canonical}#webpage`, url: canonical, name: title, description, inLanguage: 'fa-IR', isPartOf: { '@id': `${base}/#website` } },
            breadcrumb,
          ];
          // ZERO-05: H1 + the published posts themselves (title and excerpt
          // from the database) for crawlers; search pages (?q=) stay lean.
          let blogBody: string | undefined;
          if (!q) {
            try {
              const { listPublicPosts } = await import('../modules/blog/service.js');
              const posts = await listPublicPosts({ page: 1, pageSize: 9, categorySlug: category || undefined, tag: tag || undefined });
              // Recommended schema: ItemList of the posts shown on this page.
              if (posts.items.length) {
                graph.push({
                  '@type': 'ItemList',
                  '@id': `${canonical}#list`,
                  itemListElement: posts.items.map((p: any, i: number) => ({
                    '@type': 'ListItem',
                    position: i + 1,
                    name: String(p.title),
                    item: `${base}/blog/${encodeURIComponent(String(p.slug))}`,
                  })),
                });
              }
              blogBody = seoShell(`
                <h1>${esc(title)}</h1>
                <p>${esc(description)}</p>
                <ul>${posts.items.map((p: any) => `<li><a href="/blog/${encodeURIComponent(String(p.slug))}">${esc(String(p.title))}</a>${p.excerpt ? ` — ${esc(textOnly(p.excerpt))}` : ''}</li>`).join('')}</ul>
              `);
            } catch { blogBody = undefined; }
          }
          return res.type('html').send(await injectMeta(spaTemplate, {
            title,
            description,
            canonical,
            image,
            noindex: hasFilter,
            jsonLd: { '@context': 'https://schema.org', '@graph': graph },
            siteName,
            body: blogBody,
          }));
        }

        const blogPostMatch = urlPath.match(/^\/blog\/([^/]+)\/?$/);
        if (blogPostMatch) {
          const { getString } = await import('../modules/settings/service.js');
          const { getPublishedPostMeta } = await import('../modules/blog/service.js');
          const slug = decodeURIComponent(blogPostMatch[1]);
          const post = await getPublishedPostMeta(slug).catch(() => null);
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          if (post) {
            const resolve = (v: string | null | undefined) => {
              const s = String(v || '').trim();
              if (!s) return undefined;
              if (/^https?:\/\//i.test(s)) return s;
              return `${base}${s.startsWith('/') ? '' : '/'}${s}`;
            };
            const canonical = post.canonicalUrl && /^https?:\/\//i.test(post.canonicalUrl) ? post.canonicalUrl : `${base}/blog/${encodeURIComponent(post.slug)}`;
            const title = String(post.seoTitle || '').trim() || fitTitle(post.title, `بلاگ ${siteName}`);
            const description = (post.seoDescription || post.subtitle || post.excerpt || '').trim().slice(0, 320);
            const image = resolve(post.coverUrl);
            const postKeywords = [...new Set([
              (post as any).mainKeyword,
              ...(Array.isArray((post as any).tags) ? (post as any).tags : []),
            ].map((keyword: unknown) => String(keyword ?? '').trim()).filter(Boolean))];
            const jsonLd = {
              '@context': 'https://schema.org',
              '@graph': [
                {
                  '@type': 'Article',
                  headline: post.title,
                  description: description || undefined,
                  image: image ? [image] : undefined,
                  datePublished: post.publishedAt || post.createdAt,
                  dateModified: post.updatedAt,
                  author: { '@type': 'Person', name: post.authorName || siteName },
                  publisher: { '@type': 'Organization', name: siteName, url: base || undefined },
                  mainEntityOfPage: canonical,
                  inLanguage: 'fa-IR',
                  keywords: postKeywords.length ? postKeywords.join(', ') : undefined,
                  articleSection: (post as any).categoryTitle || undefined,
                },
                // Real Q&A only — emitted when the article genuinely carries FAQ items.
                ...(Array.isArray((post as any).faq) && (post as any).faq.length ? [{
                  '@type': 'FAQPage',
                  mainEntity: (post as any).faq.map((f: any) => ({
                    '@type': 'Question',
                    name: String(f.q),
                    acceptedAnswer: { '@type': 'Answer', text: String(f.a) },
                  })),
                }] : []),
                {
                  '@type': 'BreadcrumbList',
                  itemListElement: [
                    { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
                    { '@type': 'ListItem', position: 2, name: 'بلاگ', item: `${base}/blog` },
                    ...(post.categoryTitle ? [{ '@type': 'ListItem', position: 3, name: String(post.categoryTitle), item: `${base}/blog/category/${encodeURIComponent(String(post.categorySlug || ''))}` }] : []),
                    { '@type': 'ListItem', position: post.categoryTitle ? 4 : 3, name: post.title, item: canonical },
                  ],
                },
              ],
            };
            const keywords = postKeywords.length ? postKeywords.join(', ') : undefined;
            // ZERO-05: the published article's own text, tag-stripped and escaped.
            const postBody = seoShell(`
              <h1>${esc(post.title)}</h1>
              ${post.subtitle || post.excerpt ? `<p>${esc(textOnly(post.subtitle || post.excerpt))}</p>` : ''}
              <div>${esc(textOnly((post as any).content || '').slice(0, 4000))}</div>
              <p><a href="/services">مشاهده خدمات ${esc(siteName)}</a></p>
            `);
            return res.type('html').send(await injectMeta(spaTemplate, {
              title,
              description,
              keywords: keywords || undefined,
              canonical,
              image,
              noindex: Boolean(post.noindex),
              ogType: 'article',
              jsonLd,
              siteName,
              body: postBody,
            }));
          }
          // ZERO-04: an unknown or unpublished post slug is a real 404 with
          // noindex — never a fall-through to an indexable home shell.
          return res.status(404).type('html').send(await injectMeta(spaTemplate, {
            noindex: true,
            title: `مقاله یافت نشد | ${siteName}`,
            description: `مقاله‌ای با این نشانی در بلاگ ${siteName} یافت نشد.`,
            canonical: `${base}${urlPath}`,
            siteName,
          }));
        }

        if (urlPath === '/services' || catalogueCategory) {
          const { getString } = await import('../modules/settings/service.js');
          const { ssrCatalogue } = await import('../modules/catalog/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
          const categorySlug = catalogueCategory ? decodeURIComponent(catalogueCategory[1]) : '';
          // ZERO-02/06: the cached snapshot covers the WHOLE published
          // catalogue (no 100-row page cap) and is invalidated on every
          // catalog mutation, so all 23 categories render under 300ms TTFB.
          const snapshot = await ssrCatalogue().catch(() => null);
          let categoryTitle = categorySlug;
          if (categorySlug) {
            const match = (snapshot?.categories ?? []).find((c: any) => String(c.slug || '') === categorySlug);
            if (!match) return res.status(404).type('html').send(await injectMeta(spaTemplate, { noindex: true }));
            categoryTitle = String(match.title);
          }
          // ZERO-07: never emit «خدمات خدمات …» / «خدمات سایر خدمات» — a title
          // that already starts with the prefix keeps its own wording.
          const rawCat = String(categoryTitle).trim();
          const displayCatTitle = (/^خدمات(\s|$)/.test(rawCat) || /^سایر\s+خدمات/.test(rawCat)) ? rawCat : `خدمات ${rawCat}`;
          const canonical = q
            ? `${base}/services`
            : (categorySlug ? `${base}/category/${encodeURIComponent(categorySlug)}` : `${base}/services`);
          const title = categorySlug
            ? fitTitle(displayCatTitle, siteName)
            : `خدمات ${siteName} | فهرست خدمات و ثبت درخواست آنلاین`;
          const description = categorySlug
            ? `فهرست ${displayCatTitle} در ${siteName}. شرایط، مدارک و مسیر ثبت هر خدمت را ببینید و درخواست خود را آنلاین ثبت کنید.`
            : `فهرست خدمات ${siteName} را ببینید، شرایط و مدارک هر خدمت را بررسی کنید و درخواست خود را آنلاین ثبت کنید.`;
          const ogImageSetting = (await getString('seo.og_image_url').catch(() => '')).trim();
          const logo = (await getString('site.logo_url').catch(() => '')).trim();
          const resolve = (v: string) => {
            const s = String(v || '').trim();
            if (!s) return undefined;
            if (/^https?:\/\//i.test(s)) return s;
            return `${base}${s.startsWith('/') ? '' : '/'}${s}`;
          };
          const image = resolve(ogImageSetting) || resolve(logo);
          let itemList: any[] | undefined;
          let visibleServices: any[] = [];
          if (!q) {
            try {
              const services = (snapshot?.services ?? []).filter((s: any) => s && s.robotsIndex !== false && s.noindex !== true);
              visibleServices = categorySlug
                ? services.filter((s: any) => String(s.categorySlug || '').trim() === categorySlug)
                : services;
              // ZERO-06: full coverage — every published service appears in
              // the ItemList (the old 200/50 caps dropped two thirds of it).
              itemList = visibleServices.map((s: any, i: number) => ({
                '@type': 'ListItem',
                position: i + 1,
                url: `${base}/services/${encodeURIComponent(String(s.slug || ''))}`,
                name: String(s.h1Title || s.title || s.slug || '').trim(),
              }));
            } catch { /* ignore */ }
          }
          const breadcrumb = {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
              { '@type': 'ListItem', position: 2, name: 'خدمات', item: `${base}/services` },
              ...(categorySlug ? [{ '@type': 'ListItem', position: 3, name: displayCatTitle, item: canonical }] : []),
            ],
          };
          const graph: Record<string, unknown>[] = [
            { '@type': 'CollectionPage', '@id': `${canonical}#webpage`, url: canonical, name: title, description, inLanguage: 'fa-IR', isPartOf: { '@id': `${base}/#website` } },
            breadcrumb,
          ];
          if (itemList && itemList.length) graph.push({ '@type': 'ItemList', name: categorySlug ? displayCatTitle : 'خدمات', itemListElement: itemList });
          // ZERO-05: H1 + every real link of the category (or the whole
          // catalogue) for crawlers; undefined on ?q= search pages.
          const servicesBody = !q ? seoShell(`
            <h1>${esc(categorySlug ? displayCatTitle : `خدمات ${siteName}`)}</h1>
            <p>${esc(description)}</p>
            <h2>${esc(categorySlug ? 'خدمات این دسته' : 'فهرست کامل خدمات')}</h2>
            <ul>${visibleServices.map((s: any) => seoLi(`/services/${encodeURIComponent(String(s.slug))}`, String(s.h1Title || s.title || s.slug))).join('')}</ul>
          `) : undefined;
          return res.type('html').send(await injectMeta(spaTemplate, {
            title,
            description,
            canonical,
            image,
            noindex: Boolean(q),
            jsonLd: { '@context': 'https://schema.org', '@graph': graph },
            siteName,
            body: servicesBody,
          }));
        }

        if (urlPath === '/') {
          const { getString, getJson } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const siteNameEn = (await getString('site.name_en').catch(() => '')).trim();
          const officeCity = (await getString('contact.city').catch(() => '')).trim();
          const officeProvince = (await getString('contact.province').catch(() => '')).trim();
          // ZERO-01B: the brand entity crawlers should associate with the site —
          // the Persian wordmark, its Latin spellings and the live name_en.
          const alternateNames = ['تک‌پیشخوان', 'Tak Pishkhan', 'TakPishkhan', siteNameEn]
            .map((v) => String(v || '').trim())
            .filter((v, i, a) => Boolean(v) && a.indexOf(v) === i);
          const tagline = (await getString('site.tagline').catch(() => '')).trim();
          const seoTitle = (await getString('seo.meta_title').catch(() => '')).trim() || (tagline ? `${siteName} | ${tagline}` : siteName);
          const seoDescription = (await getString('seo.meta_description').catch(() => '')).trim()
            || (await getString('landing.hero_subtitle').catch(() => '')).trim()
            || (await getString('site.description').catch(() => '')).trim()
            || `خدمات آنلاین ${siteName}؛ ثبت درخواست، پیگیری پرونده و دریافت خدمات اداری.`;
          const seoKeywords = (await getString('seo.meta_keywords').catch(() => '')).trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const logo = (await getString('site.logo_url').catch(() => '')).trim();
          const ogImageSetting = (await getString('seo.og_image_url').catch(() => '')).trim();
          const resolve = (v: string) => {
            const s = String(v || '').trim();
            if (!s) return undefined;
            if (/^https?:\/\//i.test(s)) return s;
            return `${base}${s.startsWith('/') ? '' : '/'}${s}`;
          };
          const image = resolve(ogImageSetting) || resolve(logo);
          const [configuredPhone, legacyPhone, email, configuredAddress, legacyAddress] = await Promise.all([
            getString('contact.phone').catch(() => ''),
            getString('office.phone').catch(() => ''),
            getString('office.email').catch(() => ''),
            getString('contact.address').catch(() => ''),
            getString('office.address').catch(() => ''),
          ]);
          const phone = configuredPhone.trim() || legacyPhone.trim();
          const address = configuredAddress.trim() || legacyAddress.trim();
          const twitterCardRaw = (await getString('seo.twitter_card').catch(() => '')).trim();
          const twitterCard = twitterCardRaw === 'summary' || twitterCardRaw === 'summary_large_image' ? twitterCardRaw : undefined;
          const faq = await getJson<any[]>('landing.faq', []).catch(() => [] as any[]);
          const faqItems = Array.isArray(faq) ? faq.filter((f: any) => f && String(f.q || '').trim() && String(f.a || '').trim()).slice(0, 30) : [];
          const socials = await getJson<any[]>('site.social_links', []).catch(() => [] as any[]);
          const sameAs = (Array.isArray(socials) ? socials : []).map((s: any) => String(s?.url || '').trim()).filter((u: string) => /^https?:\/\//i.test(u));
          // Public contact details come from the dedicated contact settings;
          // optional city/region fields stay absent until the office confirms them.
          const orgAddress = address || officeCity || officeProvince
            ? {
                '@type': 'PostalAddress',
                ...(address ? { streetAddress: address } : {}),
                ...(officeCity ? { addressLocality: officeCity } : {}),
                ...(officeProvince ? { addressRegion: officeProvince } : {}),
                addressCountry: 'IR',
              }
            : undefined;
          const generatedOrganization: Record<string, unknown> = { '@type': 'Organization', '@id': `${base}/#organization`, name: siteName, alternateName: alternateNames.length ? alternateNames : undefined, url: base || undefined, logo: image ? { '@type': 'ImageObject', url: image } : undefined, image, email: email || undefined, telephone: phone || undefined, address: orgAddress, ...(sameAs.length ? { sameAs } : {}), contactPoint: phone ? [{ '@type': 'ContactPoint', telephone: phone, contactType: 'customer support', availableLanguage: ['fa'] }] : undefined };
          // An office that maintains its own Organization JSON-LD (address parts,
          // opening hours, tax id, …) overrides the generated node field by
          // field; anything it omits keeps the derived value. `@context` is
          // stripped because the node is embedded in the page's own `@graph`.
          const customOrg = await getJson<Record<string, unknown> | null>('seo.org_json_ld', null).catch(() => null);
          let organization = generatedOrganization;
          if (customOrg && typeof customOrg === 'object' && !Array.isArray(customOrg)) {
            const extra = { ...customOrg };
            delete (extra as Record<string, unknown>)['@context'];
            organization = { ...generatedOrganization, ...extra, '@id': generatedOrganization['@id'] };
          }
          const graph: Record<string, unknown>[] = [
            organization,
            { '@type': 'WebSite', '@id': `${base}/#website`, name: siteName, alternateName: alternateNames.length ? alternateNames : undefined, url: base || undefined, inLanguage: 'fa-IR', publisher: { '@id': `${base}/#organization` }, potentialAction: { '@type': 'SearchAction', target: `${base}/services?q={search_term_string}`, 'query-input': 'required name=search_term_string' } },
            { '@type': 'WebPage', '@id': `${base}/#webpage`, url: `${base}/`, name: seoTitle, description: seoDescription, inLanguage: 'fa-IR', isPartOf: { '@id': `${base}/#website` }, about: { '@id': `${base}/#organization` } },
            { '@type': 'BreadcrumbList', itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
            ] },
          ];
          if (faqItems.length) {
            graph.push({
              '@type': 'FAQPage',
              '@id': `${base}/#faq`,
              name: `پرسش‌های متداول ${siteName}`,
              mainEntity: faqItems.map((f: any) => ({ '@type': 'Question', name: String(f.q).trim(), acceptedAnswer: { '@type': 'Answer', text: String(f.a).trim() } })),
            });
          }
          // ZERO-05: H1 + the sitelink destinations + every live category —
          // real hrefs and real titles straight from the catalogue snapshot.
          let homeBody: string | undefined;
          try {
            const { ssrCatalogue } = await import('../modules/catalog/service.js');
            const snap = await ssrCatalogue();
            const catBySlug = new Map((snap.categories ?? []).map((c: any) => [String(c.slug || ''), String(c.title || '')]));
            const sitelink = (slug: string, fallback: string) =>
              seoLi(`/category/${encodeURIComponent(slug)}`, catBySlug.get(slug) || fallback);
            homeBody = seoShell(`
              <h1>تک پیشخوان (Tak Pishkhan) | خدمات اداری و دولتی آنلاین</h1>
              <p>${esc(textOnly(seoDescription))}</p>
              <p>درخواست خود را به‌صورت آنلاین ثبت کنید، مدارک لازم را بارگذاری کنید و وضعیت پرونده را با کد رهگیری در پنل کاربری پیگیری کنید؛ ثبت درخواست، پرداخت هزینه و پیگیری بدون مراجعه حضوری انجام می‌شود.</p>
              <p>دسته‌بندی‌های پرکاربرد شامل خدمات خودرویی، بیمه و درمان، مالیات، شهرداری، دادگستری و اداره کار است و برای هر خدمت، مدارک لازم و مراحل انجام آن پیش از ثبت درخواست اعلام شده است.</p>
              <h2>صفحات مهم</h2>
              <ul>
                ${seoLi('/services', 'فهرست خدمات')}
                ${sitelink('vehicle-services', 'خدمات خودرویی')}
                ${sitelink('insurance-health', 'بیمه و درمان')}
                ${sitelink('subsidy-welfare', 'یارانه و رفاه')}
                ${seoLi('/assistant', 'دستیار هوشمند')}
                ${seoLi('/download', 'دانلود اپلیکیشن')}
                ${seoLi('/blog', 'بلاگ و راهنما')}
              </ul>
              <h2>دسته‌بندی خدمات</h2>
              <ul>${(snap.categories ?? []).filter((c: any) => c.isActive !== false).map((c: any) => seoLi(`/category/${encodeURIComponent(String(c.slug))}`, String(c.title))).join('')}</ul>
              ${faqItems.length ? `<h2>پرسش‌های متداول</h2>${faqItems.map((f: any) => `<h3>${esc(String(f.q).trim())}</h3><p>${esc(textOnly(String(f.a)))}</p>`).join('')}` : ''}
            `);
          } catch { homeBody = undefined; }
          return res.type('html').send(await injectMeta(spaTemplate, {
            title: seoTitle,
            description: seoDescription,
            keywords: seoKeywords || undefined,
            canonical: `${base}/`,
            image,
            twitterCard,
            jsonLd: { '@context': 'https://schema.org', '@graph': graph },
            siteName,
            body: homeBody,
          }));
        }

        if (urlPath === '/assistant') {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const logo = (await getString('site.logo_url').catch(() => '')).trim();
          const ogImageSetting = (await getString('seo.og_image_url').catch(() => '')).trim();
          const resolve = (v: string) => { const s = String(v || '').trim(); if (!s) return undefined; if (/^https?:\/\//i.test(s)) return s; return `${base}${s.startsWith('/') ? '' : '/'}${s}`; };
          const image = resolve(ogImageSetting) || resolve(logo);
          const title = `دستیار هوشمند | ${siteName}`;
          const description = `از دستیار هوشمند ${siteName} برای پیدا کردن خدمت مناسب، پاسخ به پرسش‌ها و پیگیری امور بپرسید.`;
          return res.type('html').send(await injectMeta(spaTemplate, {
            title, description, canonical: `${base}/assistant`, image,
            siteName,
            jsonLd: { '@context': 'https://schema.org', '@graph': [
              { '@type': 'WebPage', '@id': `${base}/assistant#webpage`, url: `${base}/assistant`, name: title, description, inLanguage: 'fa-IR', isPartOf: { '@id': `${base}/#website` } },
              { '@type': 'SoftwareApplication', '@id': `${base}/assistant#app`, name: `دستیار هوشمند ${siteName}`, url: `${base}/assistant`, applicationCategory: 'BusinessApplication', operatingSystem: 'Web', description, publisher: { '@type': 'Organization', name: siteName, url: base || undefined } },
              { '@type': 'BreadcrumbList', itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
                { '@type': 'ListItem', position: 2, name: 'دستیار هوشمند', item: `${base}/assistant` },
              ] },
            ] },
          }));
        }

        if (urlPath === '/legal') {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const title = `شرایط استفاده و حریم خصوصی | ${siteName}`;
          const description = `شرایط استفاده از خدمات، پرداخت و پیگیری درخواست‌ها؛ سیاست حریم خصوصی، داده‌های دریافتی، نگهداری و راه‌های درخواست اصلاح یا حذف اطلاعات در ${siteName}.`;
          return res.type('html').send(await injectMeta(spaTemplate, {
            title, description, canonical: `${base}/legal`,
            siteName,
            jsonLd: { '@context': 'https://schema.org', '@graph': [
              { '@type': 'WebPage', '@id': `${base}/legal#webpage`, url: `${base}/legal`, name: title, description, inLanguage: 'fa-IR', isPartOf: { '@id': `${base}/#website` } },
              { '@type': 'BreadcrumbList', itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
                { '@type': 'ListItem', position: 2, name: 'قوانین و حریم خصوصی', item: `${base}/legal` },
              ] },
            ] },
          }));
        }

        if (urlPath === '/contact') {
          const { getBool, getString } = await import('../modules/settings/service.js');
          const [siteNameRaw, officeNameRaw, pageTitleRaw, introRaw, phoneRaw, addressRaw, cityRaw, provinceRaw, postalCodeRaw, emailRaw, latRaw, lonRaw, mapEnabled] = await Promise.all([
            getString('site.short_name').catch(() => ''),
            getString('office.name').catch(() => ''),
            getString('contact.page_title').catch(() => ''),
            getString('contact.intro').catch(() => ''),
            getString('contact.phone').catch(() => ''),
            getString('contact.address').catch(() => ''),
            getString('contact.city').catch(() => ''),
            getString('contact.province').catch(() => ''),
            getString('office.postal_code').catch(() => ''),
            getString('office.email').catch(() => ''),
            getString('contact.map_latitude').catch(() => '32.862765'),
            getString('contact.map_longitude').catch(() => '59.219895'),
            getBool('contact.map_enabled').catch(() => true),
          ]);
          const siteName = (siteNameRaw || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const officeName = officeNameRaw.trim() || siteName;
          const pageTitle = pageTitleRaw.trim() || 'تماس با ما';
          const title = fitTitle(pageTitle, siteName);
          const description = introRaw.trim() || `راه‌های تماس با ${officeName}: تماس تلفنی، گفت‌وگوی آنلاین، ثبت تیکت پشتیبانی و نشانی دفتر.`;
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const phone = phoneRaw.trim() || '+98 56 9101 0250';
          const address = addressRaw.trim();
          const city = cityRaw.trim();
          const province = provinceRaw.trim();
          const postalCode = postalCodeRaw.trim();
          const fullAddress = [address, city, province].filter(Boolean).join('، ');
          const email = emailRaw.trim();
          const latitude = Number(latRaw);
          const longitude = Number(lonRaw);
          const postalAddress = address || city || province || postalCode ? {
            '@type': 'PostalAddress',
            ...(address ? { streetAddress: address } : {}),
            ...(city ? { addressLocality: city } : {}),
            ...(province ? { addressRegion: province } : {}),
            ...(postalCode ? { postalCode } : {}),
            addressCountry: 'IR',
          } : undefined;
          const validGeo = mapEnabled && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
            && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
          return res.type('html').send(await injectMeta(spaTemplate, {
            title, description, canonical: `${base}/contact`, siteName,
            jsonLd: { '@context': 'https://schema.org', '@graph': [
              {
                '@type': 'ContactPage', '@id': `${base}/contact#webpage`, url: `${base}/contact`, name: title, description, inLanguage: 'fa-IR',
                mainEntity: {
                  '@type': 'Organization', name: officeName, telephone: phone,
                  ...(email ? { email } : {}),
                  ...(postalAddress ? { address: postalAddress } : {}),
                  ...(validGeo ? { geo: { '@type': 'GeoCoordinates', latitude, longitude } } : {}),
                },
              },
              { '@type': 'BreadcrumbList', itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
                { '@type': 'ListItem', position: 2, name: pageTitle, item: `${base}/contact` },
              ] },
            ] },
          }));
        }

        if (urlPath === '/download') {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const logo = (await getString('site.logo_url').catch(() => '')).trim();
          const ogImageSetting = (await getString('seo.og_image_url').catch(() => '')).trim();
          const appText = (await getString('landing.app_text').catch(() => '')).trim();
          const directUrl = ((await getString('landing.app_android_url').catch(() => '')) || (await getString('landing.app_direct_url').catch(() => ''))).trim();
          const bazaarUrl = (await getString('landing.app_bazaar_url').catch(() => '')).trim();
          const myketUrl = (await getString('landing.app_myket_url').catch(() => '')).trim();
          const apkNote = (await getString('landing.app_apk_note').catch(() => '')).trim() || 'نصب با APK مستقیم ممکن است در بعضی دستگاه‌ها نیازمند تأیید منبع باشد.';
          const resolve = (v: string) => { const s = String(v || '').trim(); if (!s) return undefined; if (/^https?:\/\//i.test(s)) return s; return `${base}${s.startsWith('/') ? '' : '/'}${s}`; };
          const image = resolve(ogImageSetting) || resolve(logo);
          const title = `دانلود اپلیکیشن اندروید ${siteName}`;
          const description = (`دانلود اپلیکیشن اندروید ${siteName} برای ثبت درخواست، پیگیری پرونده، پرداخت آنلاین و دریافت اعلان. ${appText || ''}`).trim().slice(0, 320);
          const canonical = `${base}/download`;
          const storeLinks = [bazaarUrl, myketUrl].filter((v) => /^https?:\/\//i.test(v));
          const graph: Record<string, unknown>[] = [
            { '@type': 'WebPage', '@id': `${canonical}#webpage`, url: canonical, name: title, description, inLanguage: 'fa-IR', isPartOf: { '@id': `${base}/#website` }, about: { '@id': `${canonical}#app` } },
            {
              '@type': 'SoftwareApplication',
              '@id': `${canonical}#app`,
              name: `${siteName} Android`,
              applicationCategory: 'BusinessApplication',
              operatingSystem: 'Android',
              description,
              url: canonical,
              ...(directUrl ? { downloadUrl: directUrl } : {}),
              ...((directUrl || bazaarUrl || myketUrl) ? { installUrl: directUrl || bazaarUrl || myketUrl } : {}),
              ...(storeLinks.length ? { sameAs: storeLinks } : {}),
              offers: { '@type': 'Offer', price: '0', priceCurrency: 'IRR' },
              publisher: { '@type': 'Organization', name: siteName, url: base || undefined },
            },
            { '@type': 'BreadcrumbList', itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
              { '@type': 'ListItem', position: 2, name: 'دانلود اپلیکیشن', item: canonical },
            ] },
            { '@type': 'FAQPage', name: `پرسش‌های متداول ${siteName}`, mainEntity: [
              { '@type': 'Question', name: `اپلیکیشن ${siteName} برای چه سیستم‌عاملی است؟`, acceptedAnswer: { '@type': 'Answer', text: `اپلیکیشن ${siteName} برای گوشی‌های اندروید ارائه شده است و می‌توانید آن را به‌صورت مستقیم یا از فروشگاه‌های معتبر دریافت کنید.` } },
              { '@type': 'Question', name: `با اپلیکیشن ${siteName} چه کارهایی می‌توان انجام داد؟`, acceptedAnswer: { '@type': 'Answer', text: `می‌توانید خدمات را ثبت کنید، مدارک را بارگذاری کنید، وضعیت پرونده را پیگیری کنید، اعلان‌ها را دریافت کنید و پرداخت‌ها را انجام دهید.` } },
              { '@type': 'Question', name: 'نصب مستقیم APK امن است؟', acceptedAnswer: { '@type': 'Answer', text: apkNote } },
            ] },
          ];
          return res.type('html').send(await injectMeta(spaTemplate, {
            title,
            description,
            canonical,
            image,
            siteName,
            jsonLd: { '@context': 'https://schema.org', '@graph': graph },
          }));
        }

        // Public customer entry pages: indexable (useful landing/entry pages).
        if (urlPath === '/login' || urlPath === '/register') {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const isRegister = urlPath === '/register';
          const title = isRegister ? `ثبت‌نام مشتری | ${siteName}` : `ورود مشتری | ${siteName}`;
          const description = isRegister
            ? `ثبت‌نام در ${siteName} و دسترسی به خدمات آنلاین، پیگیری پرونده و مدیریت درخواست‌ها.`
            : `ورود مشتریان به ${siteName} برای ثبت درخواست، پیگیری پرونده و استفاده از خدمات آنلاین.`;
          return res.type('html').send(await injectMeta(spaTemplate, {
            title,
            description,
            canonical: `${base}${urlPath}`,
            siteName,
            // ZERO-08B: the signup page is a real entry page but must never be
            // indexed; `follow` keeps its link equity flowing to the catalogue.
            ...(isRegister ? { noindex: true, robots: 'noindex, follow' } : {}),
            jsonLd: {
              '@context': 'https://schema.org',
              '@graph': [
                { '@type': 'WebPage', '@id': `${base}${urlPath}#webpage`, url: `${base}${urlPath}`, name: title, description, inLanguage: 'fa-IR', isPartOf: { '@id': `${base}/#website` } },
                { '@type': 'BreadcrumbList', itemListElement: [
                  { '@type': 'ListItem', position: 1, name: 'خانه', item: `${base}/` },
                  { '@type': 'ListItem', position: 2, name: isRegister ? 'ثبت‌نام' : 'ورود مشتری', item: `${base}${urlPath}` },
                ] },
              ],
            },
          }));
        }

        // Auth/private/entry routes: never index (security + no SEO value).
        // robots.txt also disallows these; this adds a server-side meta guard for crawlers.
        const noindexExact = new Set(['/login-admin', '/reset-password', '/verify-email', '/panel']);
        const isPrivateNoindex =
          noindexExact.has(urlPath)
          || urlPath === '/invite' || urlPath.startsWith('/invite/')
          || urlPath === '/app' || urlPath.startsWith('/app/')
          || urlPath === '/admin' || urlPath.startsWith('/admin/')
          || urlPath === '/staff' || urlPath.startsWith('/staff/');
        if (isPrivateNoindex) {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const isStaffEntry = urlPath === '/login-admin' || urlPath.startsWith('/admin') || urlPath.startsWith('/staff');
          const title = isStaffEntry ? `${siteName}` : siteName;
          return res.type('html').send(await injectMeta(spaTemplate, {
            title,
            description: siteName,
            canonical: `${base}${urlPath}`,
            noindex: true,
            robots: 'noindex, nofollow, noarchive',
            siteName,
          }));
        }
      } catch {
        // Fall back to static shell when dynamic meta injection fails.
      }

      // ZERO-04: only routes that exist in apps/web/src/main.tsx get the 200
      // shell. Everything else is a genuine 404 — the Persian not-found page
      // renders inside this shell for humans, and crawlers get noindex.
      if (!isSpaRoute(urlPath)) {
        try {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'تک پیشخوان').trim();
          return res.status(404).type('html').send(await injectMeta(spaTemplate, {
            noindex: true,
            robots: 'noindex, nofollow',
            title: `صفحه یافت نشد | ${siteName}`,
            description: `نشانی ${urlPath} در ${siteName} وجود ندارد.`,
            siteName,
          }));
        } catch { /* static shell below */ }
      }

      res.sendFile(path.join(dist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(200).json({
        ok: true,
        message: 'takpishkhan API is running. Build the web app (npm run build) to serve the UI from this server.',
        docs: '/api/health',
      });
    });
  }

  app.use('/api', notFoundHandler);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}