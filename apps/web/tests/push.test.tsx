import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';
import { currentPushState, enablePush } from '../src/lib/push';

vi.mock('../src/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
const originalPushManager = Object.getOwnPropertyDescriptor(window, 'PushManager');

const subscription = {
  endpoint: 'https://push.example.test/subscription/endpoint-1',
  toJSON: () => ({
    endpoint: 'https://push.example.test/subscription/endpoint-1',
    keys: { p256dh: 'p'.repeat(40), auth: 'a'.repeat(20) },
  }),
  unsubscribe: vi.fn(async () => true),
};

function installBrowserSubscription() {
  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => subscription),
      subscribe: vi.fn(),
    },
  };
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(window, 'PushManager', { configurable: true, value: class PushManager {} });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
      register: vi.fn(async () => registration),
    },
  });
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
  return registration;
}

function restoreDescriptor(target: object, key: PropertyKey, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  restoreDescriptor(window, 'isSecureContext', originalSecureContext);
  restoreDescriptor(window, 'PushManager', originalPushManager);
  restoreDescriptor(navigator, 'serviceWorker', originalServiceWorker);
});

describe('web push repair flow', () => {
  it('repairs a locally existing subscription on the server without re-requesting browser permission', async () => {
    const registration = installBrowserSubscription();
    vi.mocked(api.get).mockResolvedValue({ data: { enabled: true, publicKey: 'public-vapid-key' } } as never);
    vi.mocked(api.post).mockResolvedValue({ ok: true } as never);

    const result = await enablePush();

    expect(result).toBe('subscribed');
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledWith('/api/push/subscribe', subscription.toJSON());
  });

  it('shows a real server-side mismatch as repairable, then reports subscribed after endpoint registration', async () => {
    installBrowserSubscription();
    vi.mocked(api.get)
      .mockResolvedValueOnce({ data: { enabled: true, registered: false } } as never)
      .mockResolvedValueOnce({ data: { enabled: true, publicKey: 'public-vapid-key' } } as never)
      .mockResolvedValueOnce({ data: { enabled: true, registered: true } } as never);
    vi.mocked(api.post).mockResolvedValue({ ok: true } as never);

    expect(await currentPushState()).toBe('unsubscribed');
    expect(await enablePush()).toBe('subscribed');
    expect(await currentPushState()).toBe('subscribed');
    expect(api.post).toHaveBeenCalledWith('/api/push/subscribe', subscription.toJSON());
  });

  it('treats an unreachable status check as unknown, not as a false broken-connection diagnosis', async () => {
    installBrowserSubscription();
    vi.mocked(api.get).mockRejectedValue(new Error('temporary network error'));

    expect(await currentPushState()).toBe('unknown');
  });
});
