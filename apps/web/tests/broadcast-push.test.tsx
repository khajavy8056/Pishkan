import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BroadcastPush } from '../src/components/BroadcastPush';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { post: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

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
  });
});
