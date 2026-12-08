import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BroadcastQueue } from '../src/components/BroadcastQueue';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { post: vi.fn(), get: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); vi.resetAllMocks(); });

describe('broadcast queue form', () => {
  it('requires an explicit preview, password and confirmation for a large push queue', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.get).mockResolvedValue({ data: [] } as never);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { web: 125, app: 125, total: 250, maxTasks: 20_000 } } as never)
      .mockResolvedValueOnce({ data: { total: 250, status: 'running' } } as never);
    render(<BroadcastQueue />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText('وب صف') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('اپ صف') as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByLabelText('عنوان اعلان صف'), { target: { value: 'عنوان' } });
    fireEvent.change(screen.getByLabelText('متن اعلان صف'), { target: { value: 'متن' } });
    fireEvent.click(screen.getByLabelText('وب صف')); fireEvent.click(screen.getByLabelText('اپ صف'));
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش تعداد صف' }));
    expect((await screen.findByText(/مجموع حساب-کانال: 250/))).toBeTruthy();
    fireEvent.change(screen.getByLabelText('رمز مدیر کل برای صف'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ایجاد صف' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.post).mock.calls[1][1]).toMatchObject({ title: 'عنوان', body: 'متن', web: true, app: true, confirmedTasks: 250, confirm: true });
    await waitFor(() => expect((screen.getByLabelText('رمز مدیر کل برای صف') as HTMLInputElement).value).toBe(''));
    await waitFor(() => expect(sessionStorage.getItem('pishkan.broadcast.queue.pending-request')).toBeNull());
    expect(screen.getByText(/صف بازیابی‌شده از بکاپ/)).toBeTruthy();
  });

  it('preserves only the pending identifier after a lost response and queries without creating again', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.get).mockResolvedValue({ data: [] } as never);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { web: 1, app: 0, total: 1, maxTasks: 20_000 } } as never)
      .mockRejectedValueOnce(new Error('lost response'));
    const view = render(<BroadcastQueue />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('عنوان اعلان صف'), { target: { value: 'خصوصی' } });
    fireEvent.change(screen.getByLabelText('متن اعلان صف'), { target: { value: 'متن خصوصی' } });
    fireEvent.click(screen.getByLabelText('وب صف'));
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش تعداد صف' }));
    await screen.findByText(/مجموع حساب-کانال: 1/);
    fireEvent.change(screen.getByLabelText('رمز مدیر کل برای صف'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ایجاد صف' }));
    await screen.findByRole('alert');
    const key = sessionStorage.getItem('pishkan.broadcast.queue.pending-request');
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(sessionStorage)).not.toContain('متن خصوصی');
    expect(JSON.stringify(sessionStorage)).not.toContain('secret');
    view.unmount();
    render(<BroadcastQueue />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(screen.getByText(key!)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'بررسی صف بدون ایجاد مجدد' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(`/api/settings/broadcasts/queue/${key}`));
    await waitFor(() => expect(sessionStorage.getItem('pishkan.broadcast.queue.pending-request')).toBeNull());
    expect(api.post).toHaveBeenCalledTimes(2);
  });
});
