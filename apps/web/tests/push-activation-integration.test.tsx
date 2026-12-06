import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NotificationGate } from '../src/components/NotificationGate';
import { ToastProvider } from '../src/components/ui';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../src/lib/pushGate', () => ({ markPushGateSettled: vi.fn() }));

const descriptors = {
  secure: Object.getOwnPropertyDescriptor(window, 'isSecureContext'),
  push: Object.getOwnPropertyDescriptor(window, 'PushManager'),
  sw: Object.getOwnPropertyDescriptor(navigator, 'serviceWorker'),
};
function restore(target: object, key: string, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  restore(window, 'isSecureContext', descriptors.secure);
  restore(window, 'PushManager', descriptors.push);
  restore(navigator, 'serviceWorker', descriptors.sw);
  sessionStorage.clear();
});

describe('first activation, browser to UI', () => {
  it('continues registration and hides the message without reloading if permission changes but the browser promise stays pending', async () => {
    const notification = { permission: 'default', requestPermission: vi.fn(() => new Promise(() => {})) };
    const subscription = { endpoint: 'https://push.example.test/device', options: {}, toJSON: () => ({ endpoint: 'https://push.example.test/device', keys: { p256dh: 'p'.repeat(40), auth: 'a'.repeat(20) } }) };
    const manager = { getSubscription: vi.fn(async () => null), subscribe: vi.fn(async () => subscription) };
    const registration = { scope: 'https://example.test/', active: {}, pushManager: manager };
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: vi.fn(async () => registration), ready: Promise.resolve(registration), controller: null } });
    vi.stubGlobal('Notification', notification);
    vi.mocked(api.get).mockResolvedValue({ data: { enabled: true, publicKey: 'BAECAw' } } as never);
    let confirmSave!: (value: unknown) => void;
    vi.mocked(api.post).mockReturnValue(new Promise((resolve) => { confirmSave = resolve; }) as never);
    const timeouts = vi.spyOn(window, 'setTimeout');
    render(<ToastProvider><NotificationGate kind="admin" /></ToastProvider>);
    const activate = await screen.findByRole('button', { name: /فعال‌سازی/ });
    fireEvent.click(activate);
    expect(notification.requestPermission).toHaveBeenCalledOnce();
    expect((activate as HTMLButtonElement).disabled).toBe(true);
    notification.permission = 'granted';
    fireEvent.focus(window);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/push/subscribe', subscription.toJSON()));
    expect(screen.getByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeTruthy();
    expect((activate as HTMLButtonElement).disabled).toBe(true);
    confirmSave({ data: { subscribed: true } });
    await waitFor(() => expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull());
    expect(screen.getByText('اعلان‌های این دستگاه فعال شد.')).toBeTruthy();
    expect(timeouts.mock.calls.some(([, ms]) => ms === 1200)).toBe(false);
    timeouts.mockRestore();
  });
});
