import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NotificationGate } from '../src/components/NotificationGate';
import { ToastProvider } from '../src/components/ui';

const push = vi.hoisted(() => ({
  currentPushState: vi.fn(),
  enablePush: vi.fn(),
}));

vi.mock('../src/lib/push', () => push);
vi.mock('../src/lib/pushGate', () => ({ markPushGateSettled: vi.fn() }));

function renderGate() {
  return render(<ToastProvider><NotificationGate kind="admin" /></ToastProvider>);
}

afterEach(() => {
  vi.unstubAllGlobals();
  push.currentPushState.mockReset();
  push.enablePush.mockReset();
});

describe('notification gate with browser permission already granted', () => {
  it('does not show an activation/permission prompt when system permission is allowed but device registration fails', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' });
    push.currentPushState.mockResolvedValue('unsubscribed');
    push.enablePush.mockResolvedValue('error');

    renderGate();

    expect(await screen.findByText('اجازهٔ مرورگر هست؛ اتصال اعلان کامل نیست')).toBeTruthy();
    expect(screen.getByText(/اجازهٔ نمایش اعلان در تنظیمات مرورگر فعال است/)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'فعال‌سازی اعلان‌ها' })).toBeNull();
    expect(screen.getByRole('button', { name: 'تلاش دوباره برای اتصال' })).toBeTruthy();
    expect(push.enablePush).toHaveBeenCalledTimes(1);
  });

  it('retries registration without asking for browser permission again', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' });
    push.currentPushState.mockResolvedValue('unsubscribed');
    push.enablePush.mockResolvedValueOnce('error').mockResolvedValueOnce('subscribed');

    renderGate();
    const retry = await screen.findByRole('button', { name: 'تلاش دوباره برای اتصال' });
    fireEvent.click(retry);

    await waitFor(() => expect(push.enablePush).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'فعال‌سازی اعلان‌ها' })).toBeNull();
  });
});
