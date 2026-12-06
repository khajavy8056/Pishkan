import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';
import { currentPushState, enablePush } from '../src/lib/push';

vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
const originalPushManager = Object.getOwnPropertyDescriptor(window, 'PushManager');
const key = 'BAECAw'; // test key bytes

function makeSubscription(applicationServerKey?: ArrayBuffer) {
  return {
    endpoint: 'https://push.example.test/subscription/endpoint-1',
    options: { applicationServerKey },
    toJSON: () => ({ endpoint: 'https://push.example.test/subscription/endpoint-1', keys: { p256dh: 'p'.repeat(40), auth: 'a'.repeat(20) } }),
    unsubscribe: vi.fn(async () => true),
  };
}

function installBrowser(subscription: ReturnType<typeof makeSubscription> | null = makeSubscription()) {
  const registration = {
    scope: 'https://example.test/', active: { state: 'activated' },
    pushManager: { getSubscription: vi.fn(async () => subscription), subscribe: vi.fn(async () => makeSubscription()) },
  };
  const sw = { getRegistration: vi.fn(async () => registration), ready: Promise.resolve(registration), register: vi.fn(async () => registration), controller: {} };
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(window, 'PushManager', { configurable: true, value: class PushManager {} });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
  vi.mocked(api.get).mockResolvedValue({ data: { enabled: true, publicKey: key } } as never);
  vi.mocked(api.post).mockImplementation(async (path) => (path === '/api/push/subscription-status'
    ? { data: { enabled: true, registered: true, publicKey: key } }
    : { data: { subscribed: true } }) as never);
  return { registration, sw, subscription };
}

function restoreDescriptor(target: object, name: PropertyKey, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, name, descriptor);
  else Reflect.deleteProperty(target, name);
}

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  restoreDescriptor(window, 'isSecureContext', originalSecureContext);
  restoreDescriptor(navigator, 'serviceWorker', originalServiceWorker);
  restoreDescriptor(window, 'PushManager', originalPushManager);
});

