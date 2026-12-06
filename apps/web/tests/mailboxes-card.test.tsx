import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MailboxesCard } from '../src/components/MailboxesCard';
import { ToastProvider } from '../src/components/ui';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({api:{get:vi.fn(),post:vi.fn(),put:vi.fn(),delete:vi.fn()},ApiFailure:class extends Error {}}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('organizational mailbox status', () => {
  it('shows unavailable status as unknown instead of falsely reporting an uninstalled server', async () => {
    vi.mocked(api.get).mockImplementation(async (url) => {
      if (url.endsWith('/status')) return {data:{status:{installed:null,running:null,domain:'office.ir',hostname:'mail',detail:'اتصال ناموفق'},gmail:null}} as never;
      throw new Error('helper unavailable');
    });
    render(<ToastProvider><MailboxesCard /></ToastProvider>);
    expect(await screen.findByText(/وضعیت سرور ایمیل مشخص نیست/)).toBeTruthy();
    expect(screen.queryByText(/صندوقی ساخته نشده/)).toBeNull();
    expect(screen.queryByText(/سرور ایمیل سازمانی نصب نشده است/)).toBeNull();
    expect(screen.getByText(/فهرست صندوق‌ها در حال حاضر در دسترس نیست/)).toBeTruthy();
  });
  it('shows server-created accounts when the helper reports them', async () => {
    vi.mocked(api.get).mockImplementation(async (url) => url.endsWith('/status')
      ? {data:{status:{installed:true,running:true,domain:'office.ir',hostname:'mail'},gmail:null}} as never
      : {data:[{id:'external:info@office.ir',address:'info@office.ir',local_part:'info',domain:'office.ir',display_name:null,active:1,created_at:''}]} as never);
    render(<ToastProvider><MailboxesCard /></ToastProvider>);
    expect(await screen.findByText('info@office.ir')).toBeTruthy();
    expect(screen.getByTitle('تعلیق')).toBeTruthy();
  });
});
