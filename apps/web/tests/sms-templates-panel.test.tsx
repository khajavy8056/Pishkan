import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SmsTemplatesPanel } from '../src/pages/admin/SettingsCenter';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), put: vi.fn(), post: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('SMS event-specific templates', () => {
  it('shows provider error codes and messages returned by a template test send', async () => {
    vi.mocked(api.get).mockResolvedValue({data:[
      {eventCode:'request_created',title:'ثبت درخواست جدید',recipientType:'customer',description:'کد پیگیری و خدمت',groupCode:'request_created',groupTitle:'ثبت درخواست جدید',groupDescription:'الگوی اختصاصی',groupSlotCount:2,parameters:['tracking_code','service_title'],groupSuggestedPattern:'درخواست {2} با کد {1} ثبت شد.',bodyId:'requestCreated',patternText:'درخواست {2} با کد {1} ثبت شد.',enabled:true,validationStatus:'configured'},
    ]} as never);
    vi.mocked(api.post).mockResolvedValue({data:{
      ok:false,total:1,sent:0,failed:1,provider:'payam_resan',checkedAt:'2026-12-19T00:00:00.000Z',
      items:[{eventCode:'request_created',title:'ثبت درخواست جدید',recipientType:'customer',ok:false,error:'الگو در پنل ارائه‌دهنده تأییدشده نیست.',errorCode:'-4'}],
    }} as never);

    render(<SmsTemplatesPanel provider="payam_resan" notify={vi.fn()} />);
    const mobile = await screen.findByLabelText('شمارهٔ مقصد تست');
    fireEvent.change(mobile, {target:{value:'09121234567'}});
    fireEvent.click(screen.getByRole('button', {name:/ارسال همهٔ الگوهای فعال/}));

    expect(await screen.findByText('جزئیات خطاهای ارائه‌دهنده:')).toBeTruthy();
    expect(screen.getByText('-4')).toBeTruthy();
    expect(screen.getByText(/الگو در پنل ارائه‌دهنده تأییدشده نیست/)).toBeTruthy();
    expect(api.post).toHaveBeenCalledWith('/api/settings/sms/templates/test-send', {mobile:'09121234567'});
  });

  it('saves a dedicated pattern for one event and toggles that event independently', async () => {
    const rows = [
      {eventCode:'request_created',title:'ثبت درخواست جدید',recipientType:'customer',description:'کد پیگیری و خدمت',groupCode:'request_created',groupTitle:'ثبت درخواست جدید',groupDescription:'الگوی اختصاصی',groupSlotCount:2,parameters:['tracking_code','service_title'],groupSuggestedPattern:'درخواست {2} با کد {1} ثبت شد.',bodyId:'',patternText:'',enabled:false,validationStatus:'incomplete'},
      {eventCode:'document_status',title:'نتیجه بررسی مدرک',recipientType:'customer',description:'کد پرونده و نتیجه',groupCode:'document_status',groupTitle:'نتیجه بررسی مدرک',groupDescription:'الگوی اختصاصی',groupSlotCount:2,parameters:['tracking_code','document_status'],groupSuggestedPattern:'مدرک {1}: {2}.',bodyId:'',patternText:'',enabled:false,validationStatus:'incomplete'},
    ];
    vi.mocked(api.get).mockResolvedValue({data:rows} as never);
    vi.mocked(api.put).mockImplementation(async (url: string, payload: any) => {
      if (url.includes('/template-groups/')) {
        const eventCode = url.split('/').at(-1);
        const row = rows.find((item) => item.eventCode === eventCode)!;
        return {data:[{...row,bodyId:payload.bodyId,patternText:payload.patternText,validationStatus:'configured'}]} as never;
      }
      const eventCode = url.split('/').at(-2);
      return {data:{...rows.find((row) => row.eventCode === eventCode),enabled:payload.enabled,bodyId:'12345',validationStatus:'configured'}} as never;
    });

    render(<SmsTemplatesPanel provider="payam_resan" notify={vi.fn()} />);
    const heading = await screen.findByRole('heading', {name:'ثبت درخواست جدید', level:3});
    expect(api.get).toHaveBeenCalledWith('/api/settings/sms/templates', {provider:'payam_resan'});
    const event = heading.closest('section') as HTMLElement;
    fireEvent.change(within(event).getByPlaceholderText('کلید قالب'), {target:{value:'requestCreated'}});
    fireEvent.change(within(event).getByPlaceholderText('{1} {2}'), {target:{value:'درخواست {2} با کد {1} ثبت شد.'}});
    fireEvent.click(within(event).getByRole('button',{name:'ذخیره الگوی رویداد'}));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/settings/sms/template-groups/request_created', expect.objectContaining({provider:'payam_resan',bodyId:'requestCreated',patternText:'درخواست {2} با کد {1} ثبت شد.'})));

    fireEvent.click(within(event).getByRole('checkbox'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/settings/sms/templates/request_created/enabled', {provider:'payam_resan',enabled:true}));
    fireEvent.change(screen.getByLabelText('گیرنده رویداد پیامکی'), {target:{value:'staff'}});
    expect(screen.queryByText('ثبت درخواست جدید')).toBeNull();
  });
});
