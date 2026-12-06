import { api } from './api';

/** Web Push requires permission, an active worker, a browser subscription and
 * registration with this account. None of these alone proves delivery. */
export type PushSupport = 'ready' | 'unsupported' | 'insecure';

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  if (!window.isSecureContext) return 'insecure';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  return 'ready';
}

export type PushState = 'subscribed' | 'unsubscribed' | 'denied' | 'default' | 'unsupported' | 'insecure' | 'unknown';
export type EnablePushResult = 'subscribed' | 'denied' | 'permission-required' | 'unsupported' | 'insecure' | 'server-off'
  | 'permission-timeout' | 'sw-unavailable' | 'subscription-unavailable' | 'push-service-unavailable' | 'session-expired' | 'server-unreachable' | 'registration-failed' | 'error';

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, timeout]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
}

const SW_PROBE_MS = 3000;
const SW_READY_MS = 15000;
const SW_CALL_MS = 8000;
const HTTP_CALL_MS = 8000;

const PERMISSION_WAIT_MS = 60000;

/** Some mobile browsers change the permission but leave the request promise
 * pending after their UI closes. Observe the authoritative permission too,
 * while keeping the request itself synchronous with the user's click. */
function requestNotificationPermission(): Promise<NotificationPermission | 'timeout'> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: NotificationPermission | 'timeout') => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(deadline);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
      resolve(value);
    };
    const check = () => {
      const permission = Notification.permission;
      if (permission === 'granted' || permission === 'denied') finish(permission);
    };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    const poll = setInterval(check, 500);
    const deadline = setTimeout(() => {
      check();
      finish('timeout');
    }, PERMISSION_WAIT_MS);
    try {
      // No await before this call: browsers may require a fresh user gesture.
      const request = Notification.requestPermission();
      Promise.resolve(request).then((value) => {
        // A callback-only implementation may return undefined. Keep observing.
        check();
        if (value === 'granted' || value === 'denied' || value === 'default') finish(value);
      }, () => { check(); finish('default'); });
      check();
    } catch { check(); finish('default'); }
  });
}

/** A newly registered worker can still be installing. PushManager.subscribe
 * requires an ACTIVE worker; never fall back to an installing registration. */
async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  let registration = await withTimeout(navigator.serviceWorker.getRegistration('/'), SW_PROBE_MS, 'worker lookup timed out');
  if (!registration) registration = await withTimeout(navigator.serviceWorker.register('/sw.js', { scope: '/' }), SW_READY_MS, 'worker registration timed out');
  if (registration.active) return registration;
  const ready = await withTimeout(navigator.serviceWorker.ready, SW_READY_MS, 'worker activation timed out');
  if (!ready.active || (registration.scope && ready.scope !== registration.scope)) throw new Error('worker is not active');
  return ready;
}

async function currentSubscription(registration: ServiceWorkerRegistration): Promise<PushSubscription | null> {
  return withTimeout(registration.pushManager.getSubscription(), SW_CALL_MS, 'subscription lookup timed out');
}

function urlBase64ToUint8Array(value: string): Uint8Array {
  const base64 = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

/** Only replace a subscription when its application key is actually known and differs. */
function keyMismatch(subscription: PushSubscription, serverKey: string | null | undefined): boolean {
  const key = subscription.options?.applicationServerKey;
  if (!key || !serverKey) return false;
  try {
    const expected = urlBase64ToUint8Array(serverKey);
    const actual = new Uint8Array(key);
    return expected.length !== actual.length || expected.some((byte, i) => byte !== actual[i]);
  } catch {
    return false;
  }
}

export async function currentPushState(): Promise<PushState> {
  const support = pushSupport();
  if (support !== 'ready') return support;
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'default') return 'default';
  let registration: ServiceWorkerRegistration;
  try { registration = await pushRegistration(); } catch { return 'unsubscribed'; }
  let subscription: PushSubscription | null;
  try { subscription = await currentSubscription(registration); } catch { return 'unsubscribed'; }
  if (!subscription) return 'unsubscribed';
  try {
    const server = await withTimeout(
      api.post<{ data: { enabled: boolean; registered: boolean; publicKey?: string | null } }>('/api/push/subscription-status', { endpoint: subscription.endpoint }),
      HTTP_CALL_MS, 'subscription status timed out',
    );
    if (!server.data || typeof server.data.enabled !== 'boolean' || typeof server.data.registered !== 'boolean') return 'unknown';
    return server.data.enabled && server.data.registered && !keyMismatch(subscription, server.data.publicKey) ? 'subscribed' : 'unsubscribed';
  } catch {
    // An unreachable API is not proof that an existing subscription is broken.
    return 'unknown';
  }
}

function serverFailure(error: unknown): EnablePushResult {
  const status = typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 0;
  if (status === 401 || status === 403) return 'session-expired';
  return status >= 400 && status < 500 ? 'registration-failed' : 'server-unreachable';
}

/**
 * `promptPermission` is true only from an explicit user action. The permission
 * prompt starts before the first await so browsers requiring a user gesture can
 * actually open it. An automatic repair never asks for permission.
 */
let activationInFlight: Promise<EnablePushResult> | null = null;

