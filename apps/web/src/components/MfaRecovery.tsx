import { useState } from 'react';
import { api, ApiFailure } from '../lib/api';
import { Button, Field, Input } from './ui';

export function MfaRecovery({ onBack }: { onBack: () => void }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [done, setDone] = useState(false);
  const [debug, setDebug] = useState<{sms?: string; email?: string}>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(fn: () => Promise<void>) { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e instanceof ApiFailure ? e.message : 'خطای درخواست بازیابی'); } finally { setBusy(false); } }
  return <div className="space-y-4"><h2 className="font-bold">بازیابی ورود دومرحله‌ای کارکنان</h2>
    <p className="text-sm leading-7">رمز عبور، کد پیامک و کد ایمیل تأییدشده لازم‌اند؛ پس از آن مدیر کل باید درخواست را تأیید کند. مدیر کل از کنسول سرور اقدام کند.</p>
    {done ? <p className="text-sm text-accent">کدها تأیید شدند. تا پیش از پایان اعتبار درخواست، از مدیر کل بخواهید آن را تأیید کند؛ سپس دوباره وارد شوید.</p> : !token ? <>
      <Field label="نام کاربری یا ایمیل"><Input dir="ltr" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} /></Field>
      <Field label="رمز عبور"><Input dir="ltr" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <Button loading={busy} onClick={() => run(async () => { const res = await api.post<{data:{token:string;debugSmsCode?:string;debugEmailCode?:string}}>('/api/auth/mfa/recovery/request', {identifier, password}); setPassword(''); setToken(res.data.token); setDebug({sms:res.data.debugSmsCode, email:res.data.debugEmailCode}); })}>درخواست کدهای بازیابی</Button>
    </> : <>
      {(debug.sms || debug.email) && <p className="text-sm" dir="ltr">Development only — SMS: {debug.sms}, email: {debug.email}</p>}
      <p className="text-sm">کدها را از موبایل و ایمیل ثبت‌شده وارد کنید. پذیرش درخواست ارسال، تحویل پیام را تضمین نمی‌کند.</p>
      <Field label="کد پیامک"><Input inputMode="numeric" dir="ltr" maxLength={6} value={smsCode} onChange={(e) => setSmsCode(e.target.value)} /></Field>
      <Field label="کد ایمیل"><Input inputMode="numeric" dir="ltr" maxLength={6} value={emailCode} onChange={(e) => setEmailCode(e.target.value)} /></Field>
      <Button loading={busy} onClick={() => run(async () => { await api.post('/api/auth/mfa/recovery/prove', {token, smsCode, emailCode}); setDone(true); setSmsCode(''); setEmailCode(''); })}>تأیید هر دو کد</Button>
    </>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    <button className="block text-sm text-navy-600" onClick={onBack}>بازگشت به ورود</button>
  </div>;
}
