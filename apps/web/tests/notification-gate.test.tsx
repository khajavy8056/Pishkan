import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NotificationGate } from '../src/components/NotificationGate';
import { ToastProvider } from '../src/components/ui';

const push = vi.hoisted(() => ({
  currentPushState: vi.fn(),
  enablePush: vi.fn(),
}));

vi.mock('../src/lib/push', async (importOriginal) => ({ ...await importOriginal<typeof import('../src/lib/push')>(), ...push }));
vi.mock('../src/lib/pushGate', () => ({ markPushGateSettled: vi.fn() }));

function renderGate() {
  return render(<ToastProvider><NotificationGate kind="admin" /></ToastProvider>);
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.removeItem('pishkan.notifGate.sessionDismissed');
  window.localStorage.removeItem('pishkan.notifGate.customerDismissedAt');
  push.currentPushState.mockReset();
  push.enablePush.mockReset();
});

describe('notification gate with browser permission already granted', () => {
  it('stays completely quiet when browser permission and the device subscription are already active', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' });
    push.currentPushState.mockResolvedValue('subscribed');

    renderGate();

    await waitFor(() => expect(push.currentPushState).toHaveBeenCalledTimes(1));
    expect(push.enablePush).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull();
  });

  it('does not interrupt work with a modal when the permission has not been requested', async () => {
    vi.stubGlobal('Notification', { permission: 'default' });
    push.currentPushState.mockResolvedValue('default');

    renderGate();

    expect(await screen.findByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'فعال‌سازی اعلان‌ها' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بعداً' }));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull());
    expect(window.sessionStorage.getItem('pishkan.notifGate.sessionDismissed')).toBe('1');
  });

  it('stays completely quiet when the silent background repair cannot register the device', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' });
    push.currentPushState.mockResolvedValue('unsubscribed');
    push.enablePush.mockResolvedValue('error');

    renderGate();

    // The recurring amber card is gone: a failed silent repair retries on the
    // next load instead of nagging on every one.
    await waitFor(() => expect(push.enablePush).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'فعال‌سازی اعلان‌ها' })).toBeNull();
  });

  it('stays quiet about a transient status-check failure on load', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' });
    push.currentPushState.mockResolvedValue('unknown');

    renderGate();

    await waitFor(() => expect(push.currentPushState).toHaveBeenCalledTimes(1));
    expect(push.enablePush).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull();
  });

  it('still explains that the manager must enable server push when the silent check finds it disabled', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' });
    push.currentPushState.mockResolvedValue('unsubscribed');
    push.enablePush.mockResolvedValue('server-off');

    renderGate();

    expect(await screen.findByText('ارسال اعلان در تنظیمات سامانه خاموش است')).toBeTruthy();
    expect(screen.getByText(/مدیر سامانه باید آن را فعال کند/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'تلاش دوباره' })).toBeNull();
  });

  it('explains an actual browser push-service failure after an explicit activation and keeps the retry above floating widgets', async () => {
    const notification = { permission: 'default' as NotificationPermission };
    vi.stubGlobal('Notification', notification);
    push.currentPushState.mockResolvedValue('default');
    push.enablePush.mockResolvedValue('push-service-unavailable');

    renderGate();
    await screen.findByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' });
    // The user grants the permission from the browser UI, then returns to the
    // page: the resume handler activates explicitly and reports the failure.
    notification.permission = 'granted';
    fireEvent.focus(window);

    expect(await screen.findByText(/مرورگر نتوانست به سرویس اعلان دستگاه متصل شود/)).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.className).toContain('z-[45]');
    fireEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    await waitFor(() => expect(push.enablePush).toHaveBeenLastCalledWith(true));
  });

  it('explains a permission timeout and stops the spinner', async () => {
    vi.stubGlobal('Notification', { permission: 'default' });
    push.currentPushState.mockResolvedValue('default');
    push.enablePush.mockResolvedValue('permission-timeout');
    renderGate();
    fireEvent.click(await screen.findByRole('button', { name: 'فعال‌سازی' }));
    expect(await screen.findByText(/مرورگر به درخواست اجازه پاسخ نداد/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'فعال‌سازی' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('resumes after a late permission grant on returning to the page', async () => {
    const notification = { permission: 'default' };
    vi.stubGlobal('Notification', notification);
    push.currentPushState.mockResolvedValue('default');
    push.enablePush.mockResolvedValueOnce('permission-timeout').mockResolvedValueOnce('subscribed');
    renderGate();
    fireEvent.click(await screen.findByRole('button', { name: 'فعال‌سازی' }));
    expect(await screen.findByText(/مرورگر به درخواست اجازه پاسخ نداد/)).toBeTruthy();
    notification.permission = 'granted';
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull());
    expect(push.enablePush).toHaveBeenCalledTimes(2);
  });

  it('does not reopen a dismissed prompt when an in-flight activation later fails', async () => {
    vi.stubGlobal('Notification', { permission: 'default' });
    push.currentPushState.mockResolvedValue('default');
    let resolve!: (value: string) => void;
    push.enablePush.mockReturnValue(new Promise((done) => { resolve = done; }));
    renderGate();
    fireEvent.click(await screen.findByRole('button', { name: 'فعال‌سازی' }));
    fireEvent.click(screen.getByRole('button', { name: 'بعداً' }));
    resolve('permission-timeout');
    await waitFor(() => expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull());
  });

  it('retries registration without asking for browser permission again', async () => {
    vi.stubGlobal('Notification', { permission: 'default' });
    push.currentPushState.mockResolvedValue('default');
    push.enablePush.mockResolvedValueOnce('error').mockResolvedValueOnce('subscribed');

    renderGate();
    // First attempt fails while the browser permission is still 'default':
    // the card stays in its neutral prompt state — no dialog, no alert.
    fireEvent.click(await screen.findByRole('button', { name: 'فعال‌سازی' }));
    await waitFor(() => expect(push.enablePush).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'فعال‌سازی اعلان‌ها' })).toBeNull();

    // The retry uses the very same in-page button — the browser permission
    // prompt is never requested a second time — and the card clears on success.
    fireEvent.click(screen.getByRole('button', { name: 'فعال‌سازی' }));
    await waitFor(() => expect(push.enablePush).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'وضعیت اعلان‌های این دستگاه' })).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'فعال‌سازی اعلان‌ها' })).toBeNull();
  });
});
