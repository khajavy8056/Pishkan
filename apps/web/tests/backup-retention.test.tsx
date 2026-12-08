import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdminSystem } from '../src/pages/admin/Operations';
import { ToastProvider } from '../src/components/ui';
import { api } from '../src/lib/api';

vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ can: () => true, logout: vi.fn() }) }));
vi.mock('../src/components/shell', () => ({ AppShell: ({ children }: any) => <div>{children}</div>, PageHeader: () => null }));
vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), list: vi.fn(), post: vi.fn(), delete: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

describe('offsite retention incident review', () => {
  it('shows remote parts and requires the account password to acknowledge without deleting', async () => {
    let reviewed = false;
    vi.mocked(api.get).mockImplementation(async (url) => {
      if (url === '/api/system/status') return { data: { version: 'test', node: 'test', uptimeSeconds: 1, memoryMb: 1, migrations: { count: 1 } } } as never;
      if (url === '/api/system/backups/transfers') return { data: [] } as never;
      if (url === '/api/system/backups/retention/incidents') return { data: reviewed ? [] : [{ id: 'obat-1', backup_id: 'bak-1', status: 'partial', parts: [{ target: 'sftp', remote_path: 'dir/object', status: 'deleting' }] }] } as never;
      throw new Error('not configured');
    });
    vi.mocked(api.list).mockResolvedValue({ data: [] } as never);
    vi.mocked(api.post).mockImplementation(async () => { reviewed = true; return { data: {} } as never; });
    render(<ToastProvider><AdminSystem /></ToastProvider>);
    expect(await screen.findByText(/sftp: dir\/object/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ثبت بررسی دستی' }));
    const button = screen.getByRole('button', { name: 'ثبت بررسی' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/رمز عبور حساب شما/), { target: { value: 'secret-password' } });
    fireEvent.click(button);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/system/backups/retention/incidents/obat-1/review', { confirmation: 'REVIEWED', password: 'secret-password' }));
    expect(api.delete).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/sftp: dir\/object/)).toBeNull());
    expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage)).not.toContain('secret-password');
  });
});
