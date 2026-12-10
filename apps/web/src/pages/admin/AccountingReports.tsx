import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import { BarChart, Button, Card, EmptyState, ErrorState, Loading, StatCard, useToast } from '../../components/ui';
import { JalaliDateField } from '../../components/JalaliDateField';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { faDate, faDateTime, faNum, rial, STATUS_LABELS } from '../../lib/format';

type Tab = 'summary' | 'service' | 'category' | 'time' | 'receipts' | 'organization' | 'staff' | 'ledger';
const percent = (part:number,total:number) => total > 0 ? `${faNum(Math.round(part / total * 1000) / 10)}٪` : '—';

function Breakdown({rows,heading}: {rows:any[];heading:string}) {
  return <><p className="mb-3 text-sm text-navy-600">سهم خدمت برابر حق‌الزحمه بدون مالیات منهای کمیسیون ثبت‌شده مرتبط با همان پرداخت است؛ سود خالص هر {heading} نیست، چون هزینه عمومی و حقوق ثابت تخصیص داده نشده‌اند. کمیسیون‌های محاسبه‌نشده هنوز در این عدد نیستند.</p>
    <div className="table-wrap"><table className="table"><thead><tr><th>{heading}</th><th>تعداد پرداخت</th><th>کل وصول</th><th>هزینه سازمانی</th><th>مالیات</th><th>حق‌الزحمه</th><th>کمیسیون ثبت‌شده</th><th>مانده پیش از سربار</th><th>سهم از وصول</th></tr></thead><tbody>{rows.map((r,i)=><tr key={r.id ?? `${r.title}-${i}`}><td>{r.title}</td><td>{faNum(r.count)}</td><td>{rial(r.collected)}</td><td>{rial(r.external)}</td><td>{rial(r.tax)}</td><td>{rial(r.fee)}</td><td>{rial(r.commission)}</td><td>{rial(r.contribution)}</td><td>{percent(r.contribution,r.collected)}</td></tr>)}</tbody></table></div>{!rows.length && <EmptyState title="داده‌ای در این بازه نیست" />}</>;
}

