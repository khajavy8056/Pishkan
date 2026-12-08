import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BroadcastPush } from '../src/components/BroadcastPush';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { post: vi.fn(), get: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); vi.resetAllMocks(); });

describe('broadcast push form', () => {
  it('starts with both channels off, can copy banner text and exposes unsaved settings', () => {
    render(<BroadcastPush unsaved values={{ 'site.support_notice': 'متن نوار سایت', 'broadcast.site_link': '/services' }} />);
    expect((screen.getByLabelText('وب') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('اپ اندروید مشتری') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/تغییر ذخیره‌نشده/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /استفاده از متن و مقصد نوار سایت/ }));
    expect((screen.getByLabelText('متن اعلان') as HTMLTextAreaElement).value).toBe('متن نوار سایت');
    fireEvent.click(screen.getByLabelText('وب'));
    expect((screen.getByLabelText('مقصد وب (مسیر داخلی)') as HTMLInputElement).value).toBe('/services');
  });

  it('sends only selected channels and reports acceptance without claiming delivery', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { users: 1, web: { selected: true, accepted: 1 }, app: { selected: false, accepted: 0, failed: 0, withoutDevice: 0, skipped: '' }, repeated: false } } as never);
    render(<BroadcastPush unsaved={false} values={{}} />);
    fireEvent.change(screen.getByLabelText('عنوان اعلان'), { target: { value: 'عنوان' } });
    fireEvent.change(screen.getByLabelText('متن اعلان'), { target: { value: 'متن' } });
    fireEvent.change(screen.getByLabelText('رمز مدیر کل'), { target: { value: 'password' } });
    fireEvent.click(screen.getByLabelText('وب'));
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ارسال' }));
    expect((await screen.findByRole('status')).textContent).toContain('پذیرش وب: 1');
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({ title: 'عنوان', body: 'متن', web: true, app: false, confirm: true });
    expect(screen.getByText(/به معنی رسیدن یا مشاهده نیست/)).toBeTruthy();
    expect(sessionStorage.getItem('pishkan.broadcast.pending-request')).toBeNull();
  });

  it('keeps only the request key after an uncertain response and recovers status after reload without resending', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.post).mockRejectedValueOnce(new Error('connection dropped'));
    const view = render(<BroadcastPush unsaved={false} values={{}} />);
    fireEvent.change(screen.getByLabelText('عنوان اعلان'), { target: { value: 'عنوان خصوصی' } });
    fireEvent.change(screen.getByLabelText('متن اعلان'), { target: { value: 'متن خصوصی' } });
    fireEvent.change(screen.getByLabelText('رمز مدیر کل'), { target: { value: 'password' } });
    fireEvent.click(screen.getByLabelText('وب'));
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ارسال' }));
    expect((await screen.findByRole('alert')).textContent).toContain('نامشخص');
    const key = sessionStorage.getItem('pishkan.broadcast.pending-request');
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(sessionStorage)).not.toContain('متن خصوصی');
    expect(JSON.stringify(sessionStorage)).not.toContain('password');
    view.unmount();
    render(<BroadcastPush unsaved={false} values={{}} />);
    expect(screen.getByText(key!)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'تأیید و ارسال' }).hasAttribute('disabled')).toBe(true);
    vi.mocked(api.get).mockResolvedValueOnce({ data: { status: 'unknown', result: null } } as never);
    fireEvent.click(screen.getByRole('button', { name: 'بررسی وضعیت بدون ارسال مجدد' }));
    expect((await screen.findByRole('alert')).textContent).toContain('نامشخص');
    expect(sessionStorage.getItem('pishkan.broadcast.pending-request')).toBe(key);
    vi.mocked(api.get).mockResolvedValueOnce({ data: { status: 'completed', result: { users: 1, web: { selected: true, accepted: 0, unknown: true }, app: { selected: false } } } } as never);
    fireEvent.click(screen.getByRole('button', { name: 'بررسی وضعیت بدون ارسال مجدد' }));
    expect((await screen.findByRole('status')).textContent).toContain('نتیجهٔ وب نامشخص');
    expect(sessionStorage.getItem('pishkan.broadcast.pending-request')).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith(`/api/settings/broadcasts/push/${key}`);
  });
});
