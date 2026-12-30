import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { hasPermission } from '../lib/permissions.js';
import {
  hasPushSubscription, pushPublicKey, pushSubscriptionCount, subscribePush, unsubscribePush,
} from '../modules/notifications/push.js';
import {
  deviceBreakdown, pushDiagnostics, recentDeliveries, unregisterDevice,
  safePushErrorCode,
} from '../modules/notifications/fcm.js';
import { dispatchNotification } from '../modules/notifications/engine/index.js';

/**
 * Web Push device management. A staff member opts a device in from the free
 * queue page; from then on, that device rings when a new case lands in the
 * pool they are eligible for.
 */
export const pushRouter = Router();
pushRouter.use(requireAuth);

pushRouter.get('/public-key', asyncRoute(async (req, res) => {
  const state = await pushPublicKey();
  ok(res, { ...state, subscriptions: await pushSubscriptionCount(req.auth!.user.id) });
}));

async function subscriptionStatus(userId: string, endpoint: unknown) {
  const parsed = z.string().url().max(1000).safeParse(endpoint);
  if (!parsed.success) throw badRequest('نقطهٔ اتصال اعلان نامعتبر است.');
  const state = await pushPublicKey();
  return { enabled: state.enabled, registered: state.enabled && await hasPushSubscription(userId, parsed.data), publicKey: state.publicKey };
}

// GET is retained for older clients. New clients use POST so the endpoint is
// not exposed in proxy access logs, browser history or query strings.
pushRouter.get('/subscription-status', asyncRoute(async (req, res) => {
  const { publicKey: _publicKey, ...legacy } = await subscriptionStatus(req.auth!.user.id, req.query.endpoint);
  ok(res, legacy);
}));
pushRouter.post('/subscription-status', asyncRoute(async (req, res) => {
  ok(res, await subscriptionStatus(req.auth!.user.id, req.body?.endpoint));
}));

pushRouter.post('/subscribe', asyncRoute(async (req, res) => {
  const body = z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({
      p256dh: z.string().min(10).max(300),
      auth: z.string().min(5).max(300),
    }),
  }).parse(req.body);
  try {
    ok(res, await subscribePush(req.auth!.user.id, body));
  } catch {
    throw badRequest('ثبت اشتراک اعلان ناموفق بود؛ تنظیمات اعلان را بررسی کنید.');
  }
}));

pushRouter.post('/unsubscribe', asyncRoute(async (req, res) => {
  const body = z.object({ endpoint: z.string().max(1000) }).parse(req.body);
  ok(res, await unsubscribePush(req.auth!.user.id, body.endpoint));
}));


/* -------------------------------------------------------------------------- */
/*  Native push (FCM) — the customer app                                     */
/* -------------------------------------------------------------------------- */

/**
 * One sentence that tells the app — and the operator — what is actually true
 * about this account's phones.
 *
 * Three states, never collapsed: nothing registered, registered on the feed
 * only (Google unreachable, notices still arrive), registered with a Firebase
 * token (instant push works). The app renders this line verbatim.
 */
function registrationMessage(channels: { total: number; fcm: number; pushy: number; feed: number }): string {
  if (channels.fcm > 0) return 'این گوشی برای دریافت اعلان لحظه‌ای ثبت شده است.';
  if (channels.pushy > 0) {
    // Instant, but over the other network. Saying «با کمی تأخیر» here would be
    // false, and saying nothing about the path would leave the office wondering
    // why this phone is not on Firebase.
    return 'این گوشی برای دریافت اعلان لحظه‌ای از مسیر جایگزین (Pushy) ثبت شده است؛ چون سرویس گوگل از این گوشی/شبکه در دسترس نیست، اعلان‌ها از این مسیر می‌رسند.';
  }
  if (channels.feed > 0) {
    return 'این گوشی ثبت شده است و اعلان‌ها را داخل برنامه و در نوار اعلان می‌گیرد. سرویس اعلان گوگل (Firebase) از این گوشی یا شبکه در دسترس نیست، بنابراین اعلان با کمی تأخیر می‌رسد.';
  }
  return 'این گوشی هنوز برای دریافت اعلان ثبت نشده است.';
}

