import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { StaffAccount } from '../src/pages/staff/Account';
import { api } from '../src/lib/api';

const refresh = vi.fn(async () => {});
vi.mock('../src/lib/auth', () => ({useAuth: () => ({ user:{kind:'staff',roleCode:'service_expert',fullName:'کارمند',username:'staff',mobile:null,mobileVerified:false}, refresh, logout:vi.fn() })}));
vi.mock('../src/components/shell', () => ({AppShell:({children}:any) => <div>{children}</div>,PageHeader:({title}:any) => <h1>{title}</h1>}));
vi.mock('../src/components/email-card', () => ({EmailVerification:() => null,EmailAlarmPrefs:() => null}));
vi.mock('../src/lib/api', () => ({ api:{get:vi.fn(),put:vi.fn(),post:vi.fn(),delete:vi.fn(),upload:vi.fn()}, ApiFailure:class extends Error {} }));
vi.mock('../src/components/ui', async (original) => { const actual = await original<typeof import('../src/components/ui')>(); return {...actual, useToast: () => ({notify:vi.fn()})}; });
afterEach(() => {cleanup(); vi.resetAllMocks();});

describe('staff account', () => {
  it('saves an unverified mobile with the current password', async () => {
    vi.mocked(api.get).mockImplementation(async (url) => (url.endsWith('/sessions') ? {data:[]} : {data:{enabled:false,smsAvailable:false}}) as never);
    vi.mocked(api.put).mockResolvedValue({data:{}} as never);
    render(<MemoryRouter><StaffAccount /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText('09123456789'), {target:{value:'09121112233'}});
    const passwordFields = screen.getAllByLabelText('رمز عبور فعلی');
    // The mobile card owns the input immediately following its number field.
    const mobileCard = screen.getByText('تأیید شماره موبایل').parentElement!;
    const password = mobileCard.querySelector('input[type="password"]')!;
    expect(passwordFields.length).toBeGreaterThan(0);
    fireEvent.change(password,{target:{value:'current-password'}});
    fireEvent.click(screen.getByRole('button',{name:'ثبت شماره'}));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/auth/mobile',{mobile:'09121112233',password:'current-password'}));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
  it('lists active devices and can revoke another session', async () => {
    vi.mocked(api.get).mockImplementation(async (url) => (url.endsWith('/sessions') ? {data:[{id:'s1',isCurrent:true,userAgent:'Current browser',createdAt:'2026-01-01',expiresAt:'2027-01-01'}, {id:'s2',isCurrent:false,userAgent:'Other browser',createdAt:'2026-01-01',expiresAt:'2027-01-01'}]} : {data:{enabled:false,smsAvailable:false}}) as never);
    vi.mocked(api.delete).mockResolvedValue({} as never);
    vi.spyOn(window,'confirm').mockReturnValue(true);
    render(<MemoryRouter><StaffAccount /></MemoryRouter>);
    const other = await screen.findByText('Other browser');
    const item = other.closest('li')!;
    fireEvent.click(item.querySelector('button')!);
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/api/auth/sessions/s2'));
    vi.restoreAllMocks();
  });
  it('uploads a selected photo and assigns the returned file to the account', async () => {
    vi.mocked(api.get).mockImplementation(async (url) => (url.endsWith('/sessions') ? {data:[]} : {data:{enabled:false,smsAvailable:false}}) as never);
    vi.mocked(api.upload).mockResolvedValue({data:{id:'file-example'}} as never);
    vi.mocked(api.put).mockResolvedValue({data:{}} as never);
    render(<MemoryRouter><StaffAccount /></MemoryRouter>);
    const file = new File(['image'], 'portrait.png', {type:'image/png'});
    fireEvent.change(screen.getByLabelText('انتخاب تصویر'), {target:{files:[file]}});
    await waitFor(() => expect(api.upload).toHaveBeenCalledWith('/api/files/upload',file,{purpose:'avatar'}));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/auth/avatar/photo',{fileId:'file-example'}));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
