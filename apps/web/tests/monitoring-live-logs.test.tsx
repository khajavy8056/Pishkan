import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AdminMonitoring } from '../src/pages/admin/Monitoring';
import { ToastProvider } from '../src/components/ui';
import { api } from '../src/lib/api';

vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('../src/components/shell', () => ({ AppShell: ({ children }: any) => <div>{children}</div>, PageHeader: () => null }));
vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), list: vi.fn(), post: vi.fn(), delete: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

describe('live monitoring logs', () => {
  it('refreshes without overlap and reports failures without presenting stale data as current', async () => {
    vi.useFakeTimers();
    vi.mocked(api.get).mockResolvedValue({ data: null } as never);
    vi.mocked(api.list).mockResolvedValueOnce({ data: [], total: 0 } as never)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ data: [], total: 0 } as never);
    render(<ToastProvider><AdminMonitoring /></ToastProvider>);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole('tab', { name: 'لاگ‌ها' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/آخرین دریافت موفق/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/داده‌های قبلی ممکن است قدیمی باشند/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/داده‌های قبلی ممکن است قدیمی باشند/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'توقف نمایش زنده' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    const stopped = vi.mocked(api.list).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(api.list).toHaveBeenCalledTimes(stopped);
    expect(screen.getByText('نمایش زنده متوقف است')).toBeTruthy();
  });
});