/**
 * Register this installation's FCM token.
 *
 * Called by the app on every sign-in and on every token refresh. It is
 * idempotent by design: the token is the identity, so calling it repeatedly is
 * the normal path, not an edge case.
 */
pushRouter.post('/devices', asyncRoute(async (req, res) => {
  const body = z.object({
    token: z.string().min(20).max(4096),
    platform: z.string().max(20).optional(),
    // 'fcm' when the app holds a Firebase token, 'pushy' when Firebase gave none
    // and the app registered on the alternative network instead, 'feed' when
    // neither exists and notices come from the feed. All three are registered
    // devices: the last two are phones Google cannot be reached from, not phones
    // that are missing.
    transport: z.enum(['fcm', 'feed', 'pushy']).optional(),
    /** The app's stable per-installation id, so one phone is never two devices. */
    installId: z.string().min(6).max(80).optional(),
    appVersion: z.string().max(40).optional(),
    deviceName: z.string().max(80).optional(),
    deviceMaker: z.string().max(40).optional(),
    // What the operating system told the app. A phone that revoked the
    // permission is still a known installation — it is one the engine must not
    // count as reachable, and the dashboard has to be able to say so.
    permission: z.enum(['granted', 'denied', 'unknown']).optional(),
  }).parse(req.body);
  const { registerInstallation } = await import('../modules/notifications/engine/index.js');
  const result = await registerInstallation({ userId: req.auth!.user.id, ...body });
  if (!result.ok) throw badRequest('توکن دستگاه معتبر نیست.');
  const channels = await deviceBreakdown(req.auth!.user.id);
  ok(res, {
    registered: true,
    transport: result.transport,
    devices: channels.total,
    // Three instant paths now: Google (fcm), the alternative network (pushy) and
    // the feed. The app's status card must be able to say which one this phone is
    // on, or a customer with a working Pushy token is told "بدون اتصال لحظه‌ای".
    fcmDevices: channels.fcm,
    pushyDevices: channels.pushy,
    feedDevices: channels.feed,
    message: registrationMessage(channels),
  });
}));

pushRouter.delete('/devices', asyncRoute(async (req, res) => {
  // The token may arrive in the body or as a query parameter: an HTTP client
  // that cannot attach a body to DELETE (the app's own helper is one) would
  // otherwise silently send "undefined" and leave the device registered.
  const body = z.object({
    token: z.string().min(1).max(4096).optional(),
  }).parse(req.body ?? {});
  const token = body.token ?? String(req.query.token ?? '');
  if (!token) throw badRequest('توکن دستگاه لازم است.');
  await unregisterDevice(req.auth!.user.id, token);
  ok(res, { registered: false });
}));

/**
 * "Are notifications set up on my phone?" — answered from the *server's* side,
 * which is the half the app cannot see: whether the token is stored, whether
 * the Firebase key works, and what was actually delivered.
 *
 * Scoped to the caller on purpose. A customer must not be able to read the
 * delivery history of anybody else, and must not learn the project id of the
 * Firebase account, so the operator-only fields are stripped for them.
 */
pushRouter.get('/devices/status', asyncRoute(async (req, res) => {
  // Anyone who may see settings is an operator here; a customer only ever gets
  // their own device count and never the Firebase project details.
  const isStaff = hasPermission(req.auth!.permissions, 'settings.view');
  const channels = await deviceBreakdown(req.auth!.user.id);
  const base = {
    devices: channels.total,
    // Three instant paths now: Google (fcm), the alternative network (pushy) and
    // the feed. The app's status card must be able to say which one this phone is
    // on, or a customer with a working Pushy token is told "بدون اتصال لحظه‌ای".
    fcmDevices: channels.fcm,
    pushyDevices: channels.pushy,
    feedDevices: channels.feed,
    message: registrationMessage(channels),
  };
  if (!isStaff) {
    ok(res, base);
    return;
  }
  ok(res, { ...base, ...(await pushDiagnostics()) });
}));