export function AdminReports() {
  const {user,can}=useAuth(); const {notify}=useToast();
  const [from,setFrom]=useState(''); const [to,setTo]=useState('');
  const [tab,setTab]=useState<Tab>('summary'); const [page,setPage]=useState(1);
  const [data,setData]=useState<any>(null); const [summary,setSummary]=useState<any>(null);
  const [error,setError]=useState(''); const [loading,setLoading]=useState(true);
  const [rows,setRows]=useState<any[]>([]); const [total,setTotal]=useState(0); const [listError,setListError]=useState(''); const [listLoading,setListLoading]=useState(false);
  const [refresh,setRefresh]=useState(0); const [busy,setBusy]=useState(false);
  const range={from:from || undefined,to:to || undefined};
  useEffect(()=>{let live=true;setLoading(true);setError('');setData(null);setSummary(null);
    Promise.all([api.get<{data:any}>('/api/accounting/reports/analytics',range),api.get<{data:any}>('/api/accounting/reports/summary',range)])
      .then(([a,s])=>{if(live){setData(a.data);setSummary(s.data.summary)}}).catch(e=>{if(live)setError(e instanceof Error?e.message:'خطا در دریافت گزارش')}).finally(()=>{if(live)setLoading(false)});
    return ()=>{live=false};
  },[from,to,refresh]);
  useEffect(()=>{setPage(1)},[tab,from,to]);
  useEffect(()=>{let live=true; const endpoints:Partial<Record<Tab,string>>={receipts:'/api/accounting/reports/receipts',organization:'/api/accounting/organization-disbursements',staff:'/api/accounting/reports/staff-compensation',ledger:'/api/accounting/reports/transactions'};
    const endpoint=endpoints[tab]; setRows([]);setTotal(0);setListError('');
    if(!endpoint || (tab==='staff' && !can('payroll.reports.view'))) return ()=>{live=false};
    setListLoading(true);
    api.list<any>(endpoint,{...range,page,pageSize:25}).then(r=>{if(live){setRows(r.data);setTotal(r.total)}}).catch(e=>{if(live)setListError(e instanceof Error?e.message:'دریافت جزئیات ناموفق بود')}).finally(()=>{if(live)setListLoading(false)});
    return ()=>{live=false};
  },[tab,from,to,page,refresh,can]);
  const reverse=async(row:any)=>{const reason=window.prompt('دلیل اصلاح ثبت اشتباه را وارد کنید. این کار وجهی جابه‌جا نمی‌کند:');if(!reason || reason.trim().length<3)return;
    setBusy(true);try{await api.post(`/api/accounting/organization-disbursements/${row.id}/reverse`,{reason:reason.trim()});notify('ثبت اصلاحی انجام شد.','success');setRefresh(n=>n+1)}catch(e){notify(e instanceof Error?e.message:'اصلاح ناموفق بود','error')}finally{setBusy(false)}};
  const csv=(type:string)=>{const query=new URLSearchParams({type});if(from)query.set('from',from);if(to)query.set('to',to);window.location.href=`/api/accounting/reports/export?${query}`};
  const items: {key:Tab;label:string}[]=[{key:'summary',label:'خلاصه سودآوری'},{key:'service',label:'خدمات'},{key:'category',label:'دسته‌بندی‌ها'},{key:'time',label:'زمان و روند'},{key:'receipts',label:'دریافتی مشتریان'},{key:'organization',label:'پرداخت سازمان‌ها'},{key:'staff',label:'حقوق و سهم کارکنان'},{key:'ledger',label:'دفتر تراکنش'}];
  const totals=data?.totals; const fee=totals?.fee ?? 0; const profit=fee-(summary?.expenses ?? 0)-(summary?.payrollAccrued ?? 0);
  const pager=<div className="mt-4 flex items-center gap-3 text-sm"><Button size="sm" variant="ghost" disabled={page<=1 || listLoading} onClick={()=>setPage(n=>n-1)}>صفحه قبل</Button><span>صفحه {faNum(page)} · {faNum(total)} مورد</span><Button size="sm" variant="ghost" disabled={page*25>=total || listLoading} onClick={()=>setPage(n=>n+1)}>صفحه بعد</Button></div>;
  return <AppShell variant={user?.kind === 'admin'?'admin':'staff'}>
    <PageHeader title="گزارش مالی و سودآوری" description="دریافت مشتری، حق‌الزحمه دفتر، وجوه سازمانی، هزینه‌ها و تعهد کارکنان را جدا ببینید." actions={<div className="flex flex-wrap gap-2">{can('reports.export') && can('invoices.export') && <><Button size="sm" variant="ghost" onClick={()=>csv('invoices')}>فاکتورها CSV</Button><Button size="sm" variant="ghost" onClick={()=>csv('receipts')}>دریافتی‌ها CSV</Button><Button size="sm" variant="ghost" onClick={()=>csv('organization')}>پرداخت سازمان CSV</Button></>}</div>}/>
    <div className="card mb-4 flex flex-col gap-2 p-3 sm:flex-row sm:items-end"><JalaliDateField label="از تاریخ" className="flex-1" value={from} onChange={setFrom}/><JalaliDateField label="تا تاریخ" className="flex-1" value={to} onChange={setTo}/><Button size="sm" variant="ghost" onClick={()=>{setFrom('');setTo('')}}>حذف فیلتر</Button></div>
    {loading && <Loading/>}{error && <ErrorState message={error} onRetry={()=>setRefresh(n=>n+1)}/>}
    {data && summary && <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="کل دریافتی فاکتورها" value={rial(totals.collected)} hint={`${faNum(totals.count)} پرداخت تأییدشده؛ بدون شارژ کیف پول`}/>
        <StatCard label="حق‌الزحمه بدون مالیات" value={rial(fee)} hint={`${percent(fee,totals.collected)} از کل وصول؛ پیش از هزینه و حقوق`} tone="emerald"/>
        <StatCard label="دریافت هزینه سازمانی" value={rial(totals.external)} hint={`${percent(totals.external,totals.collected)} از کل وصول؛ خارج از درآمد`} tone="amber"/>
        <StatCard label="مالیات منتسب به وصول" value={rial(totals.tax)} hint="سهم متناسب پرداخت از مالیات فاکتور"/>
        <StatCard label="پرداخت ثبت‌شده به سازمان" value={rial(data.organization.recordedPaid)} hint="ثبت دستی؛ خارج از هزینه دفتر"/>
        <StatCard label="هزینه‌های ثبت‌شده دفتر" value={rial(summary.expenses)} tone="rose"/>
        <StatCard label="تعهد حقوق و سهم ثبت‌شده" value={rial(summary.payrollAccrued)} hint="حقوق محاسبه‌نشده در این عدد نیست" tone="amber"/>
        <StatCard label="مانده پس از هزینه و حقوق" value={rial(profit)} hint={`${percent(profit,fee)} از حق‌الزحمه؛ برآورد عملیاتی`} tone={profit>=0?'emerald':'rose'}/>
      </div>
      <div className="my-4 rounded-xl bg-amber-50 p-4 text-sm leading-7 text-amber-950"><b>مبنای گزارش:</b> پرداخت‌های فاکتور با وضعیت فعلی تأییدشده بر اساس تاریخ ایجاد پرداخت (UTC)، نه تاریخ قطعی واریز؛ شارژ کیف پول جداست و برای جلوگیری از شمارش دوباره داخل وصول نیست. بازپرداخت بعدی، ارقام بازه گذشته را نیز تغییر می‌دهد؛ این گزارش گردش تاریخی قطعی نیست. مالیات پرداخت جزئی متناسب و با گردکردن هر پرداخت محاسبه شده است. هزینه و تعهد حقوق بر اساس تاریخ ثبت خودشان است، نه تاریخ خدمت. کمیسیون در جدول خدمات بر اساس پرداخت و ثبت‌های مرتبط است، نه تاریخ ثبت تعهد؛ با عدد حقوق کل بازه الزاماً یکسان نیست. دسته و نام خدمت بر اساس اطلاعات فعلی است و تغییر دسته‌بندی می‌تواند گزارش گذشته را تغییر دهد. اگر حقوق یا هزینه سازمانی قبلاً در هزینه عمومی نیز ثبت شده باشد، برای محاسبه سود باید از ثبت تکراری جلوگیری شود. پرداخت سازمان ثبت دستی است و سابقه پیش از ثبت در اینجا قابل استنتاج نیست. اقلام تعریف‌شده در خدمت فقط برآوردند تا وقتی فاکتور و پرداخت ثبت شوند.</div>
      <div className="mb-4 flex flex-wrap gap-1 rounded-xl bg-surface p-1 ring-1 ring-line">{items.map(item=><button key={item.key} type="button" onClick={()=>setTab(item.key)} className={clsx('rounded-lg px-3 py-2 text-sm',tab===item.key?'bg-brand-700 text-white':'text-navy-600 hover:bg-surface-3')}>{item.label}</button>)}</div>
      <Card>
        {tab==='summary' && <><h2 className="mb-3 font-bold">صورت تحلیلی بازه</h2><div className="grid gap-3 sm:grid-cols-2"><p>وصول خدمات با مالیات: <b>{rial(totals.service)}</b></p><p>حق‌الزحمه خالص از مالیات: <b>{rial(fee)}</b></p><p>پرداخت سازمان از محل همه منابع ثبت‌شده: <b>{rial(data.organization.recordedPaid)}</b></p><p>مطالبات فعلی خدمات: <b>{rial(summary.receivable)}</b></p><p>مطالبات فعلی سازمانی از مشتری: <b>{rial(summary.externalCostReceivable)}</b></p><p>پرداخت حقوق ثبت‌شده در بازه: <b>{rial(summary.payrollSettled)}</b></p><p>شارژ کیف پول تأییدشده: <b>{rial(data.funding.walletTopups)}</b></p><p>مصرف کیف پول برای فاکتور: <b>{rial(data.funding.walletSpend)}</b></p><p>پرداخت مستقیم فاکتور، بدون کیف پول: <b>{rial(data.funding.directReceipts)}</b></p></div><p className="mt-4 text-sm leading-7 text-navy-500">مطالبات، مانده فعلی فاکتورهای باز است نه محدود به بازه. تفاوت دریافتی سازمانی و پرداخت ثبت‌شده الزاماً بدهی واقعی نیست: پرداخت ممکن است از منابع دیگر، در بازه دیگر یا خارج از ثبت انجام شده باشد.</p></>}
        {tab==='service' && <><h2 className="mb-4 font-bold">خدمات بر اساس مانده پیش از سربار</h2><Breakdown rows={data.byService} heading="خدمت"/><p className="mt-3 text-xs">حداکثر {faNum(data.limits.services)} خدمت نمایش داده می‌شود؛ جمع کل بدون این محدودیت است.</p></>}
        {tab==='category' && <><h2 className="mb-4 font-bold">دسته‌بندی‌ها بر اساس مانده پیش از سربار</h2><Breakdown rows={data.byCategory} heading="دسته"/><p className="mt-3 text-xs">حداکثر {faNum(data.limits.categories)} دسته نمایش داده می‌شود.</p></>}
        {tab==='time' && <><h2 className="mb-4 font-bold">روند ماهانه، روزانه و ساعتی</h2><p className="mb-4 text-xs">ساعت‌ها UTC هستند (ساعت ایران ۳ ساعت و ۳۰ دقیقه جلوتر است). حداکثر ۱۲۰ ماه و ۳۶۶ روز اخیر در بازه نمایش داده می‌شود.</p><h3 className="my-3 font-bold">روند حق‌الزحمه در ۱۲ ماه موجود اخیر</h3><BarChart data={data.monthly.slice(0,12).reverse().map((row:any)=>({label:row.title,value:row.fee}))}/><h3 className="my-3 font-bold">ماه</h3><Breakdown rows={data.monthly} heading="ماه میلادی"/><h3 className="my-3 font-bold">روز</h3><Breakdown rows={data.daily} heading="روز میلادی"/><h3 className="my-3 font-bold">ساعت</h3><Breakdown rows={data.hourlyUtc} heading="ساعت UTC"/></>}
        {['receipts','organization','staff','ledger'].includes(tab) && <>{listLoading && <Loading/>}{listError && <ErrorState message={listError} onRetry={()=>setRefresh(n=>n+1)}/>}
          {tab==='receipts' && <><h2 className="mb-3 font-bold">دریافتی مشتریان</h2><div className="table-wrap"><table className="table"><thead><tr><th>تاریخ ایجاد</th><th>مشتری</th><th>فاکتور / پرونده</th><th>خدمت</th><th>نوع</th><th>مبلغ</th><th>کد پیگیری</th></tr></thead><tbody>{rows.map(r=><tr key={r.id}><td>{faDateTime(r.date)}</td><td>{r.customer}</td><td>{r.invoiceNumber ?? '—'} / {r.trackingCode ?? '—'}</td><td>{r.service ?? 'سایر'}</td><td>{r.purpose==='external_cost'?'سازمانی':'خدمت'}</td><td>{rial(r.amount)}</td><td dir="ltr">{r.reference ?? '—'}</td></tr>)}</tbody></table></div>{pager}</>}
          {tab==='organization' && <><h2 className="mb-3 font-bold">پرداخت‌های ثبت‌شده به سازمان</h2><p className="mb-3 text-sm leading-7">این ارقام اظهار و ثبت اپراتور هستند، نه تأیید بانکی. پرداخت جدید از ردیف فاکتور سازمانی در <Link className="text-accent underline" to={user?.kind==='admin'?'/admin/finance':'/staff/accounting'}>حسابداری</Link> ثبت می‌شود. اصلاح، رکورد برگشتی جداگانه با تاریخ روز ایجاد می‌کند.</p><div className="table-wrap"><table className="table"><thead><tr><th>تاریخ</th><th>فاکتور</th><th>گیرنده</th><th>روش</th><th>مرجع</th><th>مبلغ</th><th>ثبت‌کننده</th><th>وضعیت</th><th /></tr></thead><tbody>{rows.map(r=><tr key={r.id}><td>{faDate(r.date)}</td><td>{r.invoiceNumber}</td><td>{r.recipient}</td><td>{STATUS_LABELS[r.method] ?? r.method}</td><td dir="ltr">{r.reference}</td><td>{rial(r.amount)}</td><td>{r.actor}</td><td>{r.reversalOf?'اصلاح برگشتی':r.reversed?'اصلاح‌شده':'ثبت‌شده'}</td><td>{!r.reversalOf && !r.reversed && can('expenses.create') && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void reverse(r)}>اصلاح ثبت</Button>}</td></tr>)}</tbody></table></div>{pager}</>}
          {tab==='staff' && <><h2 className="mb-3 font-bold">حقوق و سهم کارکنان</h2>{!can('payroll.reports.view') ? <p>برای جزئیات کارکنان مجوز گزارش حقوق لازم است.</p> : <><p className="mb-3 text-sm leading-7">درصد و مبلغ قرارداد، قرارداد فعلی است نه لزوماً قرارداد تاریخی. ستون‌ها صرفاً ثبت‌های تعهد و تسویه در بازه‌اند؛ درصد هر خدمت یا تقسیم بین کارکنان ممکن است متفاوت باشد. این اعداد مانده بدهی فعلی یا حقوق محاسبه‌نشده نیستند.</p><div className="table-wrap"><table className="table"><thead><tr><th>کارمند</th><th>قرارداد فعلی</th><th>نرخ / حقوق ماهانه</th><th>کمیسیون ثبت‌شده</th><th>حقوق ثبت‌شده</th><th>اصلاحات</th><th>تسویه ثبت‌شده</th></tr></thead><tbody>{rows.map(r=><tr key={r.id}><td>{r.name}</td><td>{r.kind==='commission'?'درصدی':r.kind==='monthly'?'ثابت':'نامشخص'}</td><td>{r.kind==='commission'?`${faNum(r.percent)}٪`:r.kind==='monthly'?rial(r.monthlyAmount):'—'}</td><td>{rial(r.commission)}</td><td>{rial(r.salary)}</td><td>{rial(r.adjustments)}</td><td>{rial(r.paid)}</td></tr>)}</tbody></table></div></>}</>}
          {tab==='ledger' && <><h2 className="mb-3 font-bold">دفتر تراکنش</h2><div className="table-wrap"><table className="table"><thead><tr><th>تاریخ</th><th>حساب</th><th>نوع</th><th>مبلغ</th><th>شرح</th></tr></thead><tbody>{rows.map(r=><tr key={r.id}><td>{faDate(r.date)}</td><td dir="ltr">{r.account}</td><td>{r.direction==='debit'?'بدهکار':'بستانکار'}</td><td>{rial(r.amount)}</td><td>{r.description}</td></tr>)}</tbody></table></div>{pager}</>}
          {!listLoading && !listError && rows.length===0 && !(tab==='staff'&&!can('payroll.reports.view')) && <EmptyState title="داده‌ای در این بازه نیست"/>}</>}
      </Card>
    </>}
  </AppShell>;
}
