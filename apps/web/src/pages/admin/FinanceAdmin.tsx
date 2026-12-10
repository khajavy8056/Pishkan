import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Plus, Search, Trash2, Download, Receipt, Wallet, TrendingUp, TrendingDown, CheckCircle2,
  RotateCcw, Ban, FileSpreadsheet, BarChart3,
} from 'lucide-react';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import {
  Button, Card, EmptyState, Field, Input, Loading, Modal, Select, StatCard, StatusBadge,
  Textarea, useToast,
} from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { faDate, faDateTime, faNum, rial, STATUS_LABELS } from '../../lib/format';
import { JalaliDateField } from '../../components/JalaliDateField';

/* --------------------------------- finance -------------------------------- */

export function AdminFinance() {
  const { can, user } = useAuth();
  const { notify } = useToast();
  const [tab, setTab] = useState<'invoices' | 'payments' | 'expenses'>('invoices');
  const [invoices, setInvoices] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [expenseCategories, setExpenseCategories] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [analytics, setAnalytics] = useState<any>(null);
  const [organizationInvoice, setOrganizationInvoice] = useState<any>(null);
  const [organizationBusy, setOrganizationBusy] = useState(false);
  const [organizationForm, setOrganizationForm] = useState({operationKey:'',amount:'',date:'',recipient:'',method:'transfer',reference:'',note:''});
  const pendingOrganization = useRef<Record<string, typeof organizationForm>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [invoiceModal, setInvoiceModal] = useState(false);
  const [expenseModal, setExpenseModal] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [invoiceForm, setInvoiceForm] = useState<any>({ customerId: '', title: '', items: [{ title: '', qty: 1, unitPrice: 0 }], discount: 0, taxPercent: 0, notes: '', issue: true });
  const [expenseForm, setExpenseForm] = useState<any>({ title: '', amount: 0, categoryId: '', spentOn: new Date().toISOString().slice(0, 10), method: 'cash', note: '' });

  const load = () => {
    setLoading(true);
    Promise.all([
      api.list<any>('/api/accounting/invoices', { search: search || undefined, status: status || undefined, pageSize: 50 }),
      api.list<any>('/api/accounting/payments', { pageSize: 50 }),
      api.list<any>('/api/accounting/expenses', { pageSize: 50 }),
      api.list<any>('/api/accounting/expenses/categories'),
      api.get<{ data: any }>('/api/accounting/reports/summary').catch(() => null),
      api.get<{ data: any }>('/api/accounting/reports/analytics').catch(() => null),
    ]).then(([inv, pay, exp, cats, sum, analysis]) => {
      setInvoices(inv.data); setPayments(pay.data); setExpenses(exp.data);
      setExpenseCategories(cats.data); setSummary(sum?.data ?? null); setAnalytics(analysis?.data ?? null);
    }).catch((err) => notify(err instanceof ApiFailure ? err.message : 'خطا', 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [search, status]);

  const ensureCustomers = async () => {
    if (customers.length) return;
    const res = await api.list<any>('/api/customers', { pageSize: 200 });
    setCustomers(res.data);
  };

  const openInvoiceModal = async () => {
    await ensureCustomers();
    setInvoiceModal(true);
  };

  const createInvoice = async () => {
    try {
      await api.post('/api/accounting/invoices', {
        ...invoiceForm,
        items: invoiceForm.items.filter((i: any) => i.title && i.unitPrice >= 0),
        discount: Number(invoiceForm.discount),
        taxPercent: Number(invoiceForm.taxPercent),
      });
      notify('فاکتور صادر شد.', 'success');
      setInvoiceModal(false);
      setInvoiceForm({ customerId: '', title: '', items: [{ title: '', qty: 1, unitPrice: 0 }], discount: 0, taxPercent: 0, notes: '', issue: true });
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const voidInvoice = async (invoice: any) => {
    const reason = window.prompt('دلیل لغو فاکتور:');
    if (!reason) return;
    try {
      await api.post(`/api/accounting/invoices/${invoice.id}/void`, { reason });
      notify('فاکتور لغو شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  // Payments are never confirmed by hand: the gateway callback proves the
  // transaction server-side. Operators can only cancel a stuck pending payment
  // (fully audited) or refund a verified one.
  const cancelPayment = async (payment: any) => {
    const reason = window.prompt('دلیل لغو تراکنش در انتظار:');
    if (!reason) return;
    try {
      await api.post(`/api/payments/admin/${payment.id}/cancel`, { reason });
      notify('تراکنش لغو شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const refundPayment = async (payment: any) => {
    const reason = window.prompt('دلیل بازپرداخت:');
    if (!reason) return;
    try {
      await api.post(`/api/accounting/payments/${payment.id}/refund`, { reason });
      notify('بازپرداخت ثبت شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const createExpense = async () => {
    try {
      await api.post('/api/accounting/expenses', {
        ...expenseForm, amount: Number(expenseForm.amount), categoryId: expenseForm.categoryId || undefined,
      });
      notify('هزینه ثبت شد.', 'success');
      setExpenseModal(false);
      setExpenseForm({ title: '', amount: 0, categoryId: '', spentOn: new Date().toISOString().slice(0, 10), method: 'cash', note: '' });
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const openOrganization = (invoice: any) => {
    setOrganizationForm(pendingOrganization.current[invoice.id] ?? {operationKey:Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join(''),amount:'',date:new Date().toISOString().slice(0,10),recipient:'',method:'transfer',reference:'',note:''});
    setOrganizationInvoice(invoice);
  };
  const recordOrganization = async () => {
    if (organizationBusy || !organizationInvoice) return;
    setOrganizationBusy(true);
    pendingOrganization.current[organizationInvoice.id]=organizationForm;
    try {
      await api.post('/api/accounting/organization-disbursements', {...organizationForm,invoiceId:organizationInvoice.id,amount:Number(organizationForm.amount)});
      delete pendingOrganization.current[organizationInvoice.id];
      notify('ثبت پرداخت سازمان انجام شد؛ انتقال بانکی توسط سامانه تأیید نشده است.', 'success');
      setOrganizationInvoice(null); load();
    } catch (err) { notify(err instanceof ApiFailure && err.status ? err.message : 'نتیجه ثبت مشخص نیست؛ قبل از ثبت مجدد سوابق را بررسی کنید.', 'error'); }
    finally { setOrganizationBusy(false); }
  };

  const exportCsv = (type: 'invoices' | 'payments' | 'expenses') => {
    window.location.href = `/api/accounting/reports/export?type=${type}`;
  };

  return (
    <AppShell variant={user?.kind === 'admin' ? 'admin' : 'staff'}>
      <PageHeader
        title="حسابداری"
        description="فاکتورها، پرداخت‌ها، هزینه‌ها و گزارش‌های مالی دفتر."
        actions={
          <div className="flex gap-2">
            {can('invoices.create') && <Button size="sm" onClick={openInvoiceModal}><Plus className="size-4" /> فاکتور جدید</Button>}
            {can('expenses.create') && <Button size="sm" variant="ghost" onClick={() => setExpenseModal(true)}>ثبت هزینه</Button>}
          </div>
        }
      />

      {summary && analytics ? <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="کل دریافتی بابت فاکتورها" value={rial(analytics.totals.collected)} hint="بدون شارژ کیف پول" tone="emerald" icon={<Wallet className="size-5" />} />
        <StatCard label="حق‌الزحمه دریافتی بدون مالیات" value={rial(analytics.totals.fee)} hint="پیش از هزینه و حقوق" icon={<TrendingUp className="size-5" />} />
        <StatCard label="دریافتی هزینه سازمانی" value={rial(analytics.totals.external)} hint="جزو سود دفتر نیست" tone="amber" icon={<Receipt className="size-5" />} />
        <StatCard label="مانده پس از هزینه و حقوق ثبت‌شده" value={rial(analytics.totals.fee-summary.summary.expenses-summary.summary.payrollAccrued)} hint="برآورد؛ جزئیات و محدودیت‌ها در گزارش" icon={<BarChart3 className="size-5" />} />
      </div>
      <div className="mt-4 rounded-xl bg-amber-50 p-4 text-sm leading-7 text-amber-950">پرداخت‌های ثبت‌شده به سازمان: <b>{rial(analytics.organization.recordedPaid)}</b> · مالیات منتسب به وصول: <b>{rial(analytics.totals.tax)}</b> · مطالبات فعلی: <b>{rial(summary.summary.receivable + summary.summary.externalCostReceivable)}</b><div>پرداخت به سازمان ثبت دستی است، نه تأیید بانکی؛ اطلاعات قدیمی فقط در صورت ثبت نمایش داده می‌شوند.</div>{can('reports.view') && <Link className="font-bold underline" to={user?.kind === 'admin' ? '/admin/reports' : '/staff/reports'}>مشاهده گزارش کامل و سودآوری</Link>}</div>
      </> : <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">خلاصه مالی در دسترس نیست؛ مجوز گزارش یا اتصال را بررسی کنید.</p>}
      <div className="mt-4 flex flex-wrap gap-1 rounded-xl bg-surface p-1 ring-1 ring-line sm:w-fit">
        {[
          { key: 'invoices', label: `فاکتورها (${faNum(invoices.length)})` },
          { key: 'payments', label: `پرداخت‌ها (${faNum(payments.length)})` },
          { key: 'expenses', label: `هزینه‌ها (${faNum(expenses.length)})` },
        ].map((item) => (
          <button key={item.key} onClick={() => setTab(item.key as any)}
            className={clsx('rounded-lg px-4 py-1.5 text-sm transition', tab === item.key ? 'bg-brand-700 text-white' : 'text-navy-600 hover:bg-surface-3')}>
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'invoices' && (
        <>
          <div className="card my-4 flex flex-col gap-2 p-3 sm:flex-row">
            <div className="flex flex-1 items-center gap-2 rounded-xl bg-surface-3 px-3">
              <Search className="size-4 text-navy-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="شماره فاکتور، عنوان یا نام مشتری…" className="w-full bg-transparent py-2 text-sm outline-none" />
            </div>
            <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="وضعیت" className="sm:w-44"
              options={[{ value: '', label: 'همه وضعیت‌ها' }, { value: 'issued', label: 'صادرشده' }, { value: 'partially_paid', label: 'پرداخت جزئی' }, { value: 'paid', label: 'تسویه‌شده' }, { value: 'void', label: 'لغو‌شده' }]} />
            <Button size="sm" variant="ghost" onClick={() => exportCsv('invoices')}><Download className="size-4" /> CSV</Button>
          </div>
          {loading && <Loading />}
          <Card pad={false}>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>شماره</th><th>مشتری</th><th>عنوان</th><th>مبلغ</th><th>پرداخت‌شده</th><th>وضعیت</th><th>تاریخ</th><th /></tr></thead>
                <tbody>
                  {invoices.map((invoice) => (
                    <tr key={invoice.id}>
                      <td className="text-xs font-medium">{invoice.number}</td>
                      <td className="text-xs">{invoice.customerName}</td>
                      <td className="max-w-52 truncate text-xs text-navy-600">{invoice.title}</td>
                      <td className="text-xs">{rial(invoice.total)}</td>
                      <td className="text-xs">{rial(invoice.paidAmount)}</td>
                      <td><StatusBadge status={invoice.status} /></td>
                      <td className="text-[11px] text-navy-500">{faDate(invoice.createdAt)}</td>
                      <td>
                        <div className="flex justify-end gap-1">
                          {invoice.purpose === 'external_cost' && !['draft','void'].includes(invoice.status) && can('expenses.create') && <Button size="sm" variant="ghost" onClick={() => openOrganization(invoice)}>ثبت پرداخت سازمان</Button>}
                          {invoice.remaining > 0 && invoice.status !== 'void' && (
                            <Link to="/admin/wallet" className="text-[11px] text-brand-700 hover:underline">کیف پول مشتری</Link>
                          )}
                          {invoice.status !== 'void' && invoice.status !== 'paid' && can('invoices.cancel') && (
                            <Button size="sm" variant="ghost" onClick={() => voidInvoice(invoice)} aria-label="لغو"><Ban className="size-3.5" /></Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!loading && invoices.length === 0 && <EmptyState title="فاکتوری یافت نشد" />}
          </Card>
        </>
      )}

      {tab === 'payments' && (
        <>
          <div className="my-4 rounded-xl bg-primary-soft/70 p-3 text-xs leading-6 text-navy-700">
            پرداخت مشتری فقط از درگاه آنلاین یا کیف پول انجام می‌شود و تأیید آن با استعلام سمت سرور است؛
            ثبت دستی پرداخت حذف شده است. ردیف‌های نقدی/کارت‌خوان قدیمی فقط برای سابقه نمایش داده می‌شوند.
          </div>
          <div className="my-4 flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => exportCsv('payments')}><Download className="size-4" /> خروجی CSV</Button>
          </div>
          {loading && <Loading />}
          <Card pad={false}>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>تاریخ</th><th>مبلغ</th><th>روش</th><th>وضعیت</th><th>پیگیری</th><th /></tr></thead>
                <tbody>
                  {payments.map((payment) => (
                    <tr key={payment.id}>
                      <td className="text-[11px]">{faDateTime(payment.createdAt)}</td>
                      <td className="text-xs font-medium">{rial(payment.amount)}</td>
                      <td className="text-xs">{STATUS_LABELS[payment.method] ?? payment.method}</td>
                      <td><StatusBadge status={payment.status} /></td>
                      <td dir="ltr" className="text-left text-[11px] text-navy-500">{payment.reference ?? '—'}</td>
                      <td>
                        <div className="flex justify-end gap-1">
                          {payment.status === 'pending' && can('payments.cancel') && (
                            <Button size="sm" variant="ghost" onClick={() => cancelPayment(payment)}><Ban className="size-3.5" /> لغو</Button>
                          )}
                          {payment.status === 'confirmed' && payment.method === 'wallet' && can('payments.cancel') && (
                            <Button size="sm" variant="ghost" onClick={() => refundPayment(payment)}><RotateCcw className="size-3.5" /> بازپرداخت</Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!loading && payments.length === 0 && <EmptyState title="پرداختی ثبت نشده است" />}
          </Card>
        </>
      )}

      {tab === 'expenses' && (
        <>
          <div className="my-4 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => exportCsv('expenses')}><Download className="size-4" /> خروجی CSV</Button>
            {can('expenses.create') && <Button size="sm" onClick={() => setExpenseModal(true)}><Plus className="size-4" /> هزینه جدید</Button>}
          </div>
          {loading && <Loading />}
          <Card pad={false}>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>تاریخ</th><th>عنوان</th><th>دسته</th><th>مبلغ</th><th>روش</th></tr></thead>
                <tbody>
                  {expenses.map((expense) => (
                    <tr key={expense.id}>
                      <td className="text-[11px]">{faDate(expense.spentOn)}</td>
                      <td className="text-xs font-medium">{expense.title}</td>
                      <td className="text-xs text-navy-500">{expense.categoryTitle ?? '—'}</td>
                      <td className="text-xs">{rial(expense.amount)}</td>
                      <td className="text-xs">{STATUS_LABELS[expense.method] ?? expense.method ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!loading && expenses.length === 0 && <EmptyState title="هزینه‌ای ثبت نشده است" description="برای محاسبه سود عملیاتی، هزینه‌های دفتر را ثبت کنید." />}
          </Card>
        </>
      )}

      <Modal open={invoiceModal} onClose={() => setInvoiceModal(false)} title="صدور فاکتور" size="lg"
        footer={<><Button variant="ghost" onClick={() => setInvoiceModal(false)}>انصراف</Button><Button onClick={createInvoice} disabled={!invoiceForm.customerId || !invoiceForm.title}>صدور فاکتور</Button></>}>
        <div className="space-y-3">
          <Field label="مشتری" required>
            <Select value={invoiceForm.customerId} onChange={(e) => setInvoiceForm({ ...invoiceForm, customerId: e.target.value })} placeholder="انتخاب مشتری"
              options={customers.map((c) => ({ value: c.id, label: `${c.fullName} — ${c.mobile}` }))} />
          </Field>
          <Field label="عنوان فاکتور" required><Input value={invoiceForm.title} onChange={(e) => setInvoiceForm({ ...invoiceForm, title: e.target.value })} /></Field>
          <div>
            <p className="label">اقلام</p>
            <div className="space-y-2">
              {invoiceForm.items.map((item: any, index: number) => (
                <div key={index} className="flex gap-2">
                  <Input value={item.title} placeholder="شرح خدمت"
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, items: invoiceForm.items.map((i: any, k: number) => (k === index ? { ...i, title: e.target.value } : i)) })} />
                  <Input type="number" value={item.qty} className="w-20"
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, items: invoiceForm.items.map((i: any, k: number) => (k === index ? { ...i, qty: Number(e.target.value) } : i)) })} />
                  <Input type="number" value={item.unitPrice} className="w-32" placeholder="مبلغ واحد"
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, items: invoiceForm.items.map((i: any, k: number) => (k === index ? { ...i, unitPrice: Number(e.target.value) } : i)) })} />
                  <Button size="sm" variant="ghost" onClick={() => setInvoiceForm({ ...invoiceForm, items: invoiceForm.items.filter((_: any, k: number) => k !== index) })}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => setInvoiceForm({ ...invoiceForm, items: [...invoiceForm.items, { title: '', qty: 1, unitPrice: 0 }] })}>
              <Plus className="size-3.5" /> افزودن قلم
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="تخفیف (ریال)"><Input type="number" value={invoiceForm.discount} onChange={(e) => setInvoiceForm({ ...invoiceForm, discount: Number(e.target.value) })} /></Field>
            <Field label="مالیات (درصد)" hint="در صورت خالی بودن، مقدار پیش‌فرض تنظیمات استفاده می‌شود.">
              <Input type="number" value={invoiceForm.taxPercent} onChange={(e) => setInvoiceForm({ ...invoiceForm, taxPercent: Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="توضیحات"><Textarea value={invoiceForm.notes} onChange={(e) => setInvoiceForm({ ...invoiceForm, notes: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={!!organizationInvoice} onClose={() => {if (!organizationBusy) setOrganizationInvoice(null)}} title="ثبت پرداخت به سازمان"
        footer={<><Button variant="ghost" disabled={organizationBusy} onClick={() => setOrganizationInvoice(null)}>انصراف</Button><Button loading={organizationBusy} onClick={recordOrganization} disabled={!organizationForm.amount || !organizationForm.recipient.trim() || !organizationForm.reference.trim() || !organizationForm.date}>ثبت پرداخت</Button></>}>
        <div className="space-y-3">
          <p className="text-sm leading-7">فاکتور {organizationInvoice?.number} — {organizationInvoice?.title}. فقط پرداختی را ثبت کنید که واقعاً خارج از سامانه انجام شده است. این ثبت انتقال بانکی انجام یا تأیید نمی‌کند و هزینه دفتر محسوب نمی‌شود.</p>
          <Field label="مبلغ پرداخت (ریال)" required><Input type="number" min="1" step="1" value={organizationForm.amount} onChange={e=>setOrganizationForm({...organizationForm,amount:e.target.value})}/></Field>
          {Number(organizationForm.amount)>Number(organizationInvoice?.total ?? 0) && <p role="alert" className="text-sm text-rose-700">مبلغ واردشده از کل فاکتور بیشتر است؛ مرجع و مبلغ را با دقت بررسی کنید.</p>}
          <Field label="نام سازمان یا گیرنده" required><Input value={organizationForm.recipient} onChange={e=>setOrganizationForm({...organizationForm,recipient:e.target.value})}/></Field>
          <JalaliDateField label="تاریخ پرداخت" required value={organizationForm.date} onChange={date=>setOrganizationForm({...organizationForm,date})}/>
          <Field label="روش پرداخت"><Select value={organizationForm.method} onChange={e=>setOrganizationForm({...organizationForm,method:e.target.value})} options={[{value:'transfer',label:'انتقال بانکی'},{value:'online',label:'آنلاین'},{value:'pos',label:'کارت‌خوان'},{value:'cash',label:'نقدی'},{value:'other',label:'سایر'}]}/></Field>
          <Field label="شماره پیگیری یا مرجع پرداخت" required><Input value={organizationForm.reference} onChange={e=>setOrganizationForm({...organizationForm,reference:e.target.value})}/></Field>
          <Field label="توضیح"><Textarea value={organizationForm.note} onChange={e=>setOrganizationForm({...organizationForm,note:e.target.value})}/></Field>
        </div>
      </Modal>

      <Modal open={expenseModal} onClose={() => setExpenseModal(false)} title="ثبت هزینه"
        footer={<><Button variant="ghost" onClick={() => setExpenseModal(false)}>انصراف</Button><Button onClick={createExpense} disabled={!expenseForm.title || Number(expenseForm.amount) <= 0}>ثبت هزینه</Button></>}>
        <div className="space-y-3">
          <Field label="عنوان" required><Input value={expenseForm.title} onChange={(e) => setExpenseForm({ ...expenseForm, title: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="مبلغ (ریال)" required><Input type="number" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: Number(e.target.value) })} /></Field>
            <Field label="دسته">
              <Select value={expenseForm.categoryId} onChange={(e) => setExpenseForm({ ...expenseForm, categoryId: e.target.value })} placeholder="بدون دسته"
                options={expenseCategories.map((c) => ({ value: c.id, label: c.title }))} />
            </Field>
            <Field label="تاریخ"><JalaliDateField value={expenseForm.spentOn} onChange={(e) => setExpenseForm({ ...expenseForm, spentOn: e })} /></Field>
            <Field label="روش پرداخت">
              <Select value={expenseForm.method} onChange={(e) => setExpenseForm({ ...expenseForm, method: e.target.value })}
                options={[{ value: 'cash', label: 'نقدی' }, { value: 'pos', label: 'کارت‌خوان' }, { value: 'transfer', label: 'کارت به کارت' }]} />
            </Field>
          </div>
          <Field label="توضیح"><Textarea value={expenseForm.note} onChange={(e) => setExpenseForm({ ...expenseForm, note: e.target.value })} /></Field>
        </div>
      </Modal>
    </AppShell>
  );
}