export function enablePush(promptPermission = false): Promise<EnablePushResult> {
  if (activationInFlight) return activationInFlight;
  const pending = doEnablePush(promptPermission);
  activationInFlight = pending;
  const clear = () => { if (activationInFlight === pending) activationInFlight = null; };
  void pending.then(clear, clear);
  return pending;
}

async function doEnablePush(promptPermission: boolean): Promise<EnablePushResult> {
  const support = pushSupport();
  if (support !== 'ready') return support;
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'default' && !promptPermission) return 'permission-required';
  const permission = Notification.permission === 'default' ? await requestNotificationPermission() : Notification.permission;
  if (permission === 'timeout') return 'permission-timeout';
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'permission-required';

  let publicKey: string;
  try {
    const response = await withTimeout(api.get<{ data: { enabled: boolean; publicKey: string | null } }>('/api/push/public-key'), HTTP_CALL_MS, 'public key timed out');
    if (!response.data || typeof response.data.enabled !== 'boolean') return 'server-unreachable';
    if (!response.data.enabled) return 'server-off';
    if (!response.data.publicKey) return 'registration-failed';
    publicKey = response.data.publicKey;
  } catch (error) { return serverFailure(error); }

  let registration: ServiceWorkerRegistration;
  try { registration = await pushRegistration(); } catch { return 'sw-unavailable'; }
  let subscription: PushSubscription | null;
  try { subscription = await currentSubscription(registration); } catch { return 'subscription-unavailable'; }

  if (subscription && keyMismatch(subscription, publicKey)) {
    // A subscription belongs to the VAPID key it was created with. Reposting
    // an old key after a server restore makes registration appear successful
    // but delivery can never work. Only replace after detecting a real mismatch.
    const oldEndpoint = subscription.endpoint;
    try {
      if (!(await withTimeout(subscription.unsubscribe(), SW_CALL_MS, 'unsubscribe timed out'))) return 'subscription-unavailable';
    } catch { return 'subscription-unavailable'; }
    await withTimeout(api.post('/api/push/unsubscribe', { endpoint: oldEndpoint }), HTTP_CALL_MS, 'unsubscribe request timed out').catch(() => undefined);
    subscription = null;
  }

  if (!subscription) {
    try {
      subscription = await withTimeout(registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      }), 20000, 'push service timed out');
    } catch { return 'push-service-unavailable'; }
  }
  try {
    const saved = await withTimeout(api.post<{ data: { subscribed: boolean } }>('/api/push/subscribe', subscription.toJSON()), HTTP_CALL_MS, 'subscribe request timed out');
    return saved.data?.subscribed === true ? 'subscribed' : 'registration-failed';
  } catch (error) { return serverFailure(error); }
}

export async function disablePush(): Promise<void> {
  if (pushSupport() !== 'ready') return;
  try {
    const registration = await pushRegistration();
    const subscription = await currentSubscription(registration);
    if (subscription) {
      await withTimeout(api.post('/api/push/unsubscribe', { endpoint: subscription.endpoint }), HTTP_CALL_MS, 'unsubscribe request timed out').catch(() => undefined);
      await subscription.unsubscribe().catch(() => undefined);
    }
  } catch { /* best effort */ }
}

/** Safe, actionable text: do not expose endpoints, keys or raw browser errors. */
export function pushFailureMessage(result: EnablePushResult): string {
  switch (result) {
    case 'sw-unavailable': return 'سرویس‌ورکر سایت فعال نشد. اتصال اینترنت را بررسی کنید و صفحه را تازه‌سازی کنید؛ اگر ادامه داشت، مدیر باید دسترسی فایل سرویس‌ورکر را بررسی کند.';
    case 'subscription-unavailable': return 'مرورگر نتوانست وضعیت اشتراک این دستگاه را بخواند یا اشتراک قدیمی را جایگزین کند. صفحه را تازه‌سازی کنید و دوباره تلاش کنید.';
    case 'push-service-unavailable': return 'مرورگر نتوانست به سرویس اعلان دستگاه متصل شود. اینترنت و دسترسی سرویس اعلان مرورگر را بررسی کنید و دوباره تلاش کنید؛ اجازهٔ اعلان به‌تنهایی کافی نیست.';
    case 'session-expired': return 'نشست یا دسترسی حساب برای ثبت دستگاه تأیید نشد. دوباره وارد حساب شوید و تلاش کنید.';
    case 'server-unreachable': return 'بررسی یا ثبت اعلان در سرور انجام نشد. اتصال اینترنت، ورود به حساب و وضعیت سرور را بررسی کنید و دوباره تلاش کنید.';
    case 'registration-failed': return 'سرور اشتراک این دستگاه را نپذیرفت. مدیر سامانه باید وضعیت سرویس اعلان را بررسی کند.';
    case 'permission-timeout': return 'مرورگر به درخواست اجازه پاسخ نداد. وضعیت اعلان را در تنظیمات مرورگر بررسی کنید و دوباره تلاش کنید.';
    case 'permission-required': return 'مرورگر هنوز اجازهٔ اعلان را تأیید نکرده است. برای فعال‌سازی دوباره دکمه را بزنید.';
    default: return 'اجازهٔ مرورگر برقرار است، اما ثبت اعلان این دستگاه تکمیل نشد. برای تلاش دوباره دکمه را بزنید.';
  }
}
