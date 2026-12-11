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
import { pushRouter } from '../routes/push.js';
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
  const hsts = env.isProd && (await getBool('security.hsts').catch(() => true))
    ? { maxAge: 15552000, includeSubDomains: true }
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
      const [ga, gtm, enamadEnabled] = await Promise.all([
        getString('seo.ga_measurement_id').catch(() => ''),
        getString('seo.gtm_container_id').catch(() => ''),
        getBool('site.enamad_enabled').catch(() => false),
      ]);
      if (!ga && !gtm && !enamadEnabled) return next();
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
  app.use(['/api/payments','/api/v1/payments'], captureRouteMount(['/api/payments','/api/v1/payments']), paymentsRouter);
  app.use(['/api/captcha','/api/v1/captcha'], captureRouteMount(['/api/captcha','/api/v1/captcha']), captchaRouter);
  app.use(['/api/wallet','/api/v1/wallet'], captureRouteMount(['/api/wallet','/api/v1/wallet']), walletRouter);
  app.use(['/api/monitoring','/api/v1/monitoring'], captureRouteMount(['/api/monitoring','/api/v1/monitoring']), monitoringRouter);
  app.use(['/api/discount-codes','/api/v1/discount-codes'], captureRouteMount(['/api/discount-codes','/api/v1/discount-codes']), discountsRouter);
  app.use(['/api/referrals','/api/v1/referrals'], captureRouteMount(['/api/referrals','/api/v1/referrals']), referralsRouter);
  app.use(['/api/support','/api/v1/support'], captureRouteMount(['/api/support','/api/v1/support']), supportRouter);
  app.use(['/api/maintenance-chat','/api/v1/maintenance-chat'], captureRouteMount(['/api/maintenance-chat','/api/v1/maintenance-chat']), maintenanceChatRouter);
  app.use(['/api/push','/api/v1/push'], captureRouteMount(['/api/push','/api/v1/push']), pushRouter);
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
    const injectMeta = (html: string, meta: { title?: string; description?: string; canonical?: string; image?: string; noindex?: boolean; robots?: string; ogTitle?: string; ogDescription?: string; jsonLd?: unknown }) => {
      let out = html;
      if (meta.title) out = out.replace(/<title>[^<]*<\/title>/, `<title>${escHtml(meta.title)}</title>`);
      if (meta.description) out = out.replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escHtml(meta.description)}" />`);
      const extra: string[] = [];
      const robots = meta.robots || (meta.noindex ? 'noindex, nofollow' : '');
      if (robots) extra.push(`<meta name="robots" content="${escHtml(robots)}" />`);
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
      extra.push('<meta property="og:type" content="website" />');
      if (meta.image) {
        const safe = escHtml(meta.image);
        extra.push(`<meta property="og:image" content="${safe}" />`);
        extra.push('<meta name="twitter:card" content="summary_large_image" />');
        extra.push(`<meta name="twitter:image" content="${safe}" />`);
      } else {
        extra.push('<meta name="twitter:card" content="summary" />');
      }
      if (meta.jsonLd) extra.push(`<script type="application/ld+json">${JSON.stringify(meta.jsonLd).replace(/</g, '\\u003c')}</script>`);
      if (extra.length) out = out.replace('</head>', `    ${extra.join('\n    ')}\n  </head>`);
      return out;
    };

    app.get(/^(?!\/api\/|\/uploads\/).*/, async (req, res) => {
      // 103 Early Hints can start the font (and, on the landing, the hero)
      // while the HTML itself is still being framed — before the loading
      // screen even paints. Node supports it; proxies that strip 103 do no harm.
      const links = req.path === '/' ? [fontLink, heroLink] : [fontLink];
      try {
        (res as unknown as { writeEarlyHints?: (hints: { link: string[] }) => void })
          .writeEarlyHints?.({ link: links });
      } catch { /* early hints are strictly optional */ }
      res.setHeader('Link', links.join(', '));
      res.setHeader('Cache-Control', 'no-cache');

      try {
        const urlPath = req.path.replace(/\/+$/, '') || '/';
        const serviceMatch = urlPath.match(/^\/services\/([^/]+)$/);
        if (serviceMatch) {
          const slug = decodeURIComponent(serviceMatch[1]);
          const { getServiceBySlug } = await import('../modules/catalog/service.js');
          const { getString, getBool } = await import('../modules/settings/service.js');
          const service = await getServiceBySlug(slug);
          if (service && service.isPublished && !service.isCustom) {
            const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'پیشخوان').trim();
            const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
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
            const title = String(seo.metaTitle || '').trim() || `${service.title} | خدمات ${siteName}`;
            const ogTitle = String(seo.ogTitle || '').trim() || title;
            const ogDescription = String(seo.ogDescription || '').trim() || desc;
            const showPrices = await getBool('services.show_prices_publicly').catch(() => true);
            const noindex = seo.robotsIndex === false || seo.noindex === true;
            const nofollow = seo.robotsFollow === false || seo.nofollow === true;
            const faqItems = Array.isArray(seo.faq)
              ? seo.faq.filter((f: any) => f && String(f.question || '').trim() && String(f.answer || '').trim()).slice(0, 20)
              : [];
            const serviceJsonLd: Record<string, unknown> = {
              '@type': 'Service',
              name: service.title,
              alternateName: String(seo.h1Title || '').trim() || undefined,
              description: desc || undefined,
              url: canonical,
              image,
              serviceType: service.categoryTitle || undefined,
              provider: { '@type': 'Organization', name: siteName, url: base },
              areaServed: { '@type': 'Country', name: 'IR' },
              ...(Array.isArray(seo.keywords) && seo.keywords.length ? { keywords: seo.keywords.join(', ') } : {}),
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
            const graph: Record<string, unknown>[] = [
              serviceJsonLd,
              {
                '@type': 'BreadcrumbList',
                itemListElement: [
                  { '@type': 'ListItem', position: 1, name: 'صفحه اصلی', item: `${base}/` },
                  { '@type': 'ListItem', position: 2, name: 'خدمات', item: `${base}/services` },
                  { '@type': 'ListItem', position: 3, name: service.title, item: canonical },
                ],
              },
              {
                '@type': 'WebPage',
                name: ogTitle,
                description: ogDescription || desc || undefined,
                url: canonical,
                inLanguage: 'fa-IR',
                ...(String(seo.aiSummary || '').trim() ? { abstract: String(seo.aiSummary).trim() } : {}),
                isPartOf: { '@type': 'WebSite', name: siteName, url: base },
                about: { '@type': 'Thing', name: service.title },
              },
            ];
            if (faqItems.length) {
              graph.push({
                '@type': 'FAQPage',
                mainEntity: faqItems.map((f: any) => ({
                  '@type': 'Question',
                  name: String(f.question).trim(),
                  acceptedAnswer: { '@type': 'Answer', text: String(f.answer).trim() },
                })),
              });
            }
            const jsonLd = { '@context': 'https://schema.org', '@graph': graph };
            const robots = `${noindex ? 'noindex' : 'index'}, ${nofollow ? 'nofollow' : 'follow'}`;
            return res.type('html').send(injectMeta(spaTemplate, {
              title,
              description: desc || `جزئیات خدمت ${service.title}، مدارک لازم، زمان انجام و ثبت درخواست آنلاین در ${siteName}.`,
              canonical,
              image,
              jsonLd,
              noindex,
              robots,
              ogTitle,
              ogDescription,
            }));
          }
          return res.type('html').send(injectMeta(spaTemplate, { noindex: true, title: 'خدمت یافت نشد | پیشخوان' }));
        }

        if (urlPath === '/services') {
          const { getString } = await import('../modules/settings/service.js');
          const siteName = ((await getString('site.short_name').catch(() => '')) || (await getString('site.name').catch(() => '')) || 'پیشخوان').trim();
          const base = (((await getString('seo.canonical_base').catch(() => '')) || `${req.protocol}://${req.get('host') ?? ''}`) as string).replace(/\/+$/, '');
          const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
          const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
          const canonical = q
            ? `${base}/services`
            : (category ? `${base}/services?category=${encodeURIComponent(category)}` : `${base}/services`);
          return res.type('html').send(injectMeta(spaTemplate, {
            title: `خدمات ${siteName} | فهرست خدمات و ثبت درخواست آنلاین`,
            description: `فهرست خدمات ${siteName} را ببینید، شرایط و مدارک هر خدمت را بررسی کنید و درخواست خود را آنلاین ثبت کنید.`,
            canonical,
            noindex: Boolean(q),
          }));
        }
      } catch {
        // Fall back to static shell when dynamic meta injection fails.
      }

      res.sendFile(path.join(dist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(200).json({
        ok: true,
        message: 'Pishkan API is running. Build the web app (npm run build) to serve the UI from this server.',
        docs: '/api/health',
      });
    });
  }

  app.use('/api', notFoundHandler);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
