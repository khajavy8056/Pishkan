import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure } from '../lib/api';
import { Button, Card, Field, Input, Textarea } from './ui';

type Channel = { total: number; paused: boolean; pending: number; sending: number; done: number; skipped: number; unknown: number; deleted: number; accepted: number; unconfirmed: number; withoutDevice: number };
type Job = { requestKey: string; audience: string; status: string; total: number; channels: { web: Channel; app: Channel }; createdAt: string };
type Preview = { web: number; app: number; total: number; maxTasks: number };
const PENDING = 'pishkan.broadcast.queue.pending-request';
const newKey = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
};
function readPending() {
  try { const key = sessionStorage.getItem(PENDING); return key && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key) ? key : null; } catch { return null; }
}
function savePending(key: string | null) {
  try { if (key) sessionStorage.setItem(PENDING, key); else sessionStorage.removeItem(PENDING); } catch { /* visible in this tab only */ }
}

export function BroadcastQueue() {
  const [title, setTitle] = useState(''); const [body, setBody] = useState('');
  const [audience, setAudience] = useState<'customers'|'staff'|'all'>('customers');
  const [web, setWeb] = useState(false); const [app, setApp] = useState(false);
  const [webLink, setWebLink] = useState('/'); const [appLink, setAppLink] = useState('/app');
  const [password, setPassword] = useState(''); const [controlPassword, setControlPassword] = useState('');
  const [preview, setPreview] = useState<Preview|null>(null); const [jobs, setJobs] = useState<Job[]>([]);
  const [pending, setPending] = useState<string|null>(readPending);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const key = useRef(newKey());
  const changed = () => { setPreview(null); key.current = newKey(); setError(''); };
  const load = async () => {
    try { const response = await api.get<{data:Job[]}>('/api/settings/broadcasts/queue'); setJobs(response.data); }
    catch { setError('دریافت فهرست صف‌ها ناموفق بود.'); }
  };
  useEffect(() => { void load(); }, []);
  async function getPreview() {
    setBusy(true); setError('');
    try { const response = await api.post<{data:Preview}>('/api/settings/broadcasts/queue/preview', { audience, web, app }); setPreview(response.data); }
    catch (e) { setError(e instanceof ApiFailure ? e.message : 'پیش‌نمایش ممکن نشد.'); }
    finally { setBusy(false); }
  }
  async function create() {
    if (!preview || pending || busy) return;
    if (!window.confirm(`ایجاد صف برای ${preview.total} حساب-کانال؟ دستگاه‌های ثبت‌نشده ممکن است چیزی دریافت نکنند و پذیرش سرویس به معنی مشاهده نیست.`)) return;
    const requestKey = key.current;
    savePending(requestKey); setPending(requestKey); setBusy(true); setError('');
    try {
      await api.post('/api/settings/broadcasts/queue', { requestKey, title, body, audience, web, app, webLink, appLink, password, confirm: true, confirmedTasks: preview.total });
      savePending(null); setPending(null); setPassword(''); setPreview(null); key.current = newKey(); await load();
    } catch (e) { setPassword(''); setError(e instanceof ApiFailure ? `${e.message} پیش از تلاش جدید وضعیت شناسه را بررسی کنید.` : 'نتیجهٔ ایجاد صف نامشخص است؛ پیش از تلاش جدید وضعیت شناسه را بررسی کنید.'); }
    finally { setBusy(false); }
  }
  async function checkPending() {
    if (!pending || busy) return;
    setBusy(true); setError('');
    try {
      await api.get(`/api/settings/broadcasts/queue/${encodeURIComponent(pending)}`);
      savePending(null); setPending(null); setPreview(null); key.current = newKey(); await load();
    } catch { setError('صف یافت نشد یا وضعیت قابل بررسی نیست؛ درخواست در حال رسیدن به سرور ممکن است بعداً ثبت شود.'); }
    finally { setBusy(false); }
  }
  function dismiss() {
    if (!window.confirm('صف ممکن است بعداً ایجاد شود و تلاش جدید ارسال تکراری بسازد. از پیگیری شناسه صرف‌نظر می‌کنید؟')) return;
    savePending(null); setPending(null); changed();
  }
  async function control(job: Job, action: 'pause'|'resume'|'cancel', channel?: 'web'|'app') {
    if (!controlPassword) { setError('برای کنترل صف رمز مدیر کل لازم است.'); return; }
    if (!window.confirm('تغییر وضعیت صف؟ عملیات در حال ارسال ممکن است همچنان به سرویس برسد؛ ارسال‌های نامشخص تکرار نمی‌شوند.')) return;
    setBusy(true); setError('');
    try { await api.post(`/api/settings/broadcasts/queue/${job.requestKey}/control`, { action, ...(channel ? { channel } : {}), password: controlPassword, confirm: true }); setControlPassword(''); await load(); }
    catch (e) { setControlPassword(''); setError(e instanceof ApiFailure ? e.message : 'کنترل صف ناموفق بود؛ وضعیت را بازخوانی کنید.'); }
    finally { setBusy(false); }
  }
  return <Card><h2 className="mb-2 font-bold">صف اعلان وب و اپ برای گروه بزرگ</h2>
    <p className="mb-3 text-sm leading-7">صف فقط Push است، صندوق پیام و ایمیل نیست. پس از تأیید، فهرست حساب‌ها ثبت و در پس‌زمینه پردازش می‌شود؛ حداکثر ۲۰٬۰۰۰ حساب-کانال در هر صف. پذیرش به معنی دریافت یا مشاهده نیست. هر کانال پس از خطا متوقف می‌شود، کانال دیگر ادامه می‌دهد؛ موارد نامشخص خودکار تکرار نمی‌شوند.</p>
    <p className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">پس از راه‌اندازی مجدد سرور همهٔ صف‌های جاری برای بررسی متوقف می‌شوند. صف بازیابی‌شده از بکاپ ممکن است مواردی را در انتظار نشان دهد که پس از گرفتن بکاپ قبلاً ارسال شده‌اند؛ بدون بررسی دقیق آن را ادامه ندهید و برای جلوگیری از تکرار باقی‌مانده را لغو کنید.</p>
    {pending && <div className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950"><p>شناسهٔ ایجاد صف نیازمند بررسی: <span dir="ltr">{pending}</span></p>
      <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="ghost" loading={busy} onClick={() => void checkPending()}>بررسی صف بدون ایجاد مجدد</Button><Button size="sm" variant="ghost" disabled={busy} onClick={dismiss}>صرف‌نظر از پیگیری صف</Button></div></div>}
    <fieldset disabled={busy}>
      <Field label="عنوان اعلان صف"><Input value={title} maxLength={100} onChange={(e) => { changed(); setTitle(e.target.value); }} /></Field>
      <Field label="متن اعلان صف"><Textarea value={body} maxLength={500} rows={3} onChange={(e) => { changed(); setBody(e.target.value); }} /></Field>
      <Field label="گیرندگان صف"><select className="w-full rounded-xl border border-line bg-surface px-3 py-2" value={audience} onChange={(e) => { changed(); setAudience(e.target.value as typeof audience); }}><option value="customers">مشتریان فعال</option><option value="staff">کارکنان و مدیران فعال</option><option value="all">همهٔ حساب‌های فعال</option></select></Field>
      <div className="my-3 flex flex-wrap gap-5 text-sm"><label><input type="checkbox" checked={web} onChange={(e) => { changed(); setWeb(e.target.checked); }} /> وب صف</label><label><input type="checkbox" checked={app} onChange={(e) => { changed(); setApp(e.target.checked); }} /> اپ صف</label></div>
      {web && <Field label="مقصد وب صف"><Input value={webLink} maxLength={300} onChange={(e) => { changed(); setWebLink(e.target.value); }} /></Field>}
      {app && <Field label="مقصد اپ صف"><select className="w-full rounded-xl border border-line bg-surface px-3 py-2" value={appLink} onChange={(e) => { changed(); setAppLink(e.target.value); }}>{[['/app','خانه'],['/app/services','خدمات'],['/app/requests','درخواست‌ها'],['/app/documents','مدارک'],['/app/wallet','کیف پول'],['/app/payments','پرداخت‌ها'],['/app/support','پشتیبانی'],['/app/notifications','اعلان‌ها'],['/app/profile','پروفایل']].map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></Field>}
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" disabled={!web && !app} onClick={() => void getPreview()}>پیش‌نمایش تعداد صف</Button>
        {preview && <span className="self-center text-sm">وب: {preview.web}؛ اپ: {preview.app}؛ مجموع حساب-کانال: {preview.total} از {preview.maxTasks}</span>}</div>
      <Field label="رمز مدیر کل برای صف"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <Button disabled={Boolean(pending) || !title.trim() || !body.trim() || !password || !preview || preview.total < 1 || preview.total > preview.maxTasks} onClick={() => void create()}>تأیید و ایجاد صف</Button>
    </fieldset>
    {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    <div className="mt-5 border-t border-line pt-3"><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold">صف‌های من</h3><Button size="sm" variant="ghost" disabled={busy} onClick={() => void load()}>بازخوانی صف‌ها</Button></div>
      <p className="text-xs leading-6">درخواست در حال ارسال ممکن است بعد از توقف یا لغو هم به سرویس برسد. ادامه فقط موارد در انتظار را پردازش می‌کند و موارد نامشخص دوباره ارسال نمی‌شوند.</p>
      <Field label="رمز مدیر کل برای کنترل صف"><Input type="password" autoComplete="current-password" value={controlPassword} onChange={(e) => setControlPassword(e.target.value)} /></Field>
      {jobs.map((job) => <div key={job.requestKey} className="mt-3 rounded-xl bg-surface-3 p-3 text-xs leading-6">
        <p>شناسه: <span dir="ltr">{job.requestKey}</span> — وضعیت: {job.status} — مجموع: {job.total}</p>
        {(['web','app'] as const).map((channel) => { const item = job.channels[channel]; return item.total > 0 && <div key={channel}>
          <p><span dir="ltr">{channel}</span>: انتظار {item.pending}، در حال ارسال {item.sending}، پردازش‌شده {item.done}، ردشده {item.skipped}، نامشخص {item.unknown}، حساب حذف‌شده {item.deleted}؛ پذیرش {item.accepted} دستگاه، تأییدنشده {item.unconfirmed}، بدون دستگاه {item.withoutDevice}{item.paused ? ' — متوقف' : ''}</p>
          {(job.status === 'running' || job.status === 'paused') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void control(job, item.paused ? 'resume' : 'pause', channel)}>{item.paused ? 'ادامه' : 'توقف'} {channel}</Button>}
        </div>; })}
        {(job.status === 'running' || job.status === 'paused') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void control(job, 'cancel')}>لغو باقی‌مانده</Button>}
      </div>)}
    </div>
  </Card>;
}
