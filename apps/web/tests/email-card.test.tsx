import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EmailAlarmPrefs, EmailVerification } from '../src/components/email-card';
import { api } from '../src/lib/api';

vi.mock('../src/lib/auth', () => ({ useAuth: () => ({user:{email:null},refresh:vi.fn()}) }));
vi.mock('../src/lib/api', () => ({api:{get:vi.fn(),put:vi.fn()}, ApiFailure:class extends Error {}}));
vi.mock('../src/components/ui', async (original) => { const actual = await original<typeof import('../src/components/ui')>(); return {...actual,useToast: () => ({notify:vi.fn()})}; });
afterEach(() => {cleanup(); vi.resetAllMocks();});

describe('email account cards', () => {
  it('directs a user with no address to the personal information form', () => {
    render(<EmailVerification />);
    expect(screen.getByText(/بخش اطلاعات شخصی/)).toBeTruthy();
  });
  it('shows a retry instead of an empty card after a fetch failure', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({data:{emailEnabled:true,tickets:true,cases:true,payments:true,security:true,announcements:true}} as never);
    render(<EmailAlarmPrefs />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'تلاش دوباره'}));
    expect(await screen.findByText('دریافت ایمیل‌های سامانه')).toBeTruthy();
  });
});
