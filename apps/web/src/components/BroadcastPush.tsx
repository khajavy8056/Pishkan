import { useRef, useState } from 'react';
import { api, ApiFailure } from '../lib/api';
import { Button, Card, Field, Input, Textarea } from './ui';

type Result = { users: number; web: { selected: boolean; accepted: number }; app: { selected: boolean; accepted: number; failed: number; withoutDevice: number; skipped: string }; repeated: boolean };
function requestKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

export function BroadcastPush({ values, unsaved }: { values: Record<string, any>; unsaved: boolean }) {
  const [title, setTitle] = useState(''); const [body, setBody] = useState('');
  const [audience, setAudience] = useState<'customers'|'staff'|'all'>('customers');
  const [web, setWeb] = useState(false); const [app, setApp] = useState(false);
  const [webLink, setWebLink] = useState('/'); const [appLink, setAppLink] = useState('/app');
  const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); const [result, setResult] = useState<Result|null>(null);
  const key = useRef(requestKey());
  function change() { key.current = requestKey(); setResult(null); setError(''); }
  async function send() {
    if (!window.confirm('اعلان فقط به کانال‌های انتخاب‌شده فرستاده شود؟ پذیرش سرویس به معنی نمایش یا مشاهده نیست.')) return;
    setBusy(true); setError('');
    try {
      const response = await api.post<{data:Result}>('/api/settings/broadcasts/push', {
        requestKey:key.current, title, body, audience, web, app, webLink, appLink, password, confirm:true,
      });
      setResult(response.data); setPassword('');
    } catch (e) { setError(e instanceof ApiFailure ? e.message : 'نتیجهٔ درخواست نامشخص است. بدون تغییر فرم و شناسه، دوباره بررسی کنید؛ ممکن است بعضی دستگاه‌ها دریافت کرده باشند.'); }
    finally { setBusy(false); }
  }
  return <Card><h2 className="mb-2 font-bold">اعلان مستقل وب و اپ</h2>
    <p className="mb-3 text-sm leading-7">ارسال مستقیم فقط به دستگاه‌های ثبت‌شده انجام می‌شود و در صندوق اعلان‌ها ذخیره یا خودکار تکرار نمی‌شود. این نسخه حداکثر ۱۰۰ حساب فعال را می‌پذیرد؛ اپ فعلی مخصوص مشتریان است. پذیرش سرویس به معنی رسیدن یا مشاهده نیست.</p>
    <div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" onClick={() => { change(); setBody(String(values['site.support_notice'] ?? '')); setWebLink(String(values['broadcast.site_link'] || '/')); }}>استفاده از متن و مقصد نوار سایت</Button>
      <Button size="sm" variant="ghost" onClick={() => { change(); setBody(String(values['app.announcement'] ?? '')); setAppLink(String(values['broadcast.app_link'] || '/app')); }}>استفاده از متن و مقصد نوار اپ</Button></div>
    {unsaved && <p className="mt-2 text-xs text-amber-700">تنظیمات نوار تغییر ذخیره‌نشده دارد؛ ارسال اعلان، نوار را ذخیره نمی‌کند.</p>}
    <Field label="عنوان اعلان"><Input value={title} maxLength={100} onChange={(e) => { change(); setTitle(e.target.value); }} /></Field>
    <Field label="متن اعلان"><Textarea value={body} maxLength={500} rows={3} onChange={(e) => { change(); setBody(e.target.value); }} /></Field>
    <Field label="گیرندگان"><select className="w-full rounded-xl border border-line bg-surface px-3 py-2" value={audience} onChange={(e) => { change(); setAudience(e.target.value as typeof audience); }}><option value="customers">مشتریان فعال</option><option value="staff">کارکنان و مدیران فعال</option><option value="all">همهٔ حساب‌های فعال</option></select></Field>
    <div className="my-3 flex flex-wrap gap-5 text-sm"><label><input type="checkbox" checked={web} onChange={(e) => { change(); setWeb(e.target.checked); }} /> وب</label><label><input type="checkbox" checked={app} onChange={(e) => { change(); setApp(e.target.checked); }} /> اپ اندروید مشتری</label></div>
    {web && <Field label="مقصد وب (مسیر داخلی)"><Input value={webLink} maxLength={300} onChange={(e) => { change(); setWebLink(e.target.value); }} /></Field>}
    {app && <Field label="مقصد اپ"><select className="w-full rounded-xl border border-line bg-surface px-3 py-2" value={appLink} onChange={(e) => { change(); setAppLink(e.target.value); }}>{[['/app','خانه'],['/app/services','خدمات'],['/app/requests','درخواست‌ها'],['/app/documents','مدارک'],['/app/wallet','کیف پول'],['/app/payments','پرداخت‌ها'],['/app/support','پشتیبانی'],['/app/notifications','اعلان‌ها'],['/app/profile','پروفایل']].map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></Field>}
    <Field label="رمز مدیر کل"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
    <Button loading={busy} disabled={!title.trim() || !body.trim() || !password || (!web && !app)} onClick={() => void send()}>تأیید و ارسال</Button>
    {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    {result && <p role="status" className="mt-3 text-sm">حساب‌های بررسی‌شده: {result.users}. {result.web.selected && `پذیرش وب: ${result.web.accepted} دستگاه. `}{result.app.selected && `پذیرش اپ: ${result.app.accepted} دستگاه؛ ناموفق: ${result.app.failed}؛ بدون دستگاه: ${result.app.withoutDevice}. ${result.app.skipped}`}{result.repeated && ' این نتیجهٔ درخواست قبلی است و دوباره ارسال نشده.'}</p>}
  </Card>;
}
