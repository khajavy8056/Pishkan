import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AppShell, PageHeader } from '../../components/shell';
import { Button, Card, Field, Input, Select, Textarea, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { faDateTime } from '../../lib/format';

const sourceName = (source: string) => source === 'technical' ? 'تک فنی' : 'تک مدیریت';
const eventName: Record<string,string> = {message:'پیام',forward:'ارجاع',approved:'تأیید مدیریت',returned:'برگشت مدیریت',closed:'بستن',reopened:'بازگشایی'};
type Destination={id:string;name:string;roleName:string};

export function OfficeWidget({ variant }: {variant:'staff'|'admin'}) {
  const [announcements,setAnnouncements]=useState<any[]>([]);
  const [pendingMine,setPendingMine]=useState<number | null>(null);
  useEffect(()=>{
    void api.get<{data:any[]}>('/api/office/announcements').then(r=>setAnnouncements(r.data)).catch(()=>{});
    void api.get<{data:any[];meta?:{pendingMine:number}}>('/api/office/tickets').then(r=>setPendingMine(r.meta?.pendingMine ?? null)).catch(()=>{});
  },[]);
  return <Card className="my-5"><div className="flex items-center justify-between gap-3"><h2 className="font-bold">اطلاعیه‌ها و کارتابل داخلی</h2><Link className="text-sm text-accent" to={`/${variant}/automation?tab=tickets`}>مشاهده و پیگیری</Link></div>
    <p className="mt-2 text-sm">{pendingMine === null ? 'تعداد تیکت‌های در انتظار در دسترس نیست' : `${pendingMine} تیکت باز در انتظار رسیدگی شما`}</p>
    {announcements.slice(0,3).map(a=><div key={a.id} className="mt-3 rounded-lg bg-surface-3 p-3 text-sm"><strong>{sourceName(a.source)}: {a.title}</strong><p className="mt-1 whitespace-pre-wrap">{a.body}</p></div>)}
  </Card>;
}

export function OfficePanel() {
  const {user}=useAuth(), {notify}=useToast();
  const [params,setParams]=useSearchParams();
  const [tickets,setTickets]=useState<any[]>([]), [announcements,setAnnouncements]=useState<any[]>([]), [targets,setTargets]=useState<Destination[]>([]);
  const [selected,setSelected]=useState(params.get('ticket') ?? ''), [detail,setDetail]=useState<any>(null);
  const selectedRef=useRef(selected), detailSequence=useRef(0);
  const [page,setPage]=useState(1), [total,setTotal]=useState(0);
  const [subject,setSubject]=useState(''), [message,setMessage]=useState(''), [target,setTarget]=useState('');
  const [reply,setReply]=useState(''), [forward,setForward]=useState(''), [title,setTitle]=useState(''), [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false), [error,setError]=useState('');
  const canPublish=['super_admin','manager','technical_lead'].includes(user?.roleCode??'');
  const isManager=['super_admin','manager'].includes(user?.roleCode??'');
  const load=async()=>{try {const [t,a,d]=await Promise.all([api.get<{data:any[];meta?:{total:number}}>('/api/office/tickets',{page}),api.get<{data:any[]}>('/api/office/announcements'),api.get<{data:Destination[]}>('/api/office/destinations')]);setTickets(t.data);setTotal(t.meta?.total ?? t.data.length);setAnnouncements(a.data);setTargets(d.data);setError('');}catch(e){setError(e instanceof Error?e.message:'دریافت اطلاعات ناموفق بود.')}};
  const loadDetail=async(id:string)=>{
    const sequence=++detailSequence.current;
    if(!id){setDetail(null);return;}
    try {const r=await api.get<{data:any}>(`/api/office/tickets/${encodeURIComponent(id)}`);if(sequence===detailSequence.current && selectedRef.current===id){setDetail(r.data);setError('');}}
    catch(e){if(sequence===detailSequence.current && selectedRef.current===id){setDetail(null);setError(e instanceof Error?e.message:'تیکت یافت نشد.');}}
  };
  const changeSelection=(id:string)=>{if(selectedRef.current!==id){detailSequence.current++;selectedRef.current=id;setDetail(null);setReply('');setForward('');setSelected(id);}};
  const selectTicket=(id:string)=>{changeSelection(id);const next=new URLSearchParams(params);next.set('tab','tickets');next.set('ticket',id);setParams(next);};
  const linkedTicket=params.get('ticket');
  useEffect(()=>{if(linkedTicket) changeSelection(linkedTicket)},[linkedTicket]);
  useEffect(()=>{void load()},[page]); useEffect(()=>{void loadDetail(selected);return ()=>{detailSequence.current++}},[selected]);
  const perform=async(fn:()=>Promise<unknown>)=>{const previous=selected;setBusy(true);try{await fn();await load();if(previous && selectedRef.current===previous)await loadDetail(previous);notify('ثبت شد.','success');}catch(e){notify(e instanceof Error?e.message:'ثبت ناموفق بود.','error');}finally{setBusy(false)}};
  const targetOptions=[{value:'',label:'انتخاب گیرنده'},...targets.map(t=>({value:t.id,label:`${t.name} — ${t.roleName}`}))];
  const act=(kind:string,targetId?:string)=>perform(async()=>{if(!reply.trim())throw new Error('توضیح را وارد کنید.');await api.post(`/api/office/tickets/${detail.id}/actions`,{kind,body:reply,...(targetId?{targetId}:{})});setReply('');setForward('');});
  return <div><p className="mb-4 text-sm text-navy-500">تیکت‌های داخلی از پشتیبانی مشتری جدا هستند و فقط ایجادکننده و گیرندگان ارجاع‌شده آن‌ها را می‌بینند.</p>
    {error&&<p role="alert" className="mb-4 text-rose-700">{error}</p>}
    <div className="grid gap-5 xl:grid-cols-2"><Card><h2 className="font-bold">اطلاعیه‌های داخلی</h2>
      {announcements.length===0&&<p className="mt-3 text-sm">اطلاعیه‌ای ثبت نشده است.</p>}
      {announcements.map(a=><article key={a.id} className="mt-3 rounded-xl bg-surface-3 p-3"><p className="text-xs text-accent">{sourceName(a.source)} · {a.authorName} · {faDateTime(a.createdAt)}</p><h3 className="mt-1 font-bold">{a.title}</h3><p className="whitespace-pre-wrap text-sm">{a.body}</p></article>)}
      {canPublish&&<form className="mt-5 space-y-3 border-t pt-4" onSubmit={e=>{e.preventDefault();void perform(async()=>{await api.post('/api/office/announcements',{title,body:notice});setTitle('');setNotice('');})}}><h3 className="font-bold">انتشار اطلاعیه</h3><Field label="عنوان"><Input required minLength={2} maxLength={160} value={title} onChange={e=>setTitle(e.target.value)} /></Field><Field label="متن"><Textarea required maxLength={4000} value={notice} onChange={e=>setNotice(e.target.value)} /></Field><Button type="submit" loading={busy}>انتشار</Button></form>}
    </Card><Card><h2 className="font-bold">تیکت جدید</h2><p className="mt-2 text-xs leading-6">درخواست هزینه دفتر را همین‌جا به مدیریت بفرستید. تأیید تیکت پرداخت نیست و پرداخت باید جداگانه توسط حسابداری ثبت شود.</p><form className="mt-3 space-y-3" onSubmit={e=>{e.preventDefault();void perform(async()=>{const r=await api.post<{data:{id:string}}>('/api/office/tickets',{subject,body:message,targetId:target});setSubject('');setMessage('');setTarget('');selectTicket(r.data.id);})}}><Field label="گیرنده"><Select required value={target} onChange={e=>setTarget(e.target.value)} options={targetOptions}/></Field><Field label="موضوع"><Input required minLength={2} maxLength={160} value={subject} onChange={e=>setSubject(e.target.value)}/></Field><Field label="متن"><Textarea required maxLength={4000} value={message} onChange={e=>setMessage(e.target.value)}/></Field><Button loading={busy} type="submit">ثبت تیکت</Button></form></Card></div>
    <div className="mt-5 grid gap-5 lg:grid-cols-3"><Card><h2 className="font-bold">کارتابل داخلی</h2>{tickets.map(t=><button type="button" key={t.id} onClick={()=>selectTicket(t.id)} className="mt-2 block w-full rounded-lg bg-surface-3 p-3 text-right text-sm"><strong>{t.subject}</strong><span className="mt-1 block text-xs">{t.status==='open'?'باز':'بسته'} · مسئول: {t.assigneeName}{t.assignedTo===user?.id?' (شما)':''}</span></button>)}<div className="mt-3 flex gap-2"><Button size="sm" variant="ghost" disabled={page<=1} onClick={()=>setPage(page-1)}>صفحه قبل</Button><span className="text-sm">{page}</span><Button size="sm" variant="ghost" disabled={page*25>=total} onClick={()=>setPage(page+1)}>صفحه بعد</Button></div></Card>
    <Card className="lg:col-span-2">{!detail?<p className="text-sm">برای مشاهده تاریخچه، تیکت را انتخاب کنید.</p>:<><h2 className="font-bold">{detail.subject}</h2>{detail.caseSummary&&<p className="mt-2 rounded-lg bg-brand-50 p-3 text-sm">ارجاع فنی پرونده: {detail.caseSummary.serviceTitle} · {detail.caseSummary.trackingCode} · {detail.caseSummary.status}<span className="block text-xs">ارجاع، دسترسی خودکار به جزئیات یا مدارک پرونده ایجاد نمی‌کند.</span></p>}<p className="mt-1 text-xs">مسئول فعلی: {detail.assigneeName} · {detail.status==='open'?'باز':'بسته'}</p><div className="mt-4 space-y-2">{detail.events.map((e:any)=><div key={e.id} className="rounded-lg bg-surface-3 p-3"><p className="text-xs text-navy-500">{eventName[e.kind]} · {e.actorName}{e.targetName?` ← ${e.targetName}`:''} · {faDateTime(e.createdAt)}</p><p className="mt-1 whitespace-pre-wrap text-sm">{e.body}</p></div>)}</div>
      <div className="mt-4 space-y-3"><Field label="توضیح یا پاسخ"><Textarea value={reply} maxLength={4000} onChange={e=>setReply(e.target.value)}/></Field><div className="flex flex-wrap gap-2">{detail.status==='open'&&<Button loading={busy} onClick={()=>void act('message')}>ارسال پاسخ</Button>}{detail.status==='open'&&detail.assignedTo===user?.id&&<>{isManager&&<><Button disabled={busy} onClick={()=>void act('approved')}>ثبت تأیید</Button><Button variant="ghost" disabled={busy} onClick={()=>void act('returned')}>برگشت</Button></>}<Button variant="ghost" disabled={busy} onClick={()=>void act('closed')}>بستن</Button></>}{detail.status==='closed'&&(detail.assignedTo===user?.id||detail.createdBy===user?.id)&&<Button disabled={busy} onClick={()=>void act('reopened')}>بازگشایی</Button>}</div>
      {detail.status==='open'&&detail.assignedTo===user?.id&&<><Field label="ارجاع به"><Select value={forward} onChange={e=>setForward(e.target.value)} options={targetOptions}/></Field><p className="text-xs text-navy-500">گیرنده جدید به تمام تاریخچه این تیکت دسترسی خواهد داشت.</p><Button variant="ghost" disabled={busy||!forward} onClick={()=>void act('forward',forward)}>ارجاع تیکت</Button></>}</div></>}</Card></div>
  </div>;
}

export function TechnicalSettings() {
  const [settings,setSettings]=useState<any[]>([]),[values,setValues]=useState<Record<string,any>>({}),[busy,setBusy]=useState(false);
  const {notify}=useToast();
  const [diagnostics,setDiagnostics]=useState<any>(null);
  const loadDiagnostics=()=>api.get<{data:any}>('/api/settings/technical/diagnostics').then(r=>setDiagnostics(r.data)).catch(e=>notify(e.message,'error'));
  useEffect(()=>{void loadDiagnostics();api.get<{data:{settings:any[]}}>('/api/settings/technical').then(r=>{setSettings(r.data.settings);setValues(Object.fromEntries(r.data.settings.map(s=>[s.key,s.value])))}).catch(e=>notify(e.message,'error'))},[]);
  return <AppShell variant="staff"><PageHeader title="تنظیمات فنی مجاز" description="تنظیمات مالی، امنیتی، دسترسی‌ها و پشتیبان‌گیری در اختیار مدیر کل باقی می‌مانند."/>{diagnostics&&<Card className="mb-5"><div className="flex items-center justify-between"><h2 className="font-bold">وضعیت فنی و خطاهای اخیر</h2><Button size="sm" variant="ghost" onClick={()=>void loadDiagnostics()}>تازه‌سازی</Button></div><p className="mt-2 text-sm">نسخه {diagnostics.version} · دیتابیس {diagnostics.database.ok ? `متصل (${diagnostics.database.ms} ms)` : 'قطع'} · حافظه {diagnostics.memory.rssMb} MB · خطای ۵xx: {diagnostics.api.serverErrors}</p><p className="mt-1 text-xs text-navy-500">برای حفاظت از اطلاعات، متن، شناسه اشخاص و جزئیات مالی لاگ‌ها نمایش داده نمی‌شود.</p><div className="mt-3 space-y-1">{diagnostics.logs.map((log:any,i:number)=><p key={`${log.requestId}-${i}`} className="text-xs">{faDateTime(log.createdAt)} · {log.level} · {log.category} · {log.action} · {log.requestId ?? '—'}</p>)}</div></Card>}<Card><form className="space-y-4" onSubmit={e=>{e.preventDefault();const changed=Object.fromEntries(settings.filter(s=>values[s.key]!==s.value).map(s=>[s.key,values[s.key]]));if(!Object.keys(changed).length){notify('تغییری برای ذخیره وجود ندارد.','info');return;}setBusy(true);api.put('/api/settings/technical',{values:changed}).then(()=>{setSettings(current=>current.map(s=>({...s,value:changed[s.key] ?? s.value})));notify('تنظیمات ذخیره شد.','success')}).catch(e=>notify(e.message,'error')).finally(()=>setBusy(false));}}>{settings.map(s=><Field key={s.key} label={s.label} hint={s.hint}>{s.type==='boolean'?<Select value={String(values[s.key])} onChange={e=>setValues({...values,[s.key]:e.target.value==='true'})} options={[{value:'true',label:'فعال'},{value:'false',label:'غیرفعال'}]}/>:s.options?<Select value={String(values[s.key]??'')} onChange={e=>setValues({...values,[s.key]:e.target.value})} options={s.options}/>:s.type==='textarea'||s.type==='json'?<Textarea value={String(values[s.key]??'')} onChange={e=>setValues({...values,[s.key]:e.target.value})}/>:<Input type={s.type==='number'?'number':'text'} min={s.min} max={s.max} value={values[s.key]??''} onChange={e=>setValues({...values,[s.key]:s.type==='number'?Number(e.target.value):e.target.value})}/>}</Field>)}<Button type="submit" loading={busy}>ذخیره تنظیمات</Button></form></Card></AppShell>;
}