/** Send a test push to my own devices — the button in the admin panel. */
pushRouter.post('/test', asyncRoute(async (req, res) => {
  const body = z.object({ title: z.string().max(120).optional(), body: z.string().max(500).optional() }).parse(req.body ?? {});
  // The test button is not a special case: it goes through the central engine
  // like every other notice, so what an operator sees here is exactly what a
  // real event will do — same queue, same acceptance rules, same retry.
  const notificationId = `test:${Date.now()}`;
  const result = await dispatchNotification(req.auth!.user.id, {
    title: body.title || 'اعلان آزمایشی تک پیشخوان',
    body: body.body || 'اگر این پیام را در نوار اعلان می‌بینید، ارسال لحظه‌ای درست کار می‌کند.',
    link: '/app/notifications',
    tag: notificationId,
    kind: 'success',
    notificationId,
  }, { notificationId });
  // Report the real reason. The previous message collapsed every non-sent
  // outcome into "no registered device", which is only one of three very
  // different problems: sending is off, the credential is rejected, or there
  // really is no phone. Sending an operator to check the wrong thing is worse
  // than saying nothing.
  let message: string;
  if (result.sent > 0) {
    message = 'اعلان آزمایشی ارسال شد؛ چند ثانیه صبر کنید. اگر روی گوشی نیامد، بخش «اگر اعلان نرسید» در راهنما را ببینید.';
  } else if (result.skipped) {
    message = `ارسال نشد: ${result.skipped}`;
  } else if (result.failed > 0) {
    // Devices exist and the send was attempted: the failure is on the Google
    // side (key, project, blocked network). The delivery log has the code.
    message = 'ارسال به گوشی ناموفق بود. کلید Firebase یا دسترسی شبکه را بررسی کنید؛ کد خطا در گزارش تحویل پایین همین صفحه است.';
  } else if (result.feed > 0 && result.withoutDevice === 0) {
    // The account *is* registered — on the feed channel. Saying "no registered
    // phone" here is the exact sentence that sent the operator to check the app
    // while the phone was fine and only Google was unreachable.
    message = 'این گوشی ثبت شده است و اعلان‌ها را داخل برنامه و در نوار اعلان می‌گیرد؛ چون سرویس اعلان گوگل (Firebase) از این گوشی/شبکه در دسترس نیست، ارسال مستقیم انجام نشد. برای رسیدن سریع‌تر، VPN/سرویس گوگل را بررسی کنید.';
  } else if (result.withoutDevice > 0) {
    message = 'این حساب هیچ گوشی ثبت‌شده‌ای ندارد. در اپ با همین حساب وارد شوید و اجازهٔ اعلان را بدهید، سپس دوباره امتحان کنید.';
  } else {
    message = 'ارسال نشد؛ دلیل نامشخص است. گزارش تحویل پایین همین صفحه را ببینید.';
  }
  ok(res, { ...result, message });
}));

/** Delivery log, for diagnosing "it says sent but nothing arrived". */
pushRouter.get('/diagnostics', requirePermission('settings.view'), asyncRoute(async (req, res) => {
  const limit = Number(req.query.limit ?? 50);
  ok(res, {
    ...(await pushDiagnostics()),
    recent: (await recentDeliveries(limit)).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      channel: row.channel,
      ok: Boolean(row.ok),
      // Old logs may contain arbitrary provider text and credentials; never
      // expose those historical values in the diagnostics response either.
      errorCode: safePushErrorCode(row.error_code),
      errorText: null,
      tokenTail: row.device_token_tail,
      at: row.created_at,
    })),
  });
}));
