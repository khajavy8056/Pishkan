import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import { AppShell, PageHeader } from '../../components/shell';
import { Card, Button, Field, Input, useToast } from '../../components/ui';
import { EmailVerification, EmailAlarmPrefs } from '../../components/email-card';
import { useAuth } from '../../lib/auth';
import { api, ApiFailure } from '../../lib/api';

type MfaStatus = { enabled: boolean; policyRequired: boolean; method: 'totp' | 'sms'; smsAvailable: boolean };
type Setup = { secret: string; otpauthUrl: string };
type Recovery = { id: string; full_name: string; username: string; expires_at: string };

export function StaffAccount() {
  const { user, logout, refresh } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '' });
  const [profile, setProfile] = useState({ fullName: user?.fullName ?? '', email: user?.email ?? '', currentPassword: '' });
  const [mfa, setMfa] = useState<MfaStatus | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [qr, setQr] = useState('');
  const [mfaPassword, setMfaPassword] = useState('');
  const [method, setMethod] = useState<'totp' | 'sms'>('totp');
  const [smsTicket, setSmsTicket] = useState('');
  const [debugCode, setDebugCode] = useState('');
  const [mobileRequested, setMobileRequested] = useState(false);
  const [mobileCode, setMobileCode] = useState('');
  const [mobileDebugCode, setMobileDebugCode] = useState('');
  const [code, setCode] = useState('');
  const [authenticator, setAuthenticator] = useState('google');
  const [busy, setBusy] = useState(false);
  const [recoveries, setRecoveries] = useState<Recovery[]>([]);
  const error = (e: unknown) => notify(e instanceof ApiFailure ? e.message : 'خطا در انجام درخواست', 'error');
  const loadMfa = async () => { const res = await api.get<{data: MfaStatus}>('/api/auth/mfa/status'); setMfa(res.data); };
  useEffect(() => { void loadMfa().catch(error); }, []);
  useEffect(() => { if (user?.roleCode === 'super_admin' && mfa?.enabled) void api.get<{data: Recovery[]}>('/api/auth/mfa/recovery/pending').then((r) => setRecoveries(r.data)).catch(error); }, [user?.roleCode, mfa?.enabled]);
  useEffect(() => { let active = true; setQr(''); if (setup) void QRCode.toDataURL(setup.otpauthUrl, { width: 220, margin: 1 }).then((url) => { if (active) setQr(url); }).catch(() => undefined); return () => { active = false; }; }, [setup]);

  const changePassword = async () => {
    setBusy(true);
    try {
      await api.post('/api/auth/password/change', passwords);
      notify('رمز عبور تغییر کرد. دوباره وارد شوید.', 'success');
      await logout(); navigate('/login-admin');
    } catch (e) { error(e); } finally { setBusy(false); }
  };
  const uploadAvatar = async (file: File) => {
    setBusy(true);
    try { const result = await api.upload<{ data: { id: string } }>('/api/files/upload', file, { purpose: 'avatar' }); await api.put('/api/auth/avatar/photo', { fileId: result.data.id }); await refresh(); notify('تصویر حساب ذخیره شد.', 'success'); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  const chooseAvatar = async (preset: number) => {
    setBusy(true);
    try { await api.put('/api/auth/avatar/preset', { preset }); await refresh(); notify('تصویر حساب ذخیره شد.', 'success'); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  const saveProfile = async () => {
    setBusy(true);
    try {
      await api.patch('/api/auth/profile', profile);
      setProfile({ ...profile, currentPassword: '' }); await refresh();
      notify('اطلاعات ذخیره شد؛ ایمیل جدید نیاز به تأیید مجدد دارد.', 'success');
    } catch (e) { error(e); } finally { setBusy(false); }
  };
  const beginMfa = async () => {
    setBusy(true);
    try {
      const res = await api.post<{data: Setup}>('/api/auth/mfa/setup', { password: mfaPassword });
      setMfaPassword(''); setSetup(res.data); setCode('');
    } catch (e) { error(e); } finally { setBusy(false); }
  };
  const enableMfa = async () => {
    setBusy(true);
    try { await api.post('/api/auth/mfa/enable', { code }); setSetup(null); setCode(''); await loadMfa(); await refresh(); notify('ورود دومرحله‌ای فعال شد.', 'success'); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  const requestSms = async () => {
    setBusy(true);
    try { const res = await api.post<{data:{token:string;debugCode?:string}}>('/api/auth/mfa/sms/challenge', {password:mfaPassword}); setSmsTicket(res.data.token); setDebugCode(res.data.debugCode ?? ''); notify('درخواست ارسال کد پذیرفته شد.', 'success'); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  const enableSms = async () => {
    setBusy(true);
    try { await api.post('/api/auth/mfa/sms/enable', {ticket:smsTicket,code}); setSmsTicket(''); setMfaPassword(''); setCode(''); await loadMfa(); await refresh(); notify('ورود دومرحله‌ای پیامکی فعال شد.', 'success'); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  const disableMfa = async () => {
    setBusy(true);
    try { await api.post('/api/auth/mfa/disable', { password: mfaPassword, code, ...(smsTicket ? {ticket:smsTicket} : {}) }); setSmsTicket(''); setMfaPassword(''); setCode(''); await loadMfa(); await refresh(); notify('ورود دومرحله‌ای غیرفعال شد.', 'success'); }
    catch (e) { error(e); } finally { setBusy(false); }
  };

  return (
    <AppShell variant={user?.kind === 'admin' ? 'admin' : 'staff'}>
      <PageHeader title="حساب کاربری من" description="اطلاعات شخصی، ایمیل، رمز عبور و امنیت حساب خود را مدیریت کنید." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card><h2 className="mb-4 font-bold text-navy-900">اطلاعات شخصی</h2>
          <div className="space-y-4">
            <p className="text-xs text-navy-500">نام کاربری: <b dir="ltr">{user?.username ?? '-'}</b></p>
            <Field label="نام و نام خانوادگی"><Input value={profile.fullName} onChange={(e) => setProfile({ ...profile, fullName: e.target.value })} /></Field>
            <Field label="ایمیل"><Input type="email" dir="ltr" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} /></Field>
            <Field label="رمز عبور فعلی" hint="برای تغییر ایمیل الزامی است."><Input type="password" autoComplete="current-password" value={profile.currentPassword} onChange={(e) => setProfile({ ...profile, currentPassword: e.target.value })} /></Field>
            <Button loading={busy} onClick={saveProfile}>ذخیره اطلاعات</Button>
          </div>
        </Card>
        <Card><h2 className="mb-4 font-bold text-navy-900">تصویر حساب</h2>
          {(user?.avatar?.photoUrl || user?.avatar?.preset) ? <img className="mb-3 size-20 rounded-full object-cover" alt="تصویر حساب من" src={user.avatar.photoUrl || `/images/avatars/preset-${String(user.avatar.preset).padStart(2, '0')}.webp`} /> : null}
          <label className="block text-sm">انتخاب تصویر<input className="block w-full py-2" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; if (file) void uploadAvatar(file); e.target.value = ''; }} /></label>
          <p className="my-2 text-sm">یا یکی از تصویرهای آماده را انتخاب کنید:</p>
          <div className="grid grid-cols-6 gap-2">{Array.from({ length: 24 }, (_, i) => <button type="button" key={i} disabled={busy} aria-label={`انتخاب تصویر آماده ${i + 1}`} onClick={() => void chooseAvatar(i + 1)}><img src={`/images/avatars/preset-${String(i + 1).padStart(2, '0')}.webp`} className="size-12 rounded-full" alt="" /></button>)}</div>
        </Card>
        <Card><h2 className="mb-4 font-bold text-navy-900">تأیید شماره موبایل</h2>
          <p className="mb-3 text-sm">شماره: <b dir="ltr">{user?.mobile ?? 'ثبت نشده'}</b> — {user?.mobileVerified ? 'تأیید شده' : 'تأیید نشده'}</p>
          {!user?.mobile && <p className="text-sm">برای ثبت شماره با مدیر کل تماس بگیرید.</p>}
          {user?.mobile && !user.mobileVerified && (!mobileRequested ? <Button loading={busy} onClick={async () => { setBusy(true); try { const r = await api.post<{data:{sent:boolean;error?:string;debugCode?:string}}>('/api/auth/mobile/verify/request', {confirm:true}); if (!r.data.sent) throw new Error(r.data.error ?? 'ارسال کد ناموفق بود'); setMobileRequested(true); setMobileDebugCode(r.data.debugCode ?? ''); notify('درخواست ارسال کد پذیرفته شد.', 'success'); } catch (e) { notify(e instanceof Error ? e.message : 'خطا', 'error'); } finally { setBusy(false); } }}>ارسال کد تأیید</Button> : <div className="space-y-3">{mobileDebugCode && <p dir="ltr">Development only: {mobileDebugCode}</p>}<Field label="کد پیامک"><Input inputMode="numeric" dir="ltr" maxLength={8} value={mobileCode} onChange={(e) => setMobileCode(e.target.value)} /></Field><Button loading={busy} onClick={async () => { setBusy(true); try { await api.post('/api/auth/mobile/verify/confirm', {code:mobileCode}); await refresh(); setMobileCode(''); notify('شماره تأیید شد.', 'success'); } catch (e) { error(e); } finally { setBusy(false); } }}>تأیید شماره</Button></div>)}
        </Card>
        <Card><h2 className="mb-4 font-bold text-navy-900">ایمیل و تأیید مالکیت</h2><EmailVerification /></Card>
        <Card><h2 className="mb-2 font-bold text-navy-900">اعلان‌های ایمیلی من</h2><EmailAlarmPrefs /></Card>
        <Card><h2 className="mb-4 font-bold text-navy-900">تغییر رمز عبور</h2>
          <div className="space-y-4">
            <Field label="رمز عبور فعلی" required><Input type="password" value={passwords.currentPassword} onChange={(e) => setPasswords({ ...passwords, currentPassword: e.target.value })} dir="ltr" autoComplete="current-password" /></Field>
            <Field label="رمز عبور جدید" required><Input type="password" value={passwords.newPassword} onChange={(e) => setPasswords({ ...passwords, newPassword: e.target.value })} dir="ltr" autoComplete="new-password" /></Field>
            <Button loading={busy} onClick={changePassword}>تغییر رمز عبور</Button>
          </div>
        </Card>
        {user?.roleCode === 'super_admin' && mfa?.enabled && <Card><h2 className="mb-4 font-bold text-navy-900">درخواست‌های بازیابی دومرحله‌ای</h2>
          <p className="mb-3 text-sm">فقط درخواست‌هایی که رمز، پیامک و ایمیل آنها تأیید شده نمایش داده می‌شوند. تأیید شما عامل دوم را بازنشانی و نشست‌های کارمند را می‌بندد.</p>
          {recoveries.length === 0 ? <p className="text-sm">درخواست معتبری در انتظار نیست.</p> : <ul className="space-y-2">{recoveries.map((item) => <li key={item.id} className="rounded border p-3 text-sm"><p>{item.full_name} — <span dir="ltr">{item.username}</span></p><Button loading={busy} onClick={async () => { if (!window.confirm(`بازنشانی ورود دومرحله‌ای ${item.full_name} تأیید شود؟`)) return; setBusy(true); try { await api.post(`/api/auth/mfa/recovery/${item.id}/approve`, {confirm:true}); setRecoveries((all) => all.filter((r) => r.id !== item.id)); notify('بازیابی تأیید و نشست‌ها بسته شد.', 'success'); } catch (e) { error(e); } finally { setBusy(false); } }}>تأیید بازیابی</Button></li>)}</ul>}
        </Card>}
        <Card><h2 className="mb-4 font-bold text-navy-900">ورود دومرحله‌ای</h2>
          {smsTicket && debugCode && <p dir="ltr">Development only: {debugCode}</p>}
          {!mfa ? <p>در حال دریافت وضعیت امنیتی…</p> : mfa.enabled ? <div className="space-y-4">
            <p>{mfa.method === 'sms' ? 'ورود دومرحله‌ای پیامکی فعال است.' : 'برنامهٔ Authenticator فعال است.'} {mfa.policyRequired && 'سیاست سامانه غیرفعال‌سازی را مجاز نمی‌داند.'}</p>
            {!mfa.policyRequired && <><Field label="رمز عبور فعلی"><Input type="password" autoComplete="current-password" value={mfaPassword} onChange={(e) => setMfaPassword(e.target.value)} /></Field>{mfa.method === 'sms' && !smsTicket ? <Button loading={busy} onClick={requestSms}>ارسال کد پیامک</Button> : <><Field label={mfa.method === 'sms' ? 'کد پیامک' : 'کد برنامه'}><Input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></Field><Button loading={busy} onClick={disableMfa}>غیرفعال‌سازی</Button></>}</>}
          </div> : <div className="space-y-4">
            <p className="text-sm">برای ورود امن‌تر از یک برنامهٔ سازگار با کد زمان‌دار استفاده کنید.</p>
            <p className="text-sm text-amber-700">بازیابی کارکنان به رمز، موبایل و ایمیل تأییدشده و تأیید مدیر کل نیاز دارد. مدیر کل از کنسول سرور بازیابی می‌کند.</p>
            {mfa.smsAvailable && <label className="block text-sm">روش دوم <select value={method} onChange={(e) => { setMethod(e.target.value as 'totp' | 'sms'); setSmsTicket(''); setSetup(null); }} className="mr-2 rounded border p-2"><option value="totp">برنامه Authenticator</option><option value="sms">پیامک</option></select></label>}
            {method === 'sms' ? <><p className="text-sm">شماره موبایل باید تأیید شده باشد؛ برای ورود از رمز عبور استفاده کنید.</p><Field label="رمز عبور فعلی"><Input type="password" value={mfaPassword} onChange={(e) => setMfaPassword(e.target.value)} /></Field>{!smsTicket ? <Button loading={busy} onClick={requestSms}>ارسال کد پیامک</Button> : <><Field label="کد پیامک"><Input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></Field><Button loading={busy} onClick={enableSms}>تأیید و فعال‌سازی</Button></>}</> : <>
            <label className="block text-sm">انتخاب برنامه <select value={authenticator} onChange={(e) => setAuthenticator(e.target.value)} className="mr-2 rounded border p-2"><option value="google">Google Authenticator</option><option value="2fas">2FAS Auth</option></select></label>
            {authenticator === 'google' ? <p className="flex gap-4 text-sm"><a href="https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2" target="_blank" rel="noreferrer">دانلود اندروید</a><a href="https://apps.apple.com/us/app/google-authenticator/id388497605" target="_blank" rel="noreferrer">دانلود iOS</a></p> : <p className="text-sm"><a href="https://2fas.com/download/" target="_blank" rel="noreferrer">دانلود اندروید، iOS و افزونهٔ مرورگر 2FAS</a> (افزونه به برنامهٔ تلفن نیاز دارد.)</p>}
            {!setup ? <><Field label="رمز عبور فعلی"><Input type="password" autoComplete="current-password" value={mfaPassword} onChange={(e) => setMfaPassword(e.target.value)} /></Field><Button loading={busy} onClick={beginMfa}>شروع راه‌اندازی</Button></> : <>
              <p className="text-sm">در برنامه گزینه افزودن حساب را بزنید، کد QR را اسکن کنید یا کلید را دستی وارد کنید. سپس کد شش‌رقمی برنامه را وارد کنید. کلید را محرمانه نگه دارید.</p>
              {qr && <img src={qr} width={220} height={220} alt="کد QR راه‌اندازی ورود دومرحله‌ای" />}
              <p dir="ltr" className="break-all text-sm">{setup.secret}</p>
              <Field label="کد برنامه"><Input dir="ltr" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></Field>
              <Button loading={busy} onClick={enableMfa}>تأیید و فعال‌سازی</Button>
            </>}
            </>}
          </div>}
        </Card>
      </div>
    </AppShell>
  );
}
