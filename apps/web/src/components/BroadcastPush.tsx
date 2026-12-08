import { useRef, useState } from 'react';
import { api, ApiFailure } from '../lib/api';
import { Button, Card, Field, Input, Textarea } from './ui';

type Result = { users: number; web: { selected: boolean; accepted: number; unconfirmed?: number; skipped?: string; unknown?: boolean }; app: { selected: boolean; accepted: number; failed: number; withoutDevice: number; skipped: string; unknown?: boolean }; repeated: boolean };
const PENDING_KEY = 'pishkan.broadcast.pending-request';
function savedRequestKey(): string | null {
  try {
    const key = sessionStorage.getItem(PENDING_KEY);
    return key && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key) ? key : null;
  } catch { return null; }
}
function saveRequestKey(key: string | null) {
  try { if (key) sessionStorage.setItem(PENDING_KEY, key); else sessionStorage.removeItem(PENDING_KEY); } catch { /* Show the key in the UI if storage is unavailable. */ }
}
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
  const [pending, setPending] = useState<string|null>(savedRequestKey);
  const key = useRef(requestKey());
  function change() { key.current = requestKey(); setResult(null); setError(''); }
  async function send() {
    if (pending || busy) return;
    if (!window.confirm('اعلان فقط به کانال‌های انتخاب‌شده فرستاده شود؟ پذیرش سرویس به معنی نمایش یا مشاهده نیست.')) return;
    const sendingKey = key.current;
    // Save only the identifier, not the message, password or recipient data.
    saveRequestKey(sendingKey); setPending(sendingKey);
    setBusy(true); setError('');
    try {
      const response = await api.post<{data:Result}>('/api/settings/broadcasts/push', {
        requestKey:sendingKey, title, body, audience, web, app, webLink, appLink, password, confirm:true,
      });
      setResult(response.data); setPassword(''); saveRequestKey(null); setPending(null);
    } catch (e) { setPassword(''); setError(e instanceof ApiFailure ? `${e.message} وضعیت این شناسه را بررسی کنید؛ ممکن است ارسال انجام شده باشد.` : 'نتیجهٔ درخواست نامشخص است؛ ممکن است بعضی دستگاه‌ها دریافت کرده باشند. وضعیت شناسه را بررسی کنید.'); }
    finally { setBusy(false); }
  }
  async function checkPending() {
    if (!pending || busy) return;
    setBusy(true); setError('');
    try {
      const response = await api.get<{data:{ status: 'completed'|'unknown'; result: Result|null }}>(`/api/settings/broadcasts/push/${encodeURIComponent(pending)}`);
      if (response.data.status === 'completed' && response.data.result) {
        setResult(response.data.result); saveRequestKey(null); setPending(null);
      } else setError('این ارسال ممکن است هنوز در حال انجام یا پس از وقفه نامشخص باشد؛ مجدداً ارسال خودکار نمی‌شود.');
    } catch { setError('وضعیت قابل بررسی نیست. نبود رکورد هم تضمین نمی‌کند درخواست هم‌زمان بعداً شروع نشود؛ پیش از ارسال جدید بررسی کنید.'); }
    finally { setBusy(false); }
  }
  function dismissPending() {
    if (!window.confirm('نتیجه ممکن است نامشخص باشد و ارسال جدید می‌تواند تکراری شود. از پیگیری این شناسه صرف‌نظر می‌کنید؟')) return;
    saveRequestKey(null); setPending(null); change();
  }
  return <Card><h2 className="mb-2 font-bold">اعلان مستقل وب و اپ</h2>
    <p className="mb-3 text-sm leading-7">ارسال مستقیم فقط به دستگاه‌های ثبت‌شده انجام می‌شود و در صندوق اعلان‌ها ذخیره یا خودکار تکرار نمی‌شود. این نسخه حداکثر ۱۰۰ حساب فعال را می‌پذیرد؛ اپ فعلی مخصوص مشتریان است. پذیرش سرویس به معنی رسیدن یا مشاهده نیست.</p>
    {pending && <div className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
      <p>شناسهٔ درخواست نیازمند بررسی: <span dir="ltr">{pending}</span>. تا بررسی یا صرف‌نظر صریح، ارسال جدید قفل است.</p>
      <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="ghost" loading={busy} onClick={() => void checkPending()}>بررسی وضعیت بدون ارسال مجدد</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={dismissPending}>صرف‌نظر از پیگیری شناسه</Button></div>
    </div>}
    <fieldset disabled={busy}>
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
    <Button loading={busy} disabled={Boolean(pending) || !title.trim() || !body.trim() || !password || (!web && !app)} onClick={() => void send()}>تأیید و ارسال</Button>
    </fieldset>
    {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    {result && <p role="status" className="mt-3 text-sm">حساب‌های بررسی‌شده: {result.users}. {result.web.selected && `پذیرش وب: ${result.web.accepted} دستگاه؛ تأییدنشده: ${result.web.unconfirmed ?? 0}. ${result.web.skipped === 'disabled' ? 'ارسال وب خاموش است. ' : ''}${result.web.unknown ? 'نتیجهٔ وب نامشخص است. ' : ''}`}{result.app.selected && `پذیرش اپ: ${result.app.accepted} دستگاه؛ تأییدنشده: ${result.app.failed}؛ بدون دستگاه: ${result.app.withoutDevice}. ${result.app.skipped}${result.app.unknown ? ' نتیجهٔ اپ نامشخص است.' : ''}`}{result.repeated && ' این نتیجهٔ درخواست قبلی است و دوباره ارسال نشده.'}</p>}
  </Card>;
}