describe('web push activation and repair', () => {
  it('repairs an existing subscription without asking for permission again', async () => {
    const { registration, subscription } = installBrowser();
    expect(await enablePush()).toBe('subscribed');
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledWith('/api/push/subscribe', subscription!.toJSON());
  });

  it('waits until a newly registered worker is active before subscribing', async () => {
    const { registration, sw } = installBrowser(null);
    registration.active = null as never;
    let makeReady!: (value: typeof registration) => void;
    sw.ready = new Promise((resolve) => { makeReady = resolve; });
    sw.getRegistration.mockResolvedValue(undefined as never);
    const pending = enablePush();
    await vi.waitFor(() => expect(sw.register).toHaveBeenCalledWith('/sw.js', { scope: '/' }));
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    registration.active = { state: 'activated' };
    makeReady(registration);
    expect(await pending).toBe('subscribed');
    expect(registration.pushManager.subscribe).toHaveBeenCalledOnce();
  });

  it('starts the permission request synchronously inside the user action, never during silent repair', async () => {
    installBrowser(null);
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'granted') });
    expect(await enablePush()).toBe('permission-required');
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    const pending = enablePush(true);
    expect(Notification.requestPermission).toHaveBeenCalledOnce();
    expect(await pending).toBe('subscribed');
  });

  it('stops waiting when the browser never answers the permission request', async () => {
    installBrowser(null);
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(() => new Promise(() => {})) });
    vi.useFakeTimers();
    try {
      const pending = enablePush(true);
      await vi.advanceTimersByTimeAsync(60001);
      expect(await pending).toBe('permission-timeout');
      expect(api.get).not.toHaveBeenCalled();
      expect(await enablePush()).toBe('permission-required');
    } finally { vi.useRealTimers(); }
  });

  it('continues when a silent permission change is observed, without polling after completion', async () => {
    const { registration } = installBrowser(null);
    const notification = { permission: 'default', requestPermission: vi.fn(() => new Promise(() => {})) };
    vi.stubGlobal('Notification', notification);
    vi.useFakeTimers();
    try {
      const pending = enablePush(true);
      notification.permission = 'granted';
      await vi.advanceTimersByTimeAsync(501);
      expect(await pending).toBe('subscribed');
      expect(registration.pushManager.subscribe).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('never subscribes when the browser permission is denied or dismissed', async () => {
    const { registration } = installBrowser(null);
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'denied') });
    expect(await enablePush(true)).toBe('denied');
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'default') });
    expect(await enablePush(true)).toBe('permission-required');
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('coalesces concurrent activation attempts on the same page', async () => {
    const { registration } = installBrowser(null);
    const first = enablePush();
    const second = enablePush();
    expect(first).toBe(second);
    expect(await first).toBe('subscribed');
    expect(registration.pushManager.subscribe).toHaveBeenCalledOnce();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('does not subscribe when a worker remains inactive past the deadline', async () => {
    const { registration, sw } = installBrowser(null);
    registration.active = null as never;
    sw.ready = new Promise(() => {});
    vi.useFakeTimers();
    try {
      const pending = enablePush();
      await vi.advanceTimersByTimeAsync(15001);
      expect(await pending).toBe('sw-unavailable');
      expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('only reports subscribed after the server explicitly confirms storage', async () => {
    installBrowser();
    vi.mocked(api.post).mockResolvedValue({ data: { subscribed: false } } as never);
    expect(await enablePush()).toBe('registration-failed');
  });

  it('sends the endpoint in a POST body for status and repairs a missing server registration', async () => {
    const { subscription } = installBrowser();
    vi.mocked(api.post).mockResolvedValueOnce({ data: { enabled: true, registered: false, publicKey: key } } as never)
      .mockResolvedValueOnce({ data: { subscribed: true } } as never)
      .mockResolvedValueOnce({ data: { enabled: true, registered: true, publicKey: key } } as never);
    expect(await currentPushState()).toBe('unsubscribed');
    expect(await enablePush()).toBe('subscribed');
    expect(await currentPushState()).toBe('subscribed');
    expect(api.post).toHaveBeenCalledWith('/api/push/subscription-status', { endpoint: subscription!.endpoint });
  });

  it('replaces a subscription bound to an old VAPID key instead of falsely marking it active', async () => {
    const old = makeSubscription(new Uint8Array([4, 9, 9]).buffer);
    const { registration } = installBrowser(old);
    expect(await currentPushState()).toBe('unsubscribed');
    expect(await enablePush()).toBe('subscribed');
    expect(old.unsubscribe).toHaveBeenCalledOnce();
    expect(api.post).toHaveBeenCalledWith('/api/push/unsubscribe', { endpoint: old.endpoint });
    expect(registration.pushManager.subscribe).toHaveBeenCalledOnce();
  });

  it('keeps a subscription bound to the current key', async () => {
    const existing = makeSubscription(new Uint8Array([4, 1, 2, 3]).buffer);
    const { registration } = installBrowser(existing);
    expect(await currentPushState()).toBe('subscribed');
    expect(await enablePush()).toBe('subscribed');
    expect(existing.unsubscribe).not.toHaveBeenCalled();
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it('does not create a duplicate if the old subscription could not be removed', async () => {
    const old = makeSubscription(new Uint8Array([4, 9, 9]).buffer);
    old.unsubscribe.mockResolvedValue(false);
    const { registration } = installBrowser(old);
    expect(await enablePush()).toBe('subscription-unavailable');
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it('distinguishes worker, browser push service, session and server failures', async () => {
    const { registration, sw } = installBrowser(null);
    sw.getRegistration.mockRejectedValueOnce(new Error('worker unavailable'));
    expect(await enablePush()).toBe('sw-unavailable');
    registration.pushManager.subscribe.mockRejectedValueOnce(new DOMException('push unavailable', 'AbortError'));
    expect(await enablePush()).toBe('push-service-unavailable');
    vi.mocked(api.get).mockRejectedValueOnce({ status: 401 });
    expect(await enablePush()).toBe('session-expired');
    vi.mocked(api.get).mockRejectedValueOnce(new Error('network'));
    expect(await enablePush()).toBe('server-unreachable');
  });

  it('treats an unreachable status check as unknown, not a false repair diagnosis', async () => {
    installBrowser();
    vi.mocked(api.post).mockRejectedValue(new Error('network'));
    expect(await currentPushState()).toBe('unknown');
  });

  it('does not interpret subscription read failure as missing and attempt a duplicate subscription', async () => {
    const { registration } = installBrowser();
    registration.pushManager.getSubscription.mockRejectedValue(new Error('unavailable'));
    expect(await currentPushState()).toBe('unsubscribed');
    expect(await enablePush()).toBe('subscription-unavailable');
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  });
});
