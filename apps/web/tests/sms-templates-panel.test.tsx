import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SmsTemplatesPanel } from '../src/pages/admin/SettingsCenter';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), put: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('SMS grouped templates', () => {
  it('saves one shared pattern for a group while each event can be toggled independently', async () => {
    const rows = [
      {eventCode:'first',title:'درخواست اول',recipientType:'customer',description:'کد خدمت',groupCode:'customer_single',groupTitle:'پیام‌های مشتری',groupDescription:'یک جایگاه',groupSlotCount:1,parameters:['tracking_code'],groupSuggestedPattern:'اعلان {1}',bodyId:'',patternText:'',enabled:false,validationStatus:'incomplete'},
      {eventCode:'second',title:'اطلاعیه دوم',recipientType:'customer',description:'اعلان',groupCode:'customer_single',groupTitle:'پیام‌های مشتری',groupDescription:'یک جایگاه',groupSlotCount:1,parameters:['notice'],groupSuggestedPattern:'اعلان {1}',bodyId:'',patternText:'',enabled:false,validationStatus:'incomplete'},
    ];
    vi.mocked(api.get).mockResolvedValue({data:rows} as never);
    vi.mocked(api.put).mockImplementation(async (url: string, payload: any) => {
      if (url.includes('/template-groups/')) {
        return {data:rows.map((row) => ({...row,bodyId:payload.bodyId,patternText:payload.patternText,validationStatus:'configured'}))} as never;
      }
      const eventCode = url.split('/').at(-2);
      return {data:{...rows.find((row) => row.eventCode === eventCode),enabled:payload.enabled,bodyId:'shared',validationStatus:'configured'}} as never;
    });

    render(<SmsTemplatesPanel provider="payam_resan" notify={vi.fn()} />);
    await screen.findByText('پیام‌های مشتری');
    expect(api.get).toHaveBeenCalledWith('/api/settings/sms/templates', {provider:'payam_resan'});
    const group = screen.getByText('پیام‌های مشتری').closest('section') as HTMLElement;
    fireEvent.change(within(group).getByPlaceholderText('کلید قالب'), {target:{value:'sharedKey'}});
    fireEvent.change(within(group).getByPlaceholderText('{1}'), {target:{value:'اطلاع‌رسانی: {1}'}});
    fireEvent.click(within(group).getByRole('button',{name:'ذخیره الگوی گروه'}));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/settings/sms/template-groups/customer_single', expect.objectContaining({provider:'payam_resan',bodyId:'sharedKey',patternText:'اطلاع‌رسانی: {1}'})));

    fireEvent.click(within(group).getAllByRole('checkbox')[0]);
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/settings/sms/templates/first/enabled', {provider:'payam_resan',enabled:true}));
    fireEvent.change(screen.getByLabelText('گیرنده رویداد پیامکی'), {target:{value:'staff'}});
    expect(screen.queryByText('درخواست اول')).toBeNull();
  });
});
