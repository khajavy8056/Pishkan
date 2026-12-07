import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, ApiFailure } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button, Input } from './ui';

/** Server also restricts the session; this component is not the security gate. */
export function MfaEnrollment() {
  const { user, refresh, logout } = useAuth();
  const [password, setPassword] = useState('');
  const [method, setMethod] = useState<'totp' | 'sms'>('totp');
  const [smsAvailable, setSmsAvailable] = useState(false);
  const [smsTicket, setSmsTicket] = useState('');
  const [debugCode, setDebugCode] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qr, setQr] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remaining = user?.mfaDeferralsRemaining ?? 0;
  useEffect(() => { void api.get<{data:{smsAvailable:boolean}}>('/api/auth/mfa/status').then((r) => setSmsAvailable(r.data.smsAvailable)).catch(() => setSmsAvailable(false)); }, []);
  useEffect(() => { let active = true; setQr(''); if (setup) void QRCode.toDataURL(setup.otpauthUrl, { width: 220, margin: 1 }).then((value) => { if (active) setQr(value); }); return () => { active = false; }; }, [setup]);
  async function action(fn: () => Promise<void>) {
    setError(''); setBusy(true);
    try { await fn(); } catch (e) { setError(e instanceof ApiFailure ? e.message : 'درخواست انجام نشد.'); } finally { setBusy(false); }
  }
  return <main dir="rtl" className="mx-auto flex min-h-dvh max-w-xl items-center p-4"><section className="w-full space-y-4 rounded-2xl border bg-surface p-6 shadow-soft">
    <h1 className="text-xl font-bold">راه‌اندازی ورود دومرحله‌ای</h1>
    <p className="text-sm leading-7">مدیر سامانه ورود دومرحله‌ای را الزامی کرده است. {remaining ? `می‌توانید ${remaining} بار دیگر آن را رد کنید؛ پس از آن تنظیم الزامی است.` : 'فرصت رد تمام شده است؛ برای ادامه باید آن را فعال کنید.'}</p>
    <p className="text-sm text-amber-700">برای بازیابی کارکنان، رمز و شماره و ایمیل تأییدشده و تأیید مدیر کل لازم است. مدیر کل از کنسول سرور بازیابی می‌کند.</p>
    {smsAvailable && <label className="block text-sm">روش دوم <select value={method} onChange={(e) => { setMethod(e.target.value as 'totp' | 'sms'); setSetup(null); setSmsTicket(''); }} className="mr-2 rounded border p-2"><option value="totp">برنامه Authenticator</option><option value="sms">پیامک</option></select></label>}
    {method === 'totp' && <p className="text-sm"><a href="https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2" target="_blank" rel="noreferrer">Google Authenticator برای اندروید</a> · <a href="https://apps.apple.com/us/app/google-authenticator/id388497605" target="_blank" rel="noreferrer">iOS</a> · <a href="https://2fas.com/download/" target="_blank" rel="noreferrer">2FAS برای تلفن و افزونهٔ مرورگر</a> (افزونه به تلفن نیاز دارد).</p>}
    {method === 'sms' ? <div className="space-y-3">
      <p className="text-sm">این روش به موبایل تأییدشده و ورود با رمز عبور نیاز دارد.</p>
      {!smsTicket ? <><label className="block text-sm">رمز عبور فعلی<Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label><Button loading={busy} onClick={() => action(async () => { const r = await api.post<{data:{token:string;debugCode?:string}}>('/api/auth/mfa/sms/challenge', {password}); setSmsTicket(r.data.token); setDebugCode(r.data.debugCode ?? ''); setPassword(''); })}>ارسال کد پیامک</Button></> : <>{debugCode && <p dir="ltr">Development only: {debugCode}</p>}<label className="block text-sm">کد پیامک<Input dir="ltr" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></label><Button loading={busy} onClick={() => action(async () => { await api.post('/api/auth/mfa/sms/enable', {ticket:smsTicket, code}); setSmsTicket(''); await refresh(); })}>تأیید و فعال‌سازی</Button></>}
    </div> : !setup ? <div className="space-y-3"><label className="block text-sm">رمز عبور فعلی<Input aria-label="رمز عبور فعلی" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label><Button loading={busy} onClick={() => action(async () => { const result = await api.post<{ data: { secret: string; otpauthUrl: string } }>('/api/auth/mfa/setup', { password }); setPassword(''); setSetup(result.data); })}>شروع راه‌اندازی</Button></div> : <div className="space-y-3">
      <p className="text-sm">در برنامه افزودن حساب را انتخاب و QR را اسکن کنید یا کلید محرمانه را دستی وارد کنید. سپس کد شش‌رقمی را وارد کنید.</p>
      {qr && <img src={qr} width={220} height={220} alt="کد QR ورود دومرحله‌ای" />}
      <p className="break-all text-sm" dir="ltr">{setup.secret}</p>
      <label className="block text-sm">کد برنامه<Input aria-label="کد برنامه" dir="ltr" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></label>
      <Button loading={busy} onClick={() => action(async () => { await api.post('/api/auth/mfa/enable', { code }); setSetup(null); await refresh(); })}>تأیید و فعال‌سازی</Button>
    </div>}
    {remaining > 0 && <Button variant="ghost" loading={busy} onClick={() => action(async () => { await api.post('/api/auth/mfa/defer'); await refresh(); })}>این بار رد می‌کنم ({remaining} فرصت)</Button>}
    <Button variant="ghost" onClick={() => void logout()}>خروج از حساب</Button>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
  </section></main>;
}
