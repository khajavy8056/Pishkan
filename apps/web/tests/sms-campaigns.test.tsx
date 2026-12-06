import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SmsCampaigns } from '../src/components/SmsCampaigns';
import { ToastProvider } from '../src/components/ui';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({api:{get:vi.fn(),post:vi.fn()},ApiFailure:class extends Error {}}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

describe('SMS campaign controls', () => {
  it('creates only a draft and requires confirmation, responsibility and password before starting', async () => {
    let campaign:any = null;
    vi.mocked(api.get).mockImplementation(async (url) => url.endsWith('/preview') ? {data:{count:3}} as never : {data:campaign ? [campaign] : []} as never);
    vi.mocked(api.post).mockImplementation(async (url, body:any) => {
      if (url.endsWith('/campaigns')) { expect(body.requestKey).toMatch(/^[a-f0-9-]{36}$/); campaign={id:'camp1',message:body.message,total:3,status:'draft',counts:{pending:3}}; }
      else if (url.endsWith('/start')) { expect(body).toEqual({confirm:true,count:3,password:'secret',consent:true}); campaign={...campaign,status:'running'}; }
      return {data:campaign} as never;
    });
    vi.spyOn(window,'confirm').mockReturnValue(true);
    render(<ToastProvider><SmsCampaigns /></ToastProvider>);
    await screen.findByText(/تعداد فعلی شماره‌های واجد شرایط/);
    fireEvent.change(screen.getByLabelText('متن اطلاعیه'),{target:{value:'خدمت تازه'}});
    fireEvent.click(screen.getByRole('button',{name:'ساخت پیش‌نویس و بررسی تعداد'}));
    const start = await screen.findByRole('button',{name:'تأیید و آغاز ارسال'});
    fireEvent.click(start);
    expect((await screen.findByRole('alert')).textContent).toContain('رمز مدیر کل لازم است');
    expect(vi.mocked(api.post).mock.calls).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('رمز عبور مدیر کل برای آغاز یا ادامه'),{target:{value:'secret'}});
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(start);
    await waitFor(()=>expect(api.post).toHaveBeenCalledWith('/api/settings/sms/campaigns/camp1/start',{confirm:true,count:3,password:'secret',consent:true}));
    expect(await screen.findByText(/وضعیت: در حال ارسال/)).toBeTruthy();
  });
});
