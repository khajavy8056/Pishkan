import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MfaEnrollment } from '../src/components/MfaEnrollment';
import { MfaRecovery } from '../src/components/MfaRecovery';
import { api } from '../src/lib/api';

const refresh = vi.fn(async () => {});
vi.mock('../src/lib/auth', () => ({useAuth: () => ({user:{mfaDeferralsRemaining:0}, refresh, logout:vi.fn()})}));
vi.mock('../src/lib/api', () => ({api:{get:vi.fn(),post:vi.fn()}, ApiFailure: class extends Error {}}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('MFA screens', () => {
  it('offers SMS only when allowed and enrolls with a password and code', async () => {
    vi.mocked(api.get).mockResolvedValue({data:{smsAvailable:true}} as never);
    vi.mocked(api.post).mockResolvedValueOnce({data:{token:'ticket',debugCode:'123456'}} as never).mockResolvedValueOnce({data:{}} as never);
    render(<MfaEnrollment />);
    const select = await screen.findByRole('combobox');
    expect(screen.queryByRole('button',{name:/این بار رد/})).toBeNull();
    fireEvent.change(select,{target:{value:'sms'}});
    fireEvent.change(screen.getByLabelText('رمز عبور فعلی'),{target:{value:'password'}});
    fireEvent.click(screen.getByRole('button',{name:'ارسال کد پیامک'}));
    await screen.findByText('Development only: 123456');
    fireEvent.change(screen.getByLabelText('کد پیامک'),{target:{value:'123456'}});
    fireEvent.click(screen.getByRole('button',{name:'تأیید و فعال‌سازی'}));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/auth/mfa/sms/enable',{ticket:'ticket',code:'123456'}));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
  it('asks for both recovery codes and informs the user approval is pending', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({data:{token:'ticket',debugSmsCode:'123456',debugEmailCode:'654321'}} as never).mockResolvedValueOnce({data:{pendingApproval:true}} as never);
    render(<MfaRecovery onBack={() => {}} />);
    fireEvent.change(screen.getByLabelText('نام کاربری یا ایمیل'),{target:{value:'staff'}});
    fireEvent.change(screen.getByLabelText('رمز عبور'),{target:{value:'password'}});
    fireEvent.click(screen.getByRole('button',{name:'درخواست کدهای بازیابی'}));
    const sms = await screen.findByLabelText('کد پیامک');
    fireEvent.change(sms,{target:{value:'123456'}});
    fireEvent.change(screen.getByLabelText('کد ایمیل'),{target:{value:'654321'}});
    fireEvent.click(screen.getByRole('button',{name:'تأیید هر دو کد'}));
    await screen.findByText(/کدها تأیید شدند/);
    expect(api.post).toHaveBeenCalledWith('/api/auth/mfa/recovery/prove',{token:'ticket',smsCode:'123456',emailCode:'654321'});
  });
});
