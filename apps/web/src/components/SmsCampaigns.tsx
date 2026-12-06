import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure } from '../lib/api';
import { Button, Card, Field, Input, Textarea, useToast } from './ui';

type Campaign = { id:string; message:string; status:'draft'|'running'|'paused'|'completed'|'cancelled'; total:number; pauseReason?:string; counts:Record<string,number> };
const labels:Record<string,string> = {draft:'پیش‌نویس',running:'در حال ارسال',paused:'متوقف',completed:'پایان‌یافته',cancelled:'لغوشده'};

function newRequestKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

export function SmsCampaigns() {
  const {notify} = useToast();
  const [message,setMessage] = useState('');
  const [preview,setPreview] = useState<number|null>(null);
  const [campaigns,setCampaigns] = useState<Campaign[]>([]);
  const [password,setPassword] = useState('');
  const [consent,setConsent] = useState(false);
  const [busy,setBusy] = useState(false);
  const [issues,setIssues] = useState<{campaignId:string;offset:number;items:{name:string;mobile:string;status:string;error:string|null}[]}|null>(null);
  const [error,setError] = useState('');
  const requestKey = useRef(newRequestKey());
  async function load() {
    const list = await api.get<{data:Campaign[]}>('/api/settings/sms/campaigns');
    setCampaigns(list.data);
  }
  async function loadAudience() {
    const audience = await api.get<{data:{count:number}}>('/api/settings/sms/campaigns/preview');
    setPreview(audience.data.count);
  }
  useEffect(() => { let active=true; const failed = (e:unknown) => { if(active) setError(e instanceof ApiFailure ? e.message : 'دریافت وضعیت ارسال ناموفق بود.'); }; const refresh = () => { void load().catch(failed); }; refresh(); void loadAudience().catch(failed); const timer=window.setInterval(refresh,5000); return () => {active=false; window.clearInterval(timer);}; }, []);
  async function create() {
    setBusy(true); setError('');
    try {
      await api.post('/api/settings/sms/campaigns',{message,requestKey:requestKey.current});
      requestKey.current=newRequestKey(); setMessage(''); await load(); notify('پیش‌نویس ساخته شد؛ هنوز پیامکی ارسال نشده است.', 'success');
    } catch(e) {setError(e instanceof ApiFailure ? e.message : 'ساخت پیش‌نویس ناموفق بود.');} finally {setBusy(false);}
  }
  async function showIssues(campaignId:string, offset=0) {
    try { const res = await api.get<{data:{name:string;mobile:string;status:string;error:string|null}[]}>(`/api/settings/sms/campaigns/${campaignId}/issues?offset=${offset}`); setIssues({campaignId,offset,items:res.data}); }
    catch (e) { setError(e instanceof ApiFailure ? e.message : 'دریافت جزئیات ناموفق بود.'); }
  }
  async function action(c:Campaign, action:'start'|'pause'|'resume'|'cancel') {
    if ((action==='start' || action==='resume') && (!consent || !password)) {setError('تأیید مسئولیت ارسال و رمز مدیر کل لازم است.'); return;}
    const prompt = action==='start' ? `ارسال متن بالا به حداکثر ${c.total} شمارهٔ ثبت‌شده آغاز شود؟ این کار هزینه دارد.` : action==='resume' ? 'ارسال گیرندگان باقی‌مانده ادامه یابد؟ موارد نامشخص تکرار نمی‌شوند.' : action==='pause' ? 'ارسال متوقف شود؟ یک پیام در حال پردازش ممکن است ارسال شود.' : 'این ارسال لغو شود؟ یک پیام در حال پردازش ممکن است ارسال شود.';
    if (!window.confirm(prompt)) return;
    setBusy(true); setError('');
    try {
      await api.post(`/api/settings/sms/campaigns/${c.id}/${action}`,{confirm:true,...(action==='start' ? {count:c.total}:{}),...(['start','resume'].includes(action) ? {password,consent:true}: {})});
      setPassword(''); setConsent(false); await load(); notify('وضعیت ارسال به‌روز شد.', 'success');
    } catch(e) {setError(e instanceof ApiFailure ? e.message : 'عملیات انجام نشد.');} finally {setBusy(false);}
  }
  return <Card><h2 className="mb-2 font-bold">پیامک اطلاع‌رسانی گروهی به مشتریان</h2>
    <p className="mb-3 text-sm leading-7">متن آزاد به شماره‌های معتبر حساب‌های مشتریِ غیرفعال‌نشده که از دریافت پیامک گروهی انصراف نداده‌اند ارسال می‌شود؛ شماره‌های تکراری یک‌بار محاسبه می‌شوند. پیش‌نویس فهرست را ثابت می‌کند؛ شماره، حساب یا انتخاب دریافت که بعداً تغییر کند کنار گذاشته می‌شود. ارسال نیازمند خط مجاز و اعتبار است و ممکن است شماره‌های مسدود پیامک تبلیغاتی دریافت نکنند. پذیرش سرویس، تحویل را تضمین نمی‌کند؛ نبود انصراف به‌معنای اثبات رضایت دریافت نیست.</p>
    <p className="mb-3 text-sm">تعداد فعلی شماره‌های واجد شرایط: <b>{preview === null ? 'در حال بررسی…' : preview}</b>. ارسال از سقف روزانهٔ سامانه استفاده می‌کند و ممکن است آن را برای کدهای ورود نیز مصرف کند.</p>
    <Button size="sm" variant="ghost" onClick={()=>void loadAudience().catch(()=>setError('دریافت تعداد ناموفق بود.'))}>به‌روزرسانی تعداد</Button>
    <Field label="متن اطلاعیه"><Textarea value={message} maxLength={500} rows={4} onChange={(e)=>setMessage(e.target.value)} placeholder="متن تخفیف، خدمت جدید یا اطلاعیه" /></Field>
    <p className="my-2 text-xs">{message.length} از ۵۰۰ نویسه؛ متن طولانی ممکن است چند بخش و هزینهٔ بیشتر داشته باشد.</p>
    <Button loading={busy} disabled={!message.trim() || !preview} onClick={()=>void create()}>ساخت پیش‌نویس و بررسی تعداد</Button>
    <div className="my-4 space-y-3 border-t pt-4">
      <Field label="رمز عبور مدیر کل برای آغاز یا ادامه"><Input type="password" autoComplete="current-password" value={password} onChange={(e)=>setPassword(e.target.value)} /></Field>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(e)=>setConsent(e.target.checked)} /> <span>مسئولیت داشتن مجوز ارسال تبلیغاتی، متن، هزینه و رعایت درخواست لغو دریافت را می‌پذیرم.</span></label>
    </div>
    {error && <p role="alert" className="my-2 text-sm text-rose-700">{error}</p>}
    <h3 className="mb-2 font-bold">ارسال‌ها و پیش‌نویس‌ها</h3>
    {campaigns.length === 0 ? <p className="text-sm">ارسالی ثبت نشده است.</p> : <ul className="space-y-3">{campaigns.map((c)=><li key={c.id} className="space-y-2 rounded-xl border p-3 text-sm">
      <p className="whitespace-pre-wrap break-words">{c.message}</p>
      <p>وضعیت: {labels[c.status]} · تعداد: {c.total} · پذیرفته‌شده: {c.counts.accepted ?? 0} · باقی‌مانده: {(c.counts.pending ?? 0)+(c.counts.sending ?? 0)} · نامشخص: {c.counts.unknown ?? 0} · کنارگذاشته‌شده: {c.counts.skipped ?? 0} · حساب حذف‌شده: {c.counts.deleted ?? 0}</p>
      {c.pauseReason && <p className="text-amber-700">{c.pauseReason} موارد نامشخص خودکار تکرار نمی‌شوند.</p>}
      {((c.counts.unknown ?? 0)+(c.counts.skipped ?? 0)) > 0 && <Button size="sm" variant="ghost" onClick={()=>void showIssues(c.id)}>جزئیات موارد نامشخص و کنارگذاشته‌شده</Button>}
      {issues?.campaignId === c.id && <div className="space-y-2 rounded bg-surface-3 p-3"><p>شماره‌ها برای حفظ حریم خصوصی مخفی شده‌اند. موارد نامشخص را پیش از ارسال مجدد در سامانهٔ ارائه‌دهنده بررسی کنید.</p><ul>{issues.items.map((item,i)=><li key={i}>{item.name} — <span dir="ltr">{item.mobile}</span> — {item.status === 'unknown' ? 'نامشخص' : 'کنارگذاشته‌شده'}{item.error && `: ${item.error}`}</li>)}</ul><div className="flex gap-2"><Button size="sm" variant="ghost" disabled={issues.offset===0} onClick={()=>void showIssues(c.id,Math.max(0,issues.offset-20))}>قبلی</Button><Button size="sm" variant="ghost" disabled={issues.items.length<20} onClick={()=>void showIssues(c.id,issues.offset+20)}>بعدی</Button></div></div>}

      <div className="flex flex-wrap gap-2">{c.status==='draft' && <Button size="sm" disabled={busy} onClick={()=>void action(c,'start')}>تأیید و آغاز ارسال</Button>}{c.status==='running' && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void action(c,'pause')}>توقف</Button>}{c.status==='paused' && <Button size="sm" disabled={busy} onClick={()=>void action(c,'resume')}>ادامهٔ باقی‌مانده</Button>}{['draft','running','paused'].includes(c.status) && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void action(c,'cancel')}>لغو</Button>}</div>
    </li>)}</ul>}
  </Card>;
}
