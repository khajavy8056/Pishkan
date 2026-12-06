import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SmsTemplatesPanel } from '../src/pages/admin/SettingsCenter';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { get: vi.fn(), put: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('SMS event templates', () => {
  it('filters events and keeps unsaved edits to other events when one is saved', async () => {
    const rows = [
      {eventCode:'first',title:'درخواست اول',recipientType:'customer',description:'تست',parameters:['notice'],suggestedPattern:'اول {1}',bodyId:'',patternText:'',enabled:false,validationStatus:'incomplete'},
      {eventCode:'second',title:'شیفت دوم',recipientType:'staff',description:'تست',parameters:['notice'],suggestedPattern:'دوم {1}',bodyId:'',patternText:'',enabled:false,validationStatus:'incomplete'},
    ];
    vi.mocked(api.get).mockResolvedValue({data:rows} as never);
    vi.mocked(api.put).mockImplementation(async (_url, payload: any) => ({data:{...rows[0],...payload,validationStatus:'configured'}}) as never);
    render(<SmsTemplatesPanel provider="payam_resan" notify={vi.fn()} />);
    await screen.findByText('درخواست اول');
    expect(api.get).toHaveBeenCalledWith('/api/settings/sms/templates', {provider:'payam_resan'});
    const first = screen.getByText('درخواست اول').closest('.rounded-xl') as HTMLElement;
    const second = screen.getByText('شیفت دوم').closest('.rounded-xl') as HTMLElement;
    fireEvent.change(within(second).getByPlaceholderText('کلید قالب'), {target:{value:'unsaved'}});
    fireEvent.change(within(first).getByPlaceholderText('کلید قالب'), {target:{value:'firstKey'}});
    fireEvent.click(within(first).getByRole('button',{name:'استفاده از متن پیشنهادی'}));
    fireEvent.click(within(first).getByRole('checkbox',{name:'ارسال پیامک این رویداد'}));
    fireEvent.click(within(first).getByRole('button',{name:'ذخیره الگو'}));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/settings/sms/templates/first', expect.objectContaining({provider:'payam_resan',bodyId:'firstKey',patternText:'اول {1}',enabled:true})));
    expect((within(second).getByPlaceholderText('کلید قالب') as HTMLInputElement).value).toBe('unsaved');
    fireEvent.change(screen.getByLabelText('گیرنده رویداد پیامکی'), {target:{value:'customer'}});
    expect(screen.queryByText('شیفت دوم')).toBeNull();
    expect(screen.getByText('درخواست اول')).toBeTruthy();
  });
});
