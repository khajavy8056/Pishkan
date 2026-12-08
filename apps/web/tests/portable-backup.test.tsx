import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdminSystem } from '../src/pages/admin/Operations';
import { ToastProvider } from '../src/components/ui';
import { api } from '../src/lib/api';

vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ can: () => true, logout: vi.fn() }) }));
vi.mock('../src/components/shell', () => ({ AppShell: ({ children }: any) => <div>{children}</div>, PageHeader: () => null }));
vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), list: vi.fn(), post: vi.fn(), delete: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

describe('portable encrypted backup export', () => {
  it('requires matching recovery phrases and password and never persists either', async () => {
    vi.mocked(api.get).mockImplementation(async (url) => {
      if (url === '/api/system/status') return { data: { version: 'test', node: 'test', uptimeSeconds: 1, memoryMb: 1, migrations: { count: 1 } } } as never;
      if (url === '/api/system/backups/transfers') return { data: [] } as never;
      throw new Error('not configured');
    });
    vi.mocked(api.list).mockImplementation(async (url) => ({ data: url === '/api/system/backups' ? [{ id: 'bak-1', filename: 'backup.db', uploadsFilename: 'uploads.tar.gz', status: 'ok', createdAt: '2026-01-01T00:00:00.000Z' }] : [] } as never));
    vi.mocked(api.post).mockResolvedValue(new Blob(['encrypted']) as never);
    const urlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<ToastProvider><AdminSystem /></ToastProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /خروجی رمزگذاری‌شده قابل بازیابی/ }));
    expect(screen.getByText(/فایل‌های اصلی API و انتقال‌های قبلی رمزگذاری نمی‌شوند/)).toBeTruthy();
    const button = screen.getByRole('button', { name: 'ساخت و دانلود' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const phrase = 'a strong separate recovery phrase for this test';
    fireEvent.change(screen.getByLabelText(/عبارت بازیابی مستقل/), { target: { value: phrase } });
    fireEvent.change(screen.getByLabelText(/تکرار عبارت بازیابی/), { target: { value: 'different phrase' } });
    fireEvent.change(screen.getByLabelText(/رمز عبور حساب شما/), { target: { value: 'secret' } });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/تکرار عبارت بازیابی/), { target: { value: phrase } });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/system/backups/bak-1/portable-export', { recoveryPhrase: phrase, password: 'secret', confirm: true }));
    await waitFor(() => expect(urlSpy).toHaveBeenCalled());
    expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage)).not.toContain(phrase);
    expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage)).not.toContain('secret');
    await waitFor(() => expect(screen.queryByLabelText(/تکرار عبارت بازیابی/)).toBeNull());
  });
});
