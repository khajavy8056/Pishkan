import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Plus, Search, Trash2, ArrowUp, ArrowDown, Eye, EyeOff, AlertTriangle, Save, FolderPlus,
  ListChecks, FileText, ListOrdered, CircleDollarSign, Settings2, GripVertical, Copy, FileDown, FileUp,
  FileSpreadsheet, HelpCircle, Lock, BookOpen, CalendarClock,
} from 'lucide-react';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import { JalaliDateTimeField } from '../../components/JalaliDateTimeField';
import {
  Badge, Button, Card, EmptyState, ErrorState, Field, Input, Loading, Modal, Pagination, Select, Switch,
  Textarea, useToast,
} from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { faNum, rial, servicePrice } from '../../lib/format';
import { useAuth } from '../../lib/auth';
import { formatDuration, STEP_KIND_LABELS, type FormField, type WorkflowStep, type WorkflowStepKind } from '../../lib/site';
import { FieldPresetPalette, SaveAsPresetButton, type FieldPreset } from '../../components/FieldPresetPalette';

interface DocItem { key: string; title: string; required: boolean; note?: string; documentType?: string }

/* ------------------------------ services list ----------------------------- */

export function AdminServices() {
  const { can } = useAuth();
  const { notify } = useToast();
  const [services, setServices] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [tab, setTab] = useState<'services' | 'categories'>('services');
  const [catModal, setCatModal] = useState<any>(null);
  const [uploadingCatArtwork, setUploadingCatArtwork] = useState(false);
  const [excelBusy, setExcelBusy] = useState<'export' | 'dry-run' | 'apply' | 'full-export' | 'full-dry' | 'full-apply' | null>(null);
  const [importPreview, setImportPreview] = useState<null | { file: File; data: any; full?: boolean }>(null);
  const excelInputRef = useRef<HTMLInputElement>(null);
  const fullExcelInputRef = useRef<HTMLInputElement>(null);
  const [excelGuideOpen, setExcelGuideOpen] = useState(false);
  const [fullExportOpen, setFullExportOpen] = useState(false);
  const [fullSections, setFullSections] = useState<Record<string, boolean>>({
    base: true, pricing: true, policy: true, form: true, documents: true, workflow: true, seo: true, faq: true, guide: true,
  });
  const [fullSectionList, setFullSectionList] = useState<{ key: string; title: string; description: string }[]>([
    { key: 'base', title: 'اطلاعات پایه', description: 'عنوان، اسلاگ، دسته، خلاصه، توضیح، تصویر، آیکون، برچسب‌ها' },
    { key: 'pricing', title: 'قیمت و زمان', description: 'قیمت پایه، تخفیف، مدت انجام و تنظیمات فوری' },
    { key: 'policy', title: 'تنظیمات و خط‌مشی', description: 'پوشش و شهرها، روش پرداخت، اعلان تماس، هزینه‌های سازمانی، درخواست کد تأییدِ حین انجام، انتشار و پذیرش' },
    { key: 'form', title: 'فیلدهای فرم', description: 'فیلدهای فرم درخواست؛ هر ردیف یک فیلد' },
    { key: 'documents', title: 'مدارک لازم', description: 'مدارک موردنیاز؛ هر ردیف یک مدرک' },
    { key: 'workflow', title: 'گردش کار', description: 'مراحل انجام کار؛ هر ردیف یک مرحله' },
    { key: 'seo', title: 'سئو و متادیتا', description: 'عنوان و توضیح متا، کلیدواژه‌ها، H1 و خلاصهٔ هوش مصنوعی' },
    { key: 'faq', title: 'پرسش‌های متداول', description: 'پرسش و پاسخ‌های متداول؛ هر ردیف یک پرسش' },
    { key: 'guide', title: 'راهنمای خدمت', description: 'راهنمای مشتری: معرفی، شرایط، آمادگی، مراحل، نکته‌ها و هشدارها' },
  ]);

  useEffect(() => {
    if (!fullExportOpen) return;
    api.get<{ data: { key: string; title: string; description: string }[] }>('/api/catalog/admin/services/full-export/sections')
      .then((res) => { if (res.data?.length) setFullSectionList(res.data); })
      .catch(() => undefined);
  }, [fullExportOpen]);

  const downloadFullExcel = async () => {
    const chosen = fullSectionList.map((section) => section.key).filter((key) => fullSections[key]);
    if (!chosen.length) {
      notify('حداقل یک بخش را برای خروجی انتخاب کنید.', 'error');
      return;
    }
    setExcelBusy('full-export');
    try {
      const blob = await api.get<Blob>(`/api/catalog/admin/services/full-export?sections=${encodeURIComponent(chosen.join(','))}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pishkan-services-full-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      setFullExportOpen(false);
      notify(`خروجی کامل ${faNum(chosen.length)} بخش آماده شد.`, 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ساخت فایل اکسل کامل ناموفق بود.', 'error');
    } finally { setExcelBusy(null); }
  };

  const pickFullExcel = async (file: File | undefined) => {
    if (!file) return;
    setExcelBusy('full-dry');
    try {
      const res = await api.upload<{ data: any }>('/api/catalog/admin/services/full-import', file);
      setImportPreview({ file, data: res.data, full: true });
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'فایل اکسل کامل خوانده نشد.', 'error');
    } finally { setExcelBusy(null); }
  };

  const applyFullImport = async () => {
    if (!importPreview) return;
    setExcelBusy('full-apply');
    try {
      const res = await api.upload<{ data: { applied: number; created: number } }>('/api/catalog/admin/services/full-import?mode=apply', importPreview.file);
      setImportPreview(null);
      notify(`اعمال شد: ${faNum(res.data.applied)} خدمت به‌روزرسانی و ${faNum(res.data.created)} خدمت تازه ساخته شد.`, 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'اعمال تغییرات ناموفق بود؛ هیچ تغییری ذخیره نشد.', 'error');
    } finally { setExcelBusy(null); }
  };

  const downloadExcel = async () => {
    setExcelBusy('export');
    try {
      const blob = await api.get<Blob>('/api/catalog/admin/services/export');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pishkan-services-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ساخت فایل اکسل ناموفق بود.', 'error');
    } finally { setExcelBusy(null); }
  };

  const pickExcel = async (file: File | undefined) => {
    if (!file) return;
    setExcelBusy('dry-run');
    try {
      const res = await api.upload<{ data: any }>('/api/catalog/admin/services/import', file);
      setImportPreview({ file, data: res.data });
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'فایل اکسل خوانده نشد.', 'error');
    } finally { setExcelBusy(null); }
  };

  const applyExcelImport = async () => {
    if (!importPreview) return;
    setExcelBusy('apply');
    try {
      const res = await api.upload<{ data: { applied: number } }>('/api/catalog/admin/services/import?mode=apply', importPreview.file);
      setImportPreview(null);
      notify(`${faNum(res.data.applied)} خدمت به‌روز شد؛ نسخه پشتیبان پیش از ورود ساخته شد.`, 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'اعمال تغییرات ناموفق بود؛ هیچ تغییری ذخیره نشد.', 'error');
    } finally { setExcelBusy(null); }
  };

  const uploadCategoryArtwork = async (file: File, field: 'image' | 'icon') => {
    setUploadingCatArtwork(true);
    try {
      const result = await api.upload<{ data: { url: string; isPublic: boolean } }>('/api/files/upload', file, { purpose: 'service', public: true });
      if (!result.data.isPublic || !result.data.url) throw new Error('تصویر عمومی ذخیره نشد.');
      setCatModal((prev: any) => (prev ? { ...prev, [field]: result.data.url } : prev));
      notify('تصویر دسته بارگذاری شد؛ برای ثبت نهایی ذخیره کنید.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'بارگذاری تصویر ناموفق بود.', 'error');
    } finally {
      setUploadingCatArtwork(false);
    }
  };

  const load = () => {
    setLoading(true);
    Promise.all([
      api.list<any>('/api/catalog/admin/services', { search: search || undefined, categoryId: category || undefined, page, pageSize: 30 }),
      api.list<any>('/api/catalog/admin/categories'),
    ]).then(([svc, cat]) => { setServices(svc.data); setTotal(svc.total); setCategories(cat.data); })
      .catch((err) => notify(err instanceof ApiFailure ? err.message : 'خطا', 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [search, category, page]);
  // A new filter starts at page 1: keeping page 3 would show an empty slice.
  useEffect(() => { setPage(1); }, [search, category]);

  const toggle = async (service: any, field: 'isPublished' | 'acceptingRequests') => {
    try {
      await api.patch(`/api/catalog/services/${service.id}`, { [field]: !service[field] });
      notify(field === 'isPublished'
        ? (service.isPublished ? 'خدمت از کاتالوگ عمومی پنهان شد.' : 'خدمت در کاتالوگ عمومی نمایش داده می‌شود.')
        : (service.acceptingRequests ? 'پذیرش درخواست متوقف شد.' : 'پذیرش درخواست فعال شد.'), 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const markReviewed = async (service: any) => {
    try {
      await api.patch(`/api/catalog/services/${service.id}`, { needsReview: false });
      notify(`«${service.title}» بازبینی شد.`, 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const archive = async (service: any) => {
    if (!window.confirm(`خدمت «${service.title}» آرشیو شود؟ پرونده‌های موجود دست‌نخورده می‌مانند.`)) return;
    try {
      await api.delete(`/api/catalog/services/${service.id}`);
      notify('خدمت آرشیو شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const saveCategory = async () => {
    if (!catModal) return;
    try {
      const payload = {
        title: catModal.title, description: catModal.description ?? '',
        icon: catModal.icon ?? '', color: catModal.color ?? '', image: catModal.image ?? '',
        sortOrder: Number(catModal.sortOrder ?? 0),
      };
      if (catModal.id) await api.patch(`/api/catalog/categories/${catModal.id}`, { ...payload, isActive: Boolean(catModal.isActive) });
      else await api.post('/api/catalog/categories', payload);
      notify('دسته ذخیره شد.', 'success');
      setCatModal(null);
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  return (
    <AppShell variant="admin">
      <PageHeader
        title="خدمات و دسته‌ها"
        description="مدیریت کاتالوگ خدمات، فرم‌های پویا، مدارک، گردش کار و وضعیت پذیرش."
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {can('services.create') && <Link to="/admin/services/new" className="btn-primary btn-sm"><Plus className="size-4" /> خدمت جدید</Link>}
          </div>
        )}
      />

      <div className="mb-4 flex gap-1 rounded-xl bg-surface p-1 ring-1 ring-line sm:w-fit">
        {[{ key: 'services', label: 'خدمات' }, { key: 'categories', label: 'دسته‌بندی‌ها' }].map((item) => (
          <button key={item.key} onClick={() => setTab(item.key as any)}
            className={clsx('rounded-lg px-4 py-1.5 text-sm transition', tab === item.key ? 'bg-brand-700 text-white' : 'text-navy-600 hover:bg-surface-3')}>
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'services' && (
        <>
          <section aria-label="ورود و خروج اکسل" className="card mb-4 flex flex-col gap-3 border-brand-200 bg-brand-50/40 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:p-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="size-5 shrink-0 text-accent" />
                <h2 className="text-sm font-semibold text-navy-900">ورود و خروج اکسل قیمت و زمان خدمات</h2>
              </div>
              <p className="mt-1 text-xs leading-6 text-navy-700">
                همهٔ خدمت‌ها را با قیمت پایه، تخفیف، مدت انجام و تنظیمات فوری در یک فایل دریافت کنید؛ فقط ستون‌های
                <span className="font-semibold"> زرد </span>را ویرایش کنید، بعد فایل را بارگذاری کنید — تغییرها اول «پیش‌نمایش» می‌شود و با تأیید شما، همه‌ویک‌جا اعمال می‌شود.
              </p>
              <p className="mt-1 text-[11px] text-navy-500">
                سلول خالی یعنی «بدون تغییر» • اگر حتی یک ردیف خطا داشته باشد هیچ چیزی تغییر نمی‌کند • پیش از اعمال، یک نسخه پشتیبان خودکار ساخته می‌شود.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {can('services.edit') ? (<>
                <Button size="sm" onClick={downloadExcel} loading={excelBusy === 'export'} title="دانلود اکسل همه خدمات (فقط قیمت، مدت و فوری)">
                  <FileDown className="size-4" /> خروجی اکسل
                </Button>
                <Button size="sm" variant="soft" onClick={() => excelInputRef.current?.click()} loading={excelBusy === 'dry-run'} title="بارگذاری اکسل ویرایش‌شده و پیش‌نمایش تغییرات">
                  <FileUp className="size-4" /> ورودی اکسل
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setExcelGuideOpen(true)} title="راهنمای گام‌به‌گام">
                  <HelpCircle className="size-4" /> راهنما
                </Button>
                <Button size="sm" variant="soft" onClick={() => setFullExportOpen(true)} title="خروجی/ورودی کامل همهٔ بخش‌های خدمت">
                  <FileSpreadsheet className="size-4" /> خروجی/ورودی کامل
                </Button>
                <Button size="sm" variant="ghost" onClick={() => fullExcelInputRef.current?.click()} loading={excelBusy === 'full-dry'} title="بارگذاری فایل کامل (تشخیص خودکار بخش‌ها)">
                  <FileUp className="size-4" /> ورودی کامل
                </Button>
                <input ref={excelInputRef} type="file" accept=".xlsx" className="hidden" aria-hidden="true" tabIndex={-1}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void pickExcel(f); }} />
                <input ref={fullExcelInputRef} type="file" accept=".xlsx" className="hidden" aria-hidden="true" tabIndex={-1}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void pickFullExcel(f); }} />
              </>) : (
                <span className="flex max-w-56 items-start gap-2 text-[11px] leading-5 text-navy-500">
                  <Lock className="mt-0.5 size-4 shrink-0" /> برای ورود و خروج اکسل به مجوز «خدمات — ویرایش» نیاز دارید؛ مدیر کل یا مدیر داخلی آن را دارد.
                </span>
              )}
            </div>
          </section>

          <div className="card mb-4 flex flex-col gap-2 p-3 sm:flex-row">
            <div className="flex flex-1 items-center gap-2 rounded-xl bg-surface-3 px-3">
              <Search className="size-4 text-navy-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="جست‌وجوی خدمت…" className="w-full bg-transparent py-2 text-sm outline-none" />
            </div>
            <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="دسته"
              options={[{ value: '', label: 'همه دسته‌ها' }, ...categories.map((c) => ({ value: c.id, label: c.title }))]} className="sm:w-56" />
          </div>

          {loading && <Loading />}
          {!loading && services.length === 0 && <EmptyState title="خدمتی یافت نشد" />}

          <div className="space-y-2">
            {services.map((service) => (
              <Card key={service.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/admin/services/${service.id}`} className="font-medium text-navy-900 hover:text-accent">{service.title}</Link>
                      {!service.isPublished && <Badge tone="default">پنهان از کاتالوگ</Badge>}
                      {service.isPublished && !service.acceptingRequests && <Badge tone="warning">پذیرش متوقف</Badge>}
                      {service.needsReview && <Badge tone="warning">نیازمند بازبینی</Badge>}
                      {service.isCustom && <Badge tone="info">اختصاصی</Badge>}
                    </div>
                    <p className="mt-1 text-[11px] text-navy-500">
                      {service.categoryTitle ?? 'بدون دسته'} • {servicePrice(service.finalFee)}
                      {service.discountPercent > 0 ? ` (${faNum(service.discountPercent)}٪ تخفیف)` : ''} • {formatDuration(service.estimatedMinutes, service.estimatedDays)}
                      • {faNum(service.form.length)} فیلد فرم • {faNum(service.documents.length)} مدرک
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <Button size="sm" variant="ghost" onClick={() => toggle(service, 'isPublished')} title="نمایش در کاتالوگ">
                      {service.isPublished ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                    </Button>
                    <Button size="sm" variant={service.acceptingRequests ? 'ghost' : 'primary'} onClick={() => toggle(service, 'acceptingRequests')}>
                      {service.acceptingRequests ? 'توقف پذیرش' : 'فعال‌سازی پذیرش'}
                    </Button>
                    {service.needsReview && can('services.edit') && (
                      <Button size="sm" variant="soft" onClick={() => markReviewed(service)} title="هزینه و شرایط این خدمت را بررسی کردم">
                        بازبینی شد
                      </Button>
                    )}
                    <Link to={`/admin/services/${service.id}`} className="btn-ghost btn-sm"><Settings2 className="size-4" /> ویرایش</Link>
                    {can('services.delete') && (
                      <Button size="sm" variant="danger" onClick={() => archive(service)} aria-label="آرشیو"><Trash2 className="size-4" /></Button>
                    )}
                  </div>
                </div>
              </Card>
            ))}
          </div>
          <Pagination page={page} pageSize={30} total={total} onChange={setPage} />
        </>
      )}

      {tab === 'categories' && (
        <>
          <div className="mb-3 flex justify-end">
            <Button size="sm" onClick={() => setCatModal({ title: '', slug: '', description: '', icon: '', sortOrder: categories.length + 1, isActive: true })}>
              <FolderPlus className="size-4" /> دسته جدید
            </Button>
          </div>
          {loading && <Loading />}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {categories.map((cat) => (
              <Card key={cat.id}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-navy-900">{cat.title}</p>
                    <p className="mt-0.5 text-[11px] text-navy-500">{cat.description}</p>
                    <p className="mt-1 text-[10px] text-navy-400">{faNum(cat.serviceCount ?? 0)} خدمت • شناسه {cat.slug}</p>
                  </div>
                  <Badge tone={cat.isActive ? 'success' : 'default'}>{cat.isActive ? 'فعال' : 'غیرفعال'}</Badge>
                </div>
                <Button size="sm" variant="ghost" className="mt-3 w-full" onClick={() => setCatModal(cat)}>ویرایش دسته</Button>
              </Card>
            ))}
          </div>
        </>
      )}

      <Modal open={Boolean(importPreview)} onClose={() => setImportPreview(null)} size="lg"
        title={importPreview?.full ? 'گزارش پیش‌نمایش ورود کامل اکسل خدمات' : 'گزارش پیش‌نمایش ورود اکسل'}
        footer={importPreview ? (<>
          <Button variant="ghost" onClick={() => setImportPreview(null)}>بستن</Button>
          {importPreview.full
            ? (importPreview.data.errors?.length ?? 0) === 0 && ((importPreview.data.changed ?? 0) > 0 || (importPreview.data.created ?? 0) > 0) && (
              <Button onClick={applyFullImport} loading={excelBusy === 'full-apply'}>
                اعمال {faNum((importPreview.data.changed ?? 0) + (importPreview.data.created ?? 0))} مورد
              </Button>
            )
            : (importPreview.data.errors?.length ?? 0) === 0 && (importPreview.data.changed ?? 0) > 0 && (
              <Button onClick={applyExcelImport} loading={excelBusy === 'apply'}>
                اعمال {faNum(importPreview.data.changed)} تغییر
              </Button>
            )}
        </>) : undefined}>
        {importPreview && (importPreview.full
          ? <FullImportPreview preview={importPreview.data} />
          : <ImportExcelPreview preview={importPreview.data} />)}
      </Modal>

      <Modal open={fullExportOpen} onClose={() => setFullExportOpen(false)} size="lg"
        title="خروجی کامل خدمات — انتخاب بخش‌ها"
        footer={<>
          <Button variant="ghost" onClick={() => setFullExportOpen(false)}>بستن</Button>
          <Button onClick={downloadFullExcel} loading={excelBusy === 'full-export'}>
            <FileDown className="size-4" /> دانلود فایل ({faNum(fullSectionList.filter((s) => fullSections[s.key]).length)} بخش)
          </Button>
        </>}>
        <p className="mb-3 text-xs leading-6 text-navy-600">
          تیک هر بخشی که می‌خواهید در فایل باشد را بزنید؛ هر بخش یک برگهٔ جدا در فایل اکسل می‌شود. فایل خروجی را ویرایش
          کنید و از «ورودی کامل» بارگذاری کنید — ورودی بخش‌ها را خودکار تشخیص می‌دهد و می‌تواند خدمت تازه هم بسازد.
        </p>
        <div className="mb-3 flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setFullSections(Object.fromEntries(fullSectionList.map((s) => [s.key, true])))}>انتخاب همه</Button>
          <Button size="sm" variant="ghost" onClick={() => setFullSections({})}>هیچ‌کدام</Button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {fullSectionList.map((section) => (
            <label key={section.key} className={clsx('flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-right',
              fullSections[section.key] ? 'border-brand-300 bg-brand-50/50' : 'border-line')}>
              <input type="checkbox" className="mt-1" checked={Boolean(fullSections[section.key])}
                onChange={(e) => setFullSections((prev) => ({ ...prev, [section.key]: e.target.checked }))} />
              <span>
                <span className="block text-sm font-medium text-navy-900">{section.title}</span>
                <span className="mt-0.5 block text-[11px] leading-5 text-navy-500">{section.description}</span>
              </span>
            </label>
          ))}
        </div>
      </Modal>

      <Modal open={excelGuideOpen} onClose={() => setExcelGuideOpen(false)} size="lg" title="راهنمای گام‌به‌گام اکسل خدمات"
        footer={<Button onClick={() => setExcelGuideOpen(false)}>متوجه شدم</Button>}>
        <ol className="list-decimal space-y-2 pe-5 text-sm leading-7 text-navy-800">
          <li>با دکمهٔ <span className="font-semibold">«خروجی اکسل»</span> فایل را دریافت کنید. فایل دو ورق دارد: «خدمات» و «راهنما» که ستون‌هایش با رنگ مشخص است.</li>
          <li>فقط ستون‌های <span className="font-semibold">زرد</span> قابل ویرایش‌اند: قیمت پایه، تخفیف، مدت انجام و تنظیمات فوری (فعال‌سازی، درصد، مدت، ظرفیت).</li>
          <li>ستون «اسلاگ» کلید شناسایی هر خدمت است؛ آن را تغییر ندهید. اگر اسلاگی در فایل باشد که در کاتالوگ نیست، آن ردیف خطا می‌گیرد و کل ورود لغو می‌شود.</li>
          <li>سلول خالی یعنی «بدون تغییر» همان مقدار. برای صفر کردن یک عدد، خودِ ۰ را بنویسید.</li>
          <li>قیمت پایه به ریال است. تخفیف و افزایش فوری درصد (۰ تا ۱۰۰) هستند. مدت انجام و مدت فوری به دقیقه (۱۴۴۰ دقیقه = یک روز).</li>
          <li>حالت فوری را با «بله» یا «خیر» بنویسید؛ می‌توانید ۱ و ۰ هم بنویسید. عددها با ارقام فارسی هم پذیرفته می‌شوند.</li>
          <li>ستون «مبلغ نهایی» فرمولی است؛ خوانده نمی‌شود و فقط برای نمایش شماست.</li>
          <li>فایل را ذخیره و با دکمهٔ <span className="font-semibold">«ورودی اکسل»</span> بارگذاری کنید؛ ابتدا گزارش «پیش‌نمایش» را می‌بینید.</li>
          <li>اگر حتی یک ردیف خطا داشته باشد، دکمهٔ «اعمال» فعال نمی‌شود و هیچ چیزی تغییر نمی‌کند.</li>
          <li>با تأیید، همهٔ تغییرها همه‌ویک‌جا اعمال می‌شود و یک نسخه پشتیبان خودکار پیش از اعمال ساخته می‌شود. فرم‌ها، مدارک، گردش کار، دسته‌بندی و انتشار خدمت‌ها از این فایل تغییر نمی‌کنند.</li>
        </ol>
        <p className="mt-3 rounded-xl bg-surface-3 px-3 py-2 text-xs leading-6 text-navy-600">
          اگر دکمه‌های اکسل را در این صفحه نمی‌بینید، حسابتان مجوز «خدمات — ویرایش» ندارد. مدیر کل یا مدیر داخلی این مجوز را دارند و می‌توانند از منوی «نقش‌ها و مجوزها» آن را بدهند.
        </p>
      </Modal>

      <Modal open={Boolean(catModal)} onClose={() => setCatModal(null)} title={catModal?.id ? 'ویرایش دسته' : 'دسته جدید'}
        footer={<><Button variant="ghost" onClick={() => setCatModal(null)}>انصراف</Button><Button onClick={saveCategory}>ذخیره</Button></>}>
        {catModal && (
          <div className="space-y-3">
            <Field label="عنوان" required><Input value={catModal.title} onChange={(e) => setCatModal({ ...catModal, title: e.target.value })} /></Field>
            <Field label="شناسه (slug)" hint="حروف لاتین، برای نشانی صفحه استفاده می‌شود."><Input value={catModal.slug} onChange={(e) => setCatModal({ ...catModal, slug: e.target.value })} dir="ltr" className="text-left" /></Field>
            <Field label="توضیح"><Textarea value={catModal.description ?? ''} onChange={(e) => setCatModal({ ...catModal, description: e.target.value })} /></Field>
            <Field label="تصویر پس‌زمینه دسته" hint="در وب‌سایت و اپلیکیشن نمایش داده می‌شود؛ تصویر بارگذاری کنید یا نشانی وارد کنید.">
              <Input value={catModal.image ?? ''} onChange={(e) => setCatModal({ ...catModal, image: e.target.value })} dir="ltr" className="text-left" />
              <input type="file" accept="image/*" disabled={uploadingCatArtwork} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadCategoryArtwork(f, 'image'); e.target.value = ''; }} className="mt-2 block w-full text-xs" aria-label="بارگذاری تصویر دسته" />
              {catModal.image && /^(\/(uploads|images)\/|https?:\/\/)/.test(catModal.image) && (
                <img src={catModal.image} alt="پیش‌نمایش تصویر دسته" className="mt-2 h-20 rounded-xl object-cover" />
              )}
            </Field>
            <Field label="تصویر آیکون دسته" hint="تصویر آیکون در نوار دسته‌بندی‌های صفحه اصلی و اپ نمایش داده می‌شود.">
              <Input value={catModal.icon ?? ''} onChange={(e) => setCatModal({ ...catModal, icon: e.target.value })} dir="ltr" className="text-left" />
              <input type="file" accept="image/*" disabled={uploadingCatArtwork} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadCategoryArtwork(f, 'icon'); e.target.value = ''; }} className="mt-2 block w-full text-xs" aria-label="بارگذاری آیکون دسته" />
              {catModal.icon && /^(\/(uploads|images)\/|https?:\/\/)/.test(catModal.icon) && (
                <img src={catModal.icon} alt="پیش‌نمایش آیکون دسته" className="mt-2 size-14 rounded-xl object-cover" />
              )}
            </Field>
            <Field label="رنگ دسته" hint="برای نمونه #2563EB"><Input value={catModal.color ?? ''} onChange={(e) => setCatModal({ ...catModal, color: e.target.value })} dir="ltr" className="text-left" /></Field>
            <Field label="ترتیب نمایش"><Input type="number" value={catModal.sortOrder ?? 0} onChange={(e) => setCatModal({ ...catModal, sortOrder: Number(e.target.value) })} /></Field>
            <Switch checked={Boolean(catModal.isActive)} onChange={(v) => setCatModal({ ...catModal, isActive: v })} label="دسته فعال است" />
          </div>
        )}
      </Modal>
    </AppShell>
  );
}

/* ----------------------------- service editor ----------------------------- */

const FIELD_TYPES = [
  { value: 'text', label: 'متن' },
  { value: 'tel', label: 'تلفن/موبایل' },
  { value: 'number', label: 'عدد' },
  { value: 'national_id', label: 'کد ملی' },
  { value: 'postal_code', label: 'کد پستی' },
  { value: 'iban', label: 'شماره شبا' },
  { value: 'money', label: 'مبلغ' },
  { value: 'date', label: 'تاریخ' },
  { value: 'textarea', label: 'متن بلند' },
  { value: 'select', label: 'لیست انتخابی' },
  { value: 'radio', label: 'انتخاب تک‌گزینه‌ای' },
  { value: 'checkbox', label: 'تیک تأیید' },
  { value: 'file', label: 'فایل' },
];

const emptySeo = {
  metaTitle: '',
  metaDescription: '',
  keywords: [] as string[],
  focusKeyword: '',
  h1Title: '',
  canonicalUrl: '',
  robotsIndex: true,
  robotsFollow: true,
  ogTitle: '',
  ogDescription: '',
  ogImage: '',
  twitterCard: 'summary_large_image' as 'summary' | 'summary_large_image',
  aiSummary: '',
  faq: [] as { question: string; answer: string }[],
};

const emptyGuide = {
  intro: '',
  whoCanApply: [] as string[],
  prepare: [] as string[],
  steps: [] as { title: string; description?: string }[],
  tips: [] as string[],
  warnings: [] as string[],
  durationNote: '',
  costNote: '',
};

const emptyService = {
  title: '', slug: '', categoryId: '', summary: '', description: '', icon: '', image: null as string | null,
  coverage:'nationwide',cityIds:[] as string[],urgentEnabled:true,urgentPercent:30,urgentMinutes:15,urgentDays:1,urgentCapacity:5,
  baseFee: 0, discountPercent: 0, estimatedMinutes: 60, estimatedDays: 1, paymentMethods: ['online', 'wallet'] as string[],
  tags: [] as string[], contactNotice: '', isPublished: true, acceptingRequests: true, needsReview: true, sortOrder: 100,
  requiresVerificationCode: false,
  form: [] as FormField[], documents: [] as DocItem[], workflow: [] as WorkflowStep[],
  seo: { ...emptySeo },
  guide: { ...emptyGuide },
};

const emptyTimedService = { title: '', shortDescription: '', description: '', startsAt: '', endsAt: '', order: 1, priority: 100, showWeb: true, showApp: true, showBeforeStart: true, showAfterEnd: true, enabled: true, image: '', icon: '', webImageUrl: '', appImageUrl: '', app3dImageUrl: '', sourceUrl: '', sourceTitle: '', verificationStatus: 'unverified', isTestData: true, actionLabel: 'ثبت درخواست', statusText: '', timerFormat: 'days_hours_minutes_seconds', appearance: { activeColor: '#00d9ff', scheduledColor: '#a855f7', endedColor: '#94a3b8', lightBackground: '#edfbff', darkBackground: '#07152b', circleSize: 94, ringWidth: 6 } };
const localDateTime = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '00';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
};
const tehranIso = (value: string) => new Date(`${value}:00+03:30`).toISOString();

export function AdminServiceEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { notify } = useToast();
  const isNew = !id || id === 'new';
  const [service, setService] = useState<any>(emptyService);
  const [timedEnabled, setTimedEnabled] = useState(false);
  const [timedRecord, setTimedRecord] = useState(false);
  const [timed, setTimed] = useState<any>({ ...emptyTimedService });
  const [categories, setCategories] = useState<any[]>([]);
  const [cities,setCities]=useState<any[]>([]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [uploadingArtwork, setUploadingArtwork] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'general' | 'form' | 'documents' | 'workflow' | 'pricing' | 'seo' | 'guide' | 'timed'>('general');

  useEffect(() => {
    api.list<any>('/api/catalog/admin/categories').then((res) => setCategories(res.data)).catch(() => undefined);
    api.get<{data:any[]}>('/api/public/cities').then(r=>setCities(r.data)).catch(()=>notify('دریافت شهرها ناموفق بود','error'));
    if (isNew) return;
    api.get<{ data: any[] }>('/api/catalog/admin/timed-services').then((res) => {
      const item = res.data.find((entry: any) => entry.serviceId === id);
      if (item) {
        setTimedRecord(true);
        setTimedEnabled(!item.archived);
        setTimed({ ...emptyTimedService, ...item, startsAt: localDateTime(item.startsAt), endsAt: localDateTime(item.endsAt), appearance: { ...emptyTimedService.appearance, ...(item.appearance ?? {}) } });
      }
    }).catch(() => undefined);
    api.get<{ data: any }>(`/api/catalog/admin/services/${id}`)
      .then((res) => setService({
        ...emptyService, ...res.data,
        seo: { ...emptySeo, ...(res.data?.seo ?? {}) },
        guide: { ...emptyGuide, ...(res.data?.guide ?? {}) },
        estimatedMinutes: Number(res.data.estimatedMinutes ?? Number(res.data.estimatedDays ?? 3) * 1440),
        urgentMinutes: Number(res.data.urgentMinutes ?? Number(res.data.urgentDays ?? 1) * 1440),
      }))
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خدمت یافت نشد'))
      .finally(() => setLoading(false));
  }, [id]);

  const set = (patch: Record<string, any>) => setService((prev: any) => ({ ...prev, ...patch }));

  const uploadArtwork = async (file: File, field: 'icon' | 'image') => {
    setUploadingArtwork(true);
    try {
      const result = await api.upload<{data:{url:string;isPublic:boolean}}>('/api/files/upload', file, {purpose:'service', public:true});
      if (!result.data.isPublic || !result.data.url) throw new Error('تصویر عمومی ذخیره نشد.');
      set({[field]: result.data.url});
      notify('تصویر بارگذاری شد؛ برای ثبت نهایی خدمت را ذخیره کنید.', 'success');
    } catch (err) { notify(err instanceof Error ? err.message : 'بارگذاری تصویر ناموفق بود.', 'error'); }
    finally { setUploadingArtwork(false); }
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const payload = { ...service };
      delete payload.stats;
      delete payload.categoryTitle;
      delete payload.categorySlug;
      delete payload.createdAt;
      delete payload.updatedAt;
      delete payload.id;
      delete payload.estimatedDays;
      delete payload.urgentDays;
      delete payload.finalFee;
      delete payload.isCustom;
      delete payload.ownerCustomerId;
      if (timedEnabled && (!timed.startsAt || !timed.endsAt || new Date(tehranIso(timed.startsAt)) >= new Date(tehranIso(timed.endsAt)))) {
        throw new Error('برای خدمت زمان‌دار، تاریخ شروع و پایان معتبر را وارد کنید.');
      }
      let serviceId = id ?? '';
      if (isNew) {
        // Let the API estimate expert effort from the number of fields, documents and workflow steps.
        delete payload.estimatedMinutes;
        delete payload.urgentMinutes;
        const res = await api.post<{ data: any }>('/api/catalog/services', payload);
        serviceId = res.data.id;
      } else {
        await api.patch(`/api/catalog/services/${id}`, payload);
      }
      if (timedEnabled) {
        await api.put(`/api/catalog/admin/timed-services/${serviceId}`, {
          ...timed, startsAt: tehranIso(timed.startsAt), endsAt: tehranIso(timed.endsAt),
          image: timed.image || null, icon: timed.icon || null,
        });
        setTimedRecord(true);
      } else if (!isNew && timedRecord) {
        await api.delete(`/api/catalog/admin/timed-services/${serviceId}`);
        setTimedRecord(false);
      }
      if (isNew) {
        notify(timedEnabled ? 'خدمت و زمان‌بندی آن ایجاد شد.' : 'خدمت ایجاد شد.', 'success');
        navigate(`/admin/services/${serviceId}`, { replace: true });
      } else {
        notify('تغییرات ذخیره شد.', 'success');
      }
    } catch (err) {
      const message = err instanceof ApiFailure ? err.message : 'خطا در ذخیره';
      setError(message);
      notify(message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const addField = () => {
    const index = service.form.length + 1;
    set({ form: [...service.form, { key: `field_${index}`, label: '', type: 'text', required: false, placeholder: '', help: '' } as FormField] });
  };
  /**
   * A palette click inserts the preset's own object — label, type, required,
   * help, cap and all — and leaves it editable. Duplicate keys are refused by the
   * service schema (`کلید فیلد تکراری است`), and a form with two `national_id`
   * fields would write one value over the other on submit, so the palette marks
   * those chips disabled instead of letting the click through.
   */
  const addPresetField = (preset: FieldPreset) => {
    if (service.form.some((f: FormField) => f.key === preset.key)) {
      notify('این فیلد از قبل در همین فرم تعریف شده است.', 'info');
      return;
    }
    set({ form: [...service.form, { ...preset.field } as FormField] });
    notify(`«${preset.label}» با استاندارد سامانه اضافه شد.`, 'success');
  };
  const updateField = (index: number, patch: Partial<FormField>) =>
    set({ form: service.form.map((f: FormField, i: number) => (i === index ? { ...f, ...patch } : f)) });
  const moveField = (index: number, dir: -1 | 1) => {
    const next = [...service.form];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    set({ form: next });
  };

  const addDoc = () => {
    const used = new Set<string>(service.documents.map((doc: DocItem) => doc.key));
    let index = 1;
    while (used.has(`document_${index}`)) index += 1;
    set({ documents: [...service.documents, { key: `document_${index}`, title: '', required: true }] });
  };
  const updateDoc = (index: number, patch: Partial<DocItem>) =>
    set({ documents: service.documents.map((d: DocItem, i: number) => (i === index ? { ...d, ...patch } : d)) });

  const addStep = () => set({ workflow: [...service.workflow, { title: '', description: '', kind: 'action' } as WorkflowStep] });
  const updateStep = (index: number, patch: Partial<WorkflowStep>) =>
    set({ workflow: service.workflow.map((s: WorkflowStep, i: number) => (i === index ? { ...s, ...patch } : s)) });

  const togglePayment = (method: string) => {
    const has = service.paymentMethods.includes(method);
    set({ paymentMethods: has ? service.paymentMethods.filter((m: string) => m !== method) : [...service.paymentMethods, method] });
  };

  const seo = { ...emptySeo, ...(service.seo ?? {}) };
  const setSeo = (patch: Record<string, any>) => setService((prev: any) => ({ ...prev, seo: { ...emptySeo, ...(prev.seo ?? {}), ...patch } }));
  // The API stores keywords as an array (and drops a raw string on some
  // paths), so the free-text input keeps its own buffer and splits on comma /
  // newline while editing — otherwise a single keystroke would round-trip the
  // whole list through a normalized separator and fight the caret.
  const [seoKeywordsInput, setSeoKeywordsInput] = useState<string | null>(null);
  useEffect(() => { setSeoKeywordsInput(null); }, [id]);
  const seoKeywordsText = seoKeywordsInput ?? (Array.isArray(seo.keywords) ? seo.keywords.join('، ') : String(seo.keywords ?? ''));
  const setSeoKeywords = (value: string) => {
    setSeoKeywordsInput(value);
    setSeo({ keywords: value.split(/[،,\n]/).map((k) => k.trim()).filter(Boolean).slice(0, 30) });
  };
  const addFaq = () => setSeo({ faq: [...(seo.faq ?? []), { question: '', answer: '' }] });
  const updateFaq = (index: number, patch: { question?: string; answer?: string }) =>
    setSeo({ faq: (seo.faq ?? []).map((f: any, i: number) => (i === index ? { ...f, ...patch } : f)) });
  const removeFaq = (index: number) => setSeo({ faq: (seo.faq ?? []).filter((_: any, i: number) => i !== index) });
  const moveFaq = (index: number, dir: -1 | 1) => {
    const next = [...(seo.faq ?? [])];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setSeo({ faq: next });
  };

  const guide = { ...emptyGuide, ...(service.guide ?? {}) };
  const setGuide = (patch: Record<string, any>) => setService((prev: any) => ({ ...prev, guide: { ...emptyGuide, ...(prev.guide ?? {}), ...patch } }));
  const guideListText = (items: string[]) => (items ?? []).join('\n');
  const setGuideList = (field: 'whoCanApply' | 'prepare' | 'tips' | 'warnings', value: string) =>
    setGuide({ [field]: value.split('\n').map((line) => line.trim()).filter(Boolean) });
  const updateGuideStep = (index: number, patch: { title?: string; description?: string }) =>
    setGuide({ steps: (guide.steps as { title: string; description?: string }[] ?? []).map((step, i) => (i === index ? { ...step, ...patch } : step)) });
  const addGuideStep = () => setGuide({ steps: [...(guide.steps as { title: string; description?: string }[] ?? []), { title: '', description: '' }] });
  const removeGuideStep = (index: number) => setGuide({ steps: (guide.steps as { title: string; description?: string }[] ?? []).filter((_, i) => i !== index) });
  const moveGuideStep = (index: number, dir: -1 | 1) => {
    const next = [...(guide.steps as { title: string; description?: string }[] ?? [])];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setGuide({ steps: next });
  };

  if (loading) return <AppShell variant="admin"><Loading /></AppShell>;

  const tabs = [
    { key: 'general', label: 'اطلاعات کلی', icon: <Settings2 className="size-4" /> },
    { key: 'form', label: `فرم درخواست (${faNum(service.form.length)})`, icon: <ListChecks className="size-4" /> },
    { key: 'documents', label: `مدارک (${faNum(service.documents.length)})`, icon: <FileText className="size-4" /> },
    { key: 'workflow', label: `گردش کار (${faNum(service.workflow.length)})`, icon: <ListOrdered className="size-4" /> },
    { key: 'pricing', label: 'هزینه و پرداخت', icon: <CircleDollarSign className="size-4" /> },
    { key: 'seo', label: 'سئو (SEO)', icon: <Search className="size-4" /> },
    { key: 'guide', label: 'راهنمای خدمت', icon: <BookOpen className="size-4" /> },
    ...(timedEnabled ? [{ key: 'timed' as const, label: 'تنظیمات خدمات زمان‌دار', icon: <CalendarClock className="size-4" /> }] : []),
  ] as const;

  return (
    <AppShell variant="admin">
      <PageHeader
        title={isNew ? 'خدمت جدید' : `ویرایش: ${service.title}`}
        description="فرم پویا، مدارک و گردش کار این خدمت در همه کلاینت‌ها (وب و اندروید) به‌صورت خودکار نمایش داده می‌شود."
        backTo="/admin/services"
        actions={<Button loading={saving} onClick={save}><Save className="size-4" /> ذخیره</Button>}
      />

      {error && <ErrorState message={error} />}

      <div className="mb-4 flex flex-wrap gap-1 rounded-xl bg-surface p-1 ring-1 ring-line">
        {tabs.map((item) => (
          <button key={item.key} onClick={() => setTab(item.key)}
            className={clsx('flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition',
              tab === item.key ? 'bg-brand-700 text-white' : 'text-navy-600 hover:bg-surface-3')}>
            {item.icon} {item.label}
          </button>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {tab === 'general' && (
            <Card>
              <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="عنوان خدمت" required><Input value={service.title} onChange={(e) => set({ title: e.target.value })} /></Field>
                  <Field label="شناسه در نشانی (slug)" hint="حروف لاتین و خط تیره"><Input value={service.slug} onChange={(e) => set({ slug: e.target.value })} dir="ltr" className="text-left" placeholder="insurance-history" /></Field>
                </div>
                <Field label="دسته‌بندی">
                  <Select value={service.categoryId ?? ''} onChange={(e) => set({ categoryId: e.target.value || null })} placeholder="بدون دسته"
                    options={categories.map((c) => ({ value: c.id, label: c.title }))} />
                </Field>
                <Field label="خلاصه (در کارت خدمات)" required><Input value={service.summary} onChange={(e) => set({ summary: e.target.value })} maxLength={300} /></Field>
                <Field label="توضیحات کامل">
                  <Textarea value={service.description} onChange={(e) => set({ description: e.target.value })} className="min-h-32" />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="آیکون خدمت" hint="تصویر آیکون بارگذاری کنید یا نشانی تصویر را وارد نمایید؛ در وب و اپلیکیشن نمایش داده می‌شود.">
                    <Input value={service.icon ?? ''} maxLength={180} onChange={e=>set({icon:e.target.value})} dir="ltr" className="text-left" placeholder="/uploads/public/... یا /images/..." />
                    <input type="file" accept="image/*" disabled={uploadingArtwork} onChange={e=>{const file=e.target.files?.[0];if(file) void uploadArtwork(file,'icon');e.target.value='';}} className="mt-2 block w-full text-xs" aria-label="بارگذاری آیکون خدمت" />
                    {service.icon && /^(\/(uploads|images)\/|https?:\/\/)/.test(service.icon) && <img src={service.icon} alt="پیش‌نمایش آیکون" className="mt-2 size-16 rounded-xl object-cover" />}
                  </Field>
                  <Field label="تصویر خدمت" hint="تصویر صفحهٔ جزئیات خدمت در سایت و اپ.">
                    <input type="file" accept="image/*" disabled={uploadingArtwork} onChange={e=>{const file=e.target.files?.[0];if(file) void uploadArtwork(file,'image');e.target.value='';}} className="block w-full text-xs" aria-label="بارگذاری تصویر خدمت" />
                    {service.image && <div className="mt-2"><img src={service.image} alt="پیش‌نمایش تصویر خدمت" className="h-28 max-w-full rounded-xl object-cover" /><Button variant="ghost" size="sm" onClick={()=>set({image:null})}>حذف تصویر</Button></div>}
                  </Field>
                </div>
                <Field label="هشدار تماس / توضیح تکمیلی" hint="در صفحه خدمت با رنگ هشدار نمایش داده می‌شود.">
                  <Input value={service.contactNotice ?? ''} onChange={(e) => set({ contactNotice: e.target.value })} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Switch checked={service.isPublished} onChange={(v) => set({ isPublished: v })} label="نمایش در کاتالوگ عمومی"
                    hint="در صورت خاموش بودن، خدمت در سایت و اپ دیده نمی‌شود." />
                  <Switch checked={service.acceptingRequests} onChange={(v) => set({ acceptingRequests: v })} label="پذیرش درخواست فعال"
                    hint="کارت خدمت دیده می‌شود ولی امکان ثبت درخواست وجود ندارد." />
                  <Switch checked={service.needsReview} onChange={(v) => set({ needsReview: v })} label="هزینه/شرایط نمونه است"
                    hint="در UI برچسب «نیازمند تأیید» نمایش داده می‌شود." />
                  <Switch checked={Boolean(service.requiresVerificationCode)} onChange={(v) => set({ requiresVerificationCode: v })}
                    label="درخواست کد در همهٔ مراحل این خدمت"
                    hint="روش کلی برای خدمت‌هایی که همهٔ مراحلشان به کد نیاز دارد. برای کنترل دقیق‌تر، گزینهٔ کد را فقط در مرحلهٔ مربوط روشن کنید. پیش‌فرض خاموش است؛ فقط پس از تأیید شاهد معتبر همان خدمت فعال کنید." />
                  <Switch checked={timedEnabled} onChange={(v) => { setTimedEnabled(v); if (v && !timed.title) setTimed({ ...timed, title: service.title || '' });  }} label="این خدمت دارای مهلت زمانی مشخص است"
                    hint="خدمت زمان‌دار به همین خدمت، فرم، مدارک، قیمت و مسیر ثبت درخواست متصل می‌ماند." />
                </div>
              </div>
            </Card>
          )}

          {tab === 'timed' && (
            <div className="space-y-4">
              <Card>
                <div className="mb-4 flex items-center gap-3"><span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-accent dark:bg-brand-50"><CalendarClock className="size-5" /></span><div><h2 className="font-bold text-navy-900 dark:text-white">تنظیمات عمومی و زمان‌بندی</h2><p className="text-xs text-navy-500">زمان ذخیره‌شده با مرجع سرور محاسبه می‌شود؛ منطقهٔ زمانی نمایش Asia/Tehran است.</p></div></div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="عنوان نمایشی کارت" required><Input value={timed.title} onChange={(e) => setTimed({ ...timed, title: e.target.value })} /></Field>
                  <Field label="متن دکمه اقدام"><Input value={timed.actionLabel} onChange={(e) => setTimed({ ...timed, actionLabel: e.target.value })} /></Field>
                  <Field label="توضیح کوتاه"><Input value={timed.shortDescription} maxLength={500} onChange={(e) => setTimed({ ...timed, shortDescription: e.target.value })} /></Field>
                  <Field label="وضعیت دلخواه (اختیاری)"><Input value={timed.statusText} onChange={(e) => setTimed({ ...timed, statusText: e.target.value })} placeholder="مثلاً مهلت ثبت‌نام" /></Field>
                  <Field label="شروع (تاریخ شمسی، ساعت تهران)" required><JalaliDateTimeField value={timed.startsAt} onChange={(value) => setTimed({ ...timed, startsAt: value })} /></Field>
                  <Field label="پایان (تاریخ شمسی، ساعت تهران)" required><JalaliDateTimeField value={timed.endsAt} onChange={(value) => setTimed({ ...timed, endsAt: value })} /></Field>
                  <Field label="اولویت نمایش"><Input type="number" min={1} max={10000} value={timed.priority} onChange={(e) => setTimed({ ...timed, priority: Number(e.target.value) })} /></Field>
                  <Field label="ترتیب نمایش (۱ تا ۱۵)"><Input type="number" min={1} max={15} value={timed.order} onChange={(e) => setTimed({ ...timed, order: Number(e.target.value) })} /></Field>
                  <Field label="فرمت تایمر"><Select value={timed.timerFormat} onChange={(e) => setTimed({ ...timed, timerFormat: e.target.value })} options={[{ value: 'days_hours_minutes_seconds', label: 'روز، ساعت، دقیقه و ثانیه' }, { value: 'days_hours', label: 'روز و ساعت' }, { value: 'hours_minutes', label: 'ساعت و دقیقه' }]} /></Field>
                  <Field label="تصویر کارت وب"><Input value={timed.webImageUrl || timed.image} dir="ltr" onChange={(e) => setTimed({ ...timed, webImageUrl: e.target.value, image: e.target.value })} placeholder="/images/timed-services/example.webp" /></Field>
                  <Field label="تصویر اپ (WebP)" hint="نشانی نسبی API، مانند /timed-artwork/example.webp"><Input value={timed.appImageUrl} dir="ltr" onChange={(e) => setTimed({ ...timed, appImageUrl: e.target.value })} placeholder="/timed-artwork/example.webp" /></Field>
                  <Field label="تصویر سه‌بعدی اپ (اختیاری)"><Input value={timed.app3dImageUrl} dir="ltr" onChange={(e) => setTimed({ ...timed, app3dImageUrl: e.target.value })} placeholder="نشانی عمومی" /></Field>
                  <Field label="آیکون اختصاصی"><Input value={timed.icon} dir="ltr" onChange={(e) => setTimed({ ...timed, icon: e.target.value })} placeholder="نشانی آیکون" /></Field>
                  <Field label="منبع رسمی/معتبر مهلت"><Input value={timed.sourceUrl} dir="ltr" onChange={(e) => setTimed({ ...timed, sourceUrl: e.target.value })} placeholder="https://..." /></Field>
                  <Field label="عنوان منبع"><Input value={timed.sourceTitle} onChange={(e) => setTimed({ ...timed, sourceTitle: e.target.value })} placeholder="نام نهاد یا اطلاعیه" /></Field>
                  <Field label="وضعیت تأیید"><Select value={timed.verificationStatus} onChange={(e) => setTimed({ ...timed, verificationStatus: e.target.value, isTestData: e.target.value !== 'verified' })} options={[{ value: 'unverified', label: 'تأییدنشده (فقط دادهٔ آزمایشی)' }, { value: 'verified', label: 'تأیید منبع رسمی' }]} /></Field>
                  <label className="flex items-center gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900"><input type="checkbox" checked={Boolean(timed.isTestData)} disabled={timed.verificationStatus !== 'verified'} onChange={(e) => setTimed({ ...timed, isTestData: e.target.checked })} />این رکورد دادهٔ آزمایشی است؛ برچسب برای کاربران نمایش داده می‌شود. تأییدنشده‌ها همیشه آزمایشی می‌مانند.</label>
                  <Field label="توضیحات کامل"><Textarea value={timed.description} className="min-h-24" onChange={(e) => setTimed({ ...timed, description: e.target.value })} /></Field>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="flex items-center gap-2 rounded-xl bg-surface-2 p-3 text-sm"><input type="checkbox" checked={Boolean(timed.enabled)} onChange={(e) => setTimed({ ...timed, enabled: e.target.checked })} />فعال بودن برنامهٔ زمانی و پذیرش درخواست در مهلت</label>
                  {([['showWeb', 'نمایش در وب'], ['showApp', 'نمایش در اپ'], ['showBeforeStart', 'نمایش قبل از شروع'], ['showAfterEnd', 'نمایش پس از پایان']] as const).map(([key, label]) => <label key={key} className="flex items-center gap-2 rounded-xl bg-surface-2 p-3 text-sm"><input type="checkbox" checked={Boolean(timed[key])} onChange={(e) => setTimed({ ...timed, [key]: e.target.checked })} />{label}</label>)}
                </div>
              </Card>
              <Card>
                <h2 className="mb-1 font-bold text-navy-900 dark:text-white">طراحی وب و اپلیکیشن</h2><p className="mb-4 text-xs text-navy-500">تنظیمات نمایشی به‌صورت داده از API به کلاینت‌ها می‌رسد؛ تغییر محتوا نیازمند انتشار نسخهٔ جدید اپ نیست.</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  {([['activeColor','رنگ حلقه/وضعیت فعال'],['scheduledColor','رنگ شروع‌نشده'],['endedColor','رنگ پایان‌یافته'],['lightBackground','پس‌زمینهٔ Light'],['darkBackground','پس‌زمینهٔ Dark']] as const).map(([key, label]) => <Field key={key} label={label}><div className="flex items-center gap-2"><input type="color" value={timed.appearance?.[key] ?? '#4f8ff7'} onChange={(e) => setTimed({ ...timed, appearance: { ...timed.appearance, [key]: e.target.value } })} className="size-10 rounded-lg border-0 bg-transparent" /><code className="text-xs">{timed.appearance?.[key]}</code></div></Field>)}
                  <Field label="اندازه دایره (پیکسل)"><Input type="number" min={56} max={140} value={timed.appearance?.circleSize ?? 84} onChange={(e) => setTimed({ ...timed, appearance: { ...timed.appearance, circleSize: Math.max(56, Math.min(140, Number(e.target.value))) } })} /></Field>
                  <Field label="ضخامت حلقه زمان"><Input type="number" min={2} max={12} value={timed.appearance?.ringWidth ?? 4} onChange={(e) => setTimed({ ...timed, appearance: { ...timed.appearance, ringWidth: Math.max(2, Math.min(12, Number(e.target.value))) } })} /></Field>
                </div>
                <div className="mt-5 flex items-center gap-4 rounded-2xl border border-line bg-surface-2 p-4" style={{ background: timed.appearance?.lightBackground }}>
                  <img src={timed.image || timed.icon || service.image || service.icon || '/images/services/other.png'} alt="پیش‌نمایش خدمت" className="size-16 rounded-full border-4 object-cover shadow-lg" style={{ borderColor: timed.appearance?.activeColor }} />
                  <div><strong>{timed.title || service.title || 'عنوان خدمت'}</strong><p className="text-sm">{timed.shortDescription || 'توضیح کوتاه خدمت'}</p><span className="text-xs font-bold" style={{ color: timed.appearance?.activeColor }}>۳ روز و ۱۲ ساعت باقی‌مانده</span></div>
                </div>
              </Card>
            </div>
          )}

          {tab === 'form' && (
            <Card>
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h2 className="font-bold text-navy-900">فیلدهای فرم درخواست</h2>
                  <p className="text-[11px] text-navy-500">این فیلدها به‌صورت پویا در صفحه خدمت و اپ اندروید رندر می‌شوند.</p>
                </div>
                <Button size="sm" variant="ghost" onClick={addField}><Plus className="size-4" /> افزودن فیلد</Button>
              </div>

              <FieldPresetPalette
                onPick={addPresetField}
                takenKeys={service.form.map((field: FormField) => field.key)}
              />

              {service.form.length === 0 && <EmptyState title="فیلدی تعریف نشده" description="از فهرست بالا یک فیلد آماده بردارید یا حداقل نام و شماره تماس را دستی اضافه کنید." />}
              <div className="space-y-3">
                {service.form.map((field: FormField, index: number) => (
                  <div key={index} className="rounded-xl bg-surface-3/50 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="flex items-center gap-1 text-[11px] text-navy-500"><GripVertical className="size-3.5" /> فیلد {faNum(index + 1)}</span>
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => moveField(index, -1)} aria-label="بالا"><ArrowUp className="size-3.5" /></Button>
                        <Button size="sm" variant="ghost" onClick={() => moveField(index, 1)} aria-label="پایین"><ArrowDown className="size-3.5" /></Button>
                        <SaveAsPresetButton
                          field={field}
                          onSaved={() => notify('این فیلد از این پس در فهرست فیلدهای آماده است.', 'success')}
                        />
                        <Button size="sm" variant="ghost" onClick={() => set({ form: service.form.filter((_: any, i: number) => i !== index) })} aria-label="حذف"><Trash2 className="size-3.5" /></Button>
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <Input value={field.key} onChange={(e) => updateField(index, { key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '') })} placeholder="key" dir="ltr" className="text-left" />
                      <Input value={field.label} onChange={(e) => updateField(index, { label: e.target.value })} placeholder="برچسب" />
                      <Select value={field.type} onChange={(e) => updateField(index, { type: e.target.value as any })} options={FIELD_TYPES} />
                    </div>
                    {(field.type === 'select' || field.type === 'radio') && (
                      <Input className="mt-2" value={(field.options ?? []).join(', ')}
                        onChange={(e) => updateField(index, { options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })}
                        placeholder="گزینه‌ها با کاما جدا شوند: بله، خیر" />
                    )}
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <Input value={field.placeholder ?? ''} onChange={(e) => updateField(index, { placeholder: e.target.value })} placeholder="متن راهنمای داخل فیلد" />
                      <Input value={field.help ?? ''} onChange={(e) => updateField(index, { help: e.target.value })} placeholder="توضیح زیر فیلد" />
                      {/* The app has enforced this cap forever; the editor could
                          not set it, which is why «۱۰ رقم» stayed a hint. */}
                      <Input
                        type="number"
                        min={1}
                        max={500}
                        value={field.maxLength ? String(field.maxLength) : ''}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          updateField(index, { maxLength: Number.isFinite(next) && next > 0 ? Math.min(500, Math.round(next)) : undefined });
                        }}
                        placeholder="حداکثر طول (اختیاری)"
                        aria-label="حداکثر طول فیلد"
                      />
                    </div>
                    <label className="mt-2 flex items-center gap-2 text-[11px] text-navy-700">
                      <input type="checkbox" checked={Boolean(field.required)} onChange={(e) => updateField(index, { required: e.target.checked })} className="size-3.5" />
                      تکمیل این فیلد الزامی است
                    </label>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {tab === 'documents' && (
            <Card>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-bold text-navy-900">مدارک مورد نیاز</h2>
                <Button size="sm" variant="ghost" onClick={addDoc}><Plus className="size-4" /> افزودن مدرک</Button>
              </div>
              {service.documents.length === 0 && <EmptyState title="مدرکی تعریف نشده" />}
              <div className="space-y-2">
                {service.documents.map((doc: DocItem, index: number) => (
                  <div key={doc.key || index} className="space-y-2 rounded-xl bg-surface-3/50 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input value={doc.key ?? `document_${index + 1}`} onChange={(e) => updateDoc(index, { key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '') })} placeholder="شناسه یکتا" dir="ltr" className="w-36 text-left" aria-label="شناسه مدرک" />
                      <Input value={doc.title} onChange={(e) => updateDoc(index, { title: e.target.value })} placeholder="عنوان مدرک (مثلاً: تصویر کارت ملی)" className="min-w-48 flex-1" />
                      <label className="flex items-center gap-1 text-[11px] text-navy-700">
                        <input type="checkbox" checked={doc.required} onChange={(e) => updateDoc(index, { required: e.target.checked })} className="size-3.5" /> الزامی
                      </label>
                      <Button size="sm" variant="ghost" onClick={() => set({ documents: service.documents.filter((_: any, i: number) => i !== index) })} aria-label="حذف">
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                    <Field label="نوع مدرک متعلق به خود مشتری برای استفاده از پروفایل" hint="فقط وقتی این مدرک دقیقاً متعلق به خود مشتری است انتخاب کنید؛ برای شخص دیگر یا فایل موقت خالی بگذارید.">
                      <select className="input" value={doc.documentType ?? ''} onChange={(e) => updateDoc(index, { documentType: e.target.value || undefined })}>
                        <option value="">غیرفعال / مدرک پرونده‌ای</option>
                        <option value="national_card">کارت ملی</option><option value="birth_certificate">شناسنامه</option>
                        <option value="passport">گذرنامه</option><option value="residence_permit">مجوز اقامت</option>
                        <option value="insurance_card">کارت بیمه</option><option value="business_license">پروانه کسب</option>
                        <option value="utility_bill">قبض نشانی</option><option value="personal_photo">عکس پرسنلی</option><option value="bank_card">کارت بانکی</option>
                      </select>
                    </Field>
                    <Input value={doc.note ?? ''} onChange={(e) => updateDoc(index, { note: e.target.value })} placeholder="توضیح برای مشتری (اختیاری)" />
                  </div>
                ))}
              </div>
            </Card>
          )}

          {tab === 'workflow' && (
            <Card>
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h2 className="font-bold text-navy-900">مراحل رسیدگی</h2>
                  <p className="text-[11px] text-navy-500">ترتیب مراحل برای مشتری نمایش داده می‌شود و مبنای پیشرفت پرونده است. «نوع مرحله» مشخص می‌کند الان نوبت کیست؛ سیستم از روی آن ظرفیت واقعی هر کارشناس و دستهٔ پرونده در پنل کارکنان را حساب می‌کند. گزینهٔ کد برای هر مرحله جدا و پیش‌فرض خاموش است؛ فقط برای کدی که در همان مرحله از سامانهٔ ثالث صادر می‌شود و استفاده از آن مجاز است روشن کنید.</p>
                </div>
                <Button size="sm" variant="ghost" onClick={addStep}><Plus className="size-4" /> افزودن مرحله</Button>
              </div>
              {service.workflow.length === 0 && <EmptyState title="مرحله‌ای تعریف نشده" />}
              <div className="space-y-2">
                {service.workflow.map((step: WorkflowStep, index: number) => (
                  <div key={index} className="rounded-xl bg-surface-3/50 p-3">
                    <div className="flex items-center gap-2">
                      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-700 text-[11px] text-white">{faNum(index + 1)}</span>
                      <Input value={step.title} onChange={(e) => updateStep(index, { title: e.target.value })} placeholder="عنوان مرحله" />
                      <Button size="sm" variant="ghost" onClick={() => set({ workflow: service.workflow.filter((_: any, i: number) => i !== index) })} aria-label="حذف">
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Input className="min-w-48 flex-1" value={step.description ?? ''} onChange={(e) => updateStep(index, { description: e.target.value })} placeholder="توضیح کوتاه مرحله" />
                      <label className="flex items-center gap-2 text-xs text-navy-600">
                        نوع مرحله:
                        <Select value={step.kind ?? 'action'} onChange={(e) => updateStep(index, { kind: e.target.value as WorkflowStepKind })}
                          options={Object.entries(STEP_KIND_LABELS).map(([value, label]) => ({ value, label }))} className="w-40" />
                      </label>
                      <Switch
                        checked={Boolean(step.requiresVerificationCode)}
                        onChange={(value) => updateStep(index, { requiresVerificationCode: value })}
                        label={step.requiresVerificationCode ? 'کد در این مرحله لازم است' : 'درخواست کد خاموش'}
                        hint="فقط برای کد تازه و مجازِ سامانهٔ مقصد؛ OTP ورود، رمز ثابت، کد پیگیری و کد خروجی خدمت نیست."
                      />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {tab === 'pricing' && (
            <Card>
              <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="هزینه پایه (ریال)" hint="هزینه نمونه است؛ آن را بر اساس تعرفه رسمی تأیید کنید.">
                    <Input type="number" value={service.baseFee} onChange={(e) => set({ baseFee: Number(e.target.value) })} />
                  </Field>
                  <Field label="درصد تخفیف"><Input type="number" value={service.discountPercent} onChange={(e) => set({ discountPercent: Number(e.target.value) })} /></Field>
                  <Field label="زمان اجرای کارشناسی (دقیقه)" hint="برای هر خدمت با توجه به حجم فرم، مدارک و مراحل کاری بین ۶۰ تا ۲۰۰ دقیقه تعیین کنید.">
                    <Input type="number" min={60} max={200} step={1} value={service.estimatedMinutes}
                      onChange={(e) => set({ estimatedMinutes: Number(e.target.value) })} />
                  </Field>
                </div>
                <div className="space-y-4 rounded-2xl border border-navy-100 p-4"><h3 className="text-sm font-bold">محدوده ارائه خدمت</h3><Select value={service.coverage} onChange={e=>set({coverage:e.target.value})} options={[{value:'nationwide',label:'سراسر کشور'},{value:'cities',label:'فقط شهرهای انتخابی'}]} />{service.coverage==='cities'&&<div className="max-h-48 space-y-2 overflow-auto">{cities.map(c=><label key={c.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={service.cityIds.includes(c.id)} onChange={e=>set({cityIds:e.target.checked?[...service.cityIds,c.id]:service.cityIds.filter((v:string)=>v!==c.id)})} />{c.province} · {c.name}</label>)}</div>}<Button variant="ghost" size="sm" onClick={async()=>{const province=prompt('نام استان');if(!province)return;const name=prompt('نام شهر');if(!name)return;try{await api.post('/api/catalog/cities',{province,name});setCities((await api.get<{data:any[]}>('/api/public/cities')).data);notify('شهر ثبت شد','success')}catch(e){notify(e instanceof Error?e.message:'خطا','error')}}}>افزودن شهر به مرجع</Button></div>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-navy-100 p-4">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold">تأیید مدیر پیش از تحویل به مشتری (موارد خاص)</h3>
                    <p className="mt-1 text-[11px] leading-6 text-navy-500">
                      در حالت عادی، مجری کار با دکمهٔ «تحویل به مشتری» نتیجه را مستقیم تحویل می‌دهد و پرونده همان لحظه بسته می‌شود؛ نیازی به تأیید مدیر نیست.
                      فقط برای خدمت‌های خاص و حساس این گزینه را فعال کنید تا نتیجهٔ مجری اول به کارتابل مدیر برود و پس از تأیید او برای مشتری منتشر شود.
                    </p>
                  </div>
                  <Switch checked={Boolean(service.requiresManagerApproval)} label={service.requiresManagerApproval ? 'نیازمند تأیید مدیر' : 'تحویل مستقیم'}
                    onChange={(checked) => set({ requiresManagerApproval: checked })} />
                </div>
                <div className="space-y-4 rounded-2xl border border-navy-100 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold">هزینه‌های سازمانی حین انجام</h3>
                      <p className="mt-1 text-[11px] leading-6 text-navy-500">
                        بعضی خدمت‌ها در حین انجام هزینه‌ای برای سازمان مربوطه دارند (مثل حق بیمهٔ تأمین اجتماعی یا عوارض) که جزو حق‌الزحمهٔ دفتر نیست
                        و مبلغش برای هر شخص متفاوت است. با فعال‌کردن این گزینه، مشتری از قبل در جریان قرار می‌گیرد و کارشناس می‌تواند حین کار
                        برای همان پرونده فاکتور جداگانه صادر کند تا مشتری همان‌جا پرداختش کند. این مبالغ هرگز جزو درآمد دفتر و مبنای پورسانت نیستند.
                      </p>
                    </div>
                    <Switch checked={Boolean(service.hasExternalCosts)} label={service.hasExternalCosts ? 'فعال' : 'غیرفعال'}
                      onChange={(checked) => set({ hasExternalCosts: checked })} />
                  </div>
                  {service.hasExternalCosts && (
                    <>
                      <Field label="متن اطلاع‌رسانی به مشتری" hint="خالی بماند، متن پیش‌فرض سامانه نمایش داده می‌شود.">
                        <Textarea value={service.externalCostsNote ?? ''} onChange={(e) => set({ externalCostsNote: e.target.value })}
                          placeholder="در حین انجام این خدمت ممکن است مبالغی بابت هزینهٔ سازمان مربوطه لازم باشد که جزو حق‌الزحمهٔ دفتر نیست…" />
                      </Field>
                      <div>
                        <p className="mb-2 text-xs font-bold text-navy-700">اقلام مشخص از پیش معلوم (اختیاری)</p>
                        <p className="mb-2 text-[11px] text-navy-500">اگر مبلغ بعضی هزینه‌ها از قبل معلوم است، اینجا بیاورید تا در صفحهٔ خدمت جدا از حق‌الزحمه به مشتری نشان داده شود و کارشناس موقع صدور فاکتور با یک کلیک انتخابشان کند.</p>
                        <div className="space-y-2">
                          {(service.externalCostItems ?? []).map((item: any, index: number) => (
                            <div key={index} className="flex flex-wrap items-center gap-2">
                              <Input className="min-w-48 flex-1" value={item.title}
                                onChange={(e) => set({ externalCostItems: (service.externalCostItems ?? []).map((row: any, i: number) => (i === index ? { ...row, title: e.target.value } : row)) })}
                                placeholder="مثلاً عوارض شهرداری" />
                              <Input type="number" min={0} className="w-36" dir="ltr" value={item.amount}
                                onChange={(e) => set({ externalCostItems: (service.externalCostItems ?? []).map((row: any, i: number) => (i === index ? { ...row, amount: Number(e.target.value) } : row)) })}
                                placeholder="مبلغ (ریال)" />
                              <Button size="sm" variant="ghost" aria-label="حذف"
                                onClick={() => set({ externalCostItems: (service.externalCostItems ?? []).filter((_: any, i: number) => i !== index) })}>
                                <Trash2 className="size-3.5 text-rose-700" />
                              </Button>
                            </div>
                          ))}
                        </div>
                        <Button size="sm" variant="ghost" className="mt-2"
                          onClick={() => set({ externalCostItems: [...(service.externalCostItems ?? []), { title: '', amount: 0 }] })}>
                          <Plus className="size-4" /> افزودن قلم
                        </Button>
                      </div>
                    </>
                  )}
                </div>
                <div className="space-y-4 rounded-2xl border border-amber-200 bg-amber-50/50 p-4">
                  <div className="flex items-center gap-2 text-sm font-bold text-amber-900"><span aria-hidden="true">⚡</span>انجام فوری برای همه خدمات فعال است</div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="افزایش هزینه فوری"><Input value="۳۰٪" readOnly disabled /></Field>
                    <Field label="زمان اجرای فوری (دقیقه)" hint="بازهٔ مجاز ۱۵ تا ۳۰ دقیقه است؛ برای خدمت‌های پُرحجم زمان بیشتری انتخاب کنید.">
                      <Input type="number" min={15} max={30} step={1} value={service.urgentMinutes}
                        onChange={(e) => set({ urgentMinutes: Number(e.target.value) })} />
                    </Field>
                    <Field label="ظرفیت فوری همزمان"><Input value="۵ درخواست" readOnly disabled /></Field>
                  </div>
                </div>
                <div className="rounded-xl bg-brand-50/60 p-3 text-xs text-brand-900">
                  هزینه نهایی برای مشتری: <b>{servicePrice(Math.round(service.baseFee * (1 - (service.discountPercent || 0) / 100)))}</b>
                </div>
                <div>
                  <p className="label">روش‌های پرداخت مجاز</p>
                  <div className="flex flex-wrap gap-2">
                    {[['online', 'پرداخت آنلاین (درگاه)'], ['wallet', 'کیف پول مشتری']].map(([value, label]) => (
                      <button key={value} type="button" onClick={() => togglePayment(value)}
                        className={clsx('rounded-xl px-3 py-2 text-xs ring-1 transition',
                          service.paymentMethods.includes(value) ? 'bg-brand-700 text-white ring-brand-700' : 'bg-surface text-navy-700 ring-line hover:bg-surface-3')}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <Field label="برچسب‌ها" hint="با کاما جدا کنید؛ در جست‌وجو استفاده می‌شوند.">
                  <Input value={service.tags.join(', ')} onChange={(e) => set({ tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })} />
                </Field>
                <Field label="ترتیب نمایش"><Input type="number" value={service.sortOrder} onChange={(e) => set({ sortOrder: Number(e.target.value) })} /></Field>
              </div>
            </Card>
          )}

          {tab === 'seo' && (
            <div className="space-y-4">
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-navy-900">سئو و نمایش در موتورهای جستجو</h2>
                    <p className="mt-1 text-[11px] leading-6 text-navy-500">
                      این اطلاعات برای گوگل، پیش‌نمایش لینک، و موتورهای پاسخ‌گویی/هوش مصنوعی استفاده می‌شود. اگر فیلدی خالی بماند، از اطلاعات اصلی خدمت استفاده خواهد شد.
                    </p>
                  </div>
                  <span className={clsx('badge', seo.robotsIndex ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800')}>
                    {seo.robotsIndex ? 'قابل ایندکس' : 'noindex'}
                  </span>
                </div>

                <div className="mt-5 space-y-4">
                  <Field label={`عنوان سئو / Meta Title (${faNum((seo.metaTitle || service.title || '').length)} نویسه)`} hint="خالی = عنوان خدمت. پیشنهاد: ۵۰ تا ۶۰ نویسه، شامل کلیدواژه اصلی.">
                    <Input value={seo.metaTitle} onChange={(e) => setSeo({ metaTitle: e.target.value })} maxLength={120} placeholder={service.title || 'عنوان خدمت'} />
                  </Field>
                  <Field label={`توضیح متا / Meta Description (${faNum((seo.metaDescription || service.summary || service.description || '').length)} نویسه)`} hint="خالی = خلاصه/توضیح خدمت. پیشنهاد: ۱۲۰ تا ۱۶۰ نویسه، واضح و متقاعدکننده.">
                    <Textarea rows={3} value={seo.metaDescription} onChange={(e) => setSeo({ metaDescription: e.target.value })} maxLength={320} placeholder={service.summary || 'توضیح کوتاه خدمت برای نمایش در گوگل...'} />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="عنوان H1 (اختیاری)" hint="اگر خالی باشد همان عنوان خدمت به‌عنوان H1 نمایش داده می‌شود.">
                      <Input value={seo.h1Title} onChange={(e) => setSeo({ h1Title: e.target.value })} maxLength={140} placeholder={service.title || 'عنوان H1'} />
                    </Field>
                    <Field label="Canonical URL (اختیاری)" hint="فقط وقتی نسخه اصلی این صفحه آدرس دیگری دارد.">
                      <Input value={seo.canonicalUrl} onChange={(e) => setSeo({ canonicalUrl: e.target.value })} dir="ltr" className="text-left" placeholder={`https://example.com/services/${service.slug || '...'}`} />
                    </Field>
                  </div>

                  <div className="rounded-2xl bg-surface-3 p-4 ring-1 ring-line">
                    <p className="mb-1 text-[10px] font-bold text-navy-400">پیش‌نمایش تقریبی در نتایج گوگل</p>
                    <p className="truncate text-[13px] font-bold text-accent">{seo.metaTitle || service.title || 'عنوان خدمت'}</p>
                    <p className="truncate text-[11px] text-emerald-700" dir="ltr">/services/{service.slug || 'service-slug'}</p>
                    <p className="mt-0.5 line-clamp-2 text-xs leading-6 text-navy-500">{seo.metaDescription || service.summary || service.description || 'توضیح متا اینجا نمایش داده می‌شود.'}</p>
                  </div>
                </div>
              </Card>

              <Card>
                <h2 className="text-sm font-bold text-navy-900">کلمات کلیدی و محتوای AI</h2>
                <p className="mt-1 text-[11px] leading-6 text-navy-500">این بخش هم برای مدیریت سئو و هم برای فهم بهتر محتوا توسط موتورهای جستجو و مدل‌های هوش مصنوعی مفید است.</p>
                <div className="mt-4 space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="کلیدواژه اصلی (Focus Keyword)" hint="مهم‌ترین عبارت هدف این صفحه.">
                      <Input value={seo.focusKeyword} onChange={(e) => setSeo({ focusKeyword: e.target.value })} maxLength={80} placeholder="مثلاً استعلام سابقه بیمه تامین اجتماعی" />
                    </Field>
                    <Field label="کلمات کلیدی (با کاما جدا کنید)" hint="تا ۳۰ کلیدواژه/عبارت مرتبط.">
                      <Input value={seoKeywordsText} onChange={(e) => setSeoKeywords(e.target.value)} placeholder="بیمه تامین اجتماعی، سابقه بیمه، ..." />
                    </Field>
                  </div>
                  <Field label="خلاصهٔ دقیق برای AI / Answer Engines" hint="۲ تا ۵ جملهٔ factual و روشن: این خدمت چیست، برای چه کسانی است، خروجی/مدارک/زمان اصلی چیست. این متن در JSON-LD (abstract) و سیگنال‌های معنایی استفاده می‌شود.">
                    <Textarea rows={4} value={seo.aiSummary} onChange={(e) => setSeo({ aiSummary: e.target.value })} maxLength={1200} placeholder="مثلاً: این خدمت برای دریافت/استعلام ... است. متقاضی مدارک ... را ارائه می‌دهد و نتیجه معمولاً ظرف ... آماده می‌شود." />
                  </Field>
                </div>
              </Card>

              <Card>
                <h2 className="text-sm font-bold text-navy-900">شبکه‌های اجتماعی (Open Graph / Twitter)</h2>
                <p className="mt-1 text-[11px] leading-6 text-navy-500">پیش‌نمایش لینک هنگام اشتراک‌گذاری در تلگرام/واتساپ/شبکه‌های اجتماعی.</p>
                <div className="mt-4 space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="عنوان OG (اختیاری)">
                      <Input value={seo.ogTitle} onChange={(e) => setSeo({ ogTitle: e.target.value })} maxLength={120} placeholder={seo.metaTitle || service.title || 'عنوان اشتراک‌گذاری'} />
                    </Field>
                    <Field label="نوع کارت Twitter">
                      <Select value={seo.twitterCard} onChange={(e) => setSeo({ twitterCard: e.target.value })} options={[{ value: 'summary_large_image', label: 'تصویر بزرگ (پیشنهادی)' }, { value: 'summary', label: 'خلاصه' }]} />
                    </Field>
                  </div>
                  <Field label="توضیح OG (اختیاری)">
                    <Textarea rows={2} value={seo.ogDescription} onChange={(e) => setSeo({ ogDescription: e.target.value })} maxLength={320} placeholder={seo.metaDescription || service.summary || 'توضیح اشتراک‌گذاری...'} />
                  </Field>
                  <Field label="تصویر OG (اختیاری)" hint="خالی = تصویر اصلی خدمت. می‌توانید URL تصویر یا مسیر آپلود را وارد کنید.">
                    <Input value={seo.ogImage} onChange={(e) => setSeo({ ogImage: e.target.value })} dir="ltr" className="text-left" placeholder={service.image || 'https://...'} />
                  </Field>
                </div>
              </Card>

              <Card>
                <h2 className="text-sm font-bold text-navy-900">ایندکس و تنظیمات فنی</h2>
                <div className="mt-4 space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line p-4">
                      <div>
                        <p className="text-sm font-bold text-navy-900">ایندکس توسط گوگل (index)</p>
                        <p className="mt-1 text-[11px] leading-6 text-navy-500">اگر خاموش باشد، صفحه noindex می‌شود و در sitemap عمومی هم نباید انتظار ایندکس داشته باشد.</p>
                      </div>
                      <Switch checked={seo.robotsIndex !== false} onChange={(checked) => setSeo({ robotsIndex: checked })} label={seo.robotsIndex !== false ? 'index' : 'noindex'} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line p-4">
                      <div>
                        <p className="text-sm font-bold text-navy-900">دنبال‌کردن لینک‌ها (follow)</p>
                        <p className="mt-1 text-[11px] leading-6 text-navy-500">در حالت عادی فعال بماند مگر دلیل خاصی برای nofollow داشته باشید.</p>
                      </div>
                      <Switch checked={seo.robotsFollow !== false} onChange={(checked) => setSeo({ robotsFollow: checked })} label={seo.robotsFollow !== false ? 'follow' : 'nofollow'} />
                    </div>
                  </div>
                  <div className="rounded-xl bg-amber-50 p-3 text-[11px] leading-6 text-amber-900 ring-1 ring-amber-200">
                    نکته: URL عمومی این خدمت بر اساس slug ساخته می‌شود: <b dir="ltr">/services/{service.slug || '...'}</b>. برای تغییر URL، slug را از تب «اطلاعات کلی» ویرایش کنید (با احتیاط، چون لینک قبلی تغییر می‌کند).
                  </div>
                </div>
              </Card>

              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-navy-900">سوالات متداول (FAQ Schema)</h2>
                    <p className="mt-1 text-[11px] leading-6 text-navy-500">
                      سوال/پاسخ‌های واقعی این خدمت را اضافه کنید. این‌ها هم در صفحه نمایش داده می‌شوند و هم به‌صورت JSON-LD (FAQPage) برای گوگل و مدل‌های هوش مصنوعی قابل فهم‌تر می‌شوند.
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={addFaq}><Plus className="size-4" /> افزودن سؤال</Button>
                </div>

                <div className="mt-4 space-y-3">
                  {(seo.faq ?? []).map((item: any, index: number) => (
                    <div key={index} className="rounded-2xl border border-line p-4">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-navy-700">سؤال {faNum(index + 1)}</span>
                        <div className="flex items-center gap-1">
                          <button type="button" className="rounded-lg p-1.5 text-navy-500 hover:bg-surface-3" onClick={() => moveFaq(index, -1)} aria-label="بالا"><ArrowUp className="size-4" /></button>
                          <button type="button" className="rounded-lg p-1.5 text-navy-500 hover:bg-surface-3" onClick={() => moveFaq(index, 1)} aria-label="پایین"><ArrowDown className="size-4" /></button>
                          <button type="button" className="rounded-lg p-1.5 text-rose-700 hover:bg-rose-50" onClick={() => removeFaq(index)} aria-label="حذف"><Trash2 className="size-4" /></button>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <Field label="سؤال">
                          <Input value={item.question ?? ''} onChange={(e) => updateFaq(index, { question: e.target.value })} maxLength={300} placeholder="مثلاً مدارک لازم برای این خدمت چیست؟" />
                        </Field>
                        <Field label="پاسخ">
                          <Textarea rows={3} value={item.answer ?? ''} onChange={(e) => updateFaq(index, { answer: e.target.value })} maxLength={2000} placeholder="پاسخ واضح و factual..." />
                        </Field>
                      </div>
                    </div>
                  ))}
                  {(seo.faq ?? []).length === 0 && (
                    <p className="rounded-xl bg-surface-3 px-4 py-6 text-center text-xs text-navy-500">
                      هنوز سؤالی اضافه نشده. سؤال‌های پرتکرار واقعی را اضافه کنید (نه محتوای مصنوعی).
                    </p>
                  )}
                </div>
              </Card>
            </div>
          )}

          {tab === 'guide' && (
            <div className="space-y-6">
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-navy-900">متن معرفی راهنما</h2>
                    <p className="mt-1 text-[11px] leading-6 text-navy-500">
                      این بخش در صفحهٔ عمومی خدمت، در اپ اندروید (تب «راهنما») و در پنل کارشناس نمایش داده می‌شود.
                    </p>
                  </div>
                </div>
                <div className="mt-4 space-y-4">
                  <Field label="متن راهنما" hint="توضیح روان برای مشتری: این خدمت برای چیست و چه نتیجه‌ای دارد.">
                    <Textarea rows={5} value={guide.intro} onChange={(e) => setGuide({ intro: e.target.value })} maxLength={6000} placeholder="این خدمت برای…" />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="چه کسانی می‌توانند (هر خط یک مورد)">
                      <Textarea rows={4} value={guideListText(guide.whoCanApply)} onChange={(e) => setGuideList('whoCanApply', e.target.value)} placeholder="افراد دارای…" />
                    </Field>
                    <Field label="آمادگی و مدارک (هر خط یک مورد)">
                      <Textarea rows={4} value={guideListText(guide.prepare)} onChange={(e) => setGuideList('prepare', e.target.value)} placeholder="کد ملی، شمارهٔ…" />
                    </Field>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="نکته‌ها (هر خط یک مورد)">
                      <Textarea rows={4} value={guideListText(guide.tips)} onChange={(e) => setGuideList('tips', e.target.value)} />
                    </Field>
                    <Field label="هشدارها (هر خط یک مورد)">
                      <Textarea rows={4} value={guideListText(guide.warnings)} onChange={(e) => setGuideList('warnings', e.target.value)} />
                    </Field>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="توضیح زمان انجام">
                      <Input value={guide.durationNote} onChange={(e) => setGuide({ durationNote: e.target.value })} maxLength={500} />
                    </Field>
                    <Field label="توضیح هزینه">
                      <Input value={guide.costNote} onChange={(e) => setGuide({ costNote: e.target.value })} maxLength={500} />
                    </Field>
                  </div>
                </div>
              </Card>

              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <h2 className="text-sm font-bold text-navy-900">مراحل انجام کار</h2>
                  <Button size="sm" variant="ghost" onClick={addGuideStep}><Plus className="size-4" /> افزودن مرحله</Button>
                </div>
                <div className="mt-4 space-y-3">
                  {(guide.steps ?? []).map((step: any, index: number) => (
                    <div key={index} className="rounded-2xl border border-line p-4">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-navy-700">مرحله {faNum(index + 1)}</span>
                        <div className="flex items-center gap-1">
                          <button type="button" className="rounded-lg p-1.5 text-navy-500 hover:bg-surface-3" onClick={() => moveGuideStep(index, -1)} aria-label="بالا"><ArrowUp className="size-4" /></button>
                          <button type="button" className="rounded-lg p-1.5 text-navy-500 hover:bg-surface-3" onClick={() => moveGuideStep(index, 1)} aria-label="پایین"><ArrowDown className="size-4" /></button>
                          <button type="button" className="rounded-lg p-1.5 text-rose-700 hover:bg-rose-50" onClick={() => removeGuideStep(index)} aria-label="حذف"><Trash2 className="size-4" /></button>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <Field label="عنوان مرحله">
                          <Input value={step.title ?? ''} onChange={(e) => updateGuideStep(index, { title: e.target.value })} maxLength={200} />
                        </Field>
                        <Field label="توضیح مرحله (اختیاری)">
                          <Textarea rows={2} value={step.description ?? ''} onChange={(e) => updateGuideStep(index, { description: e.target.value })} maxLength={1000} />
                        </Field>
                      </div>
                    </div>
                  ))}
                  {(guide.steps ?? []).length === 0 && (
                    <p className="rounded-xl bg-surface-3 px-4 py-6 text-center text-xs text-navy-500">هنوز مرحله‌ای برای راهنما ثبت نشده است.</p>
                  )}
                </div>
              </Card>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <Card>
            <h2 className="mb-2 text-sm font-bold text-navy-900">پیش‌نمایش کارت</h2>
            <div className="rounded-xl border border-line p-4">
              <Badge tone="info">{categories.find((c) => c.id === service.categoryId)?.title ?? 'بدون دسته'}</Badge>
              <p className="mt-2 font-semibold text-navy-900">{service.title || 'عنوان خدمت'}</p>
              <p className="mt-1 line-clamp-2 text-xs text-navy-500">{service.summary || 'خلاصه خدمت…'}</p>
              <div className="mt-3 flex items-center justify-between border-t border-navy-900/5 pt-2 text-xs">
                <span className="text-navy-500">{formatDuration(service.estimatedMinutes, service.estimatedDays)}</span>
                <span className="font-semibold">{servicePrice(Math.round(service.baseFee * (1 - (service.discountPercent || 0) / 100)))}</span>
              </div>
            </div>
            <div className="mt-3 space-y-1.5 text-[11px] text-navy-500">
              <p>• کاتالوگ: {service.isPublished ? 'نمایش داده می‌شود' : 'پنهان است'}</p>
              <p>• پذیرش: {service.acceptingRequests ? 'فعال' : 'متوقف'}</p>
              <p>• مدارک الزامی: {faNum(service.documents.filter((d: DocItem) => d.required).length)}</p>
              <p>• سئو: {seo.metaTitle || seo.metaDescription ? 'عنوان/توضیح اختصاصی' : 'پیش‌فرض'}</p>
              <p>• FAQ سئو: {faNum((seo.faq ?? []).filter((f: any) => f?.question && f?.answer).length)} سؤال</p>
            </div>
          </Card>

          <Card>
            <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy-900"><AlertTriangle className="size-4 text-amber-700" /> یادآوری</h2>
            <p className="text-[11px] leading-6 text-navy-600">
              هزینه‌ها و شرایط خدمات دولتی باید از منبع رسمی همان دستگاه تأیید شود. مقادیر نمونه را قبل از انتشار عمومی
              با تعرفه رسمی جایگزین کنید و گزینه «هزینه/شرایط نمونه است» را خاموش کنید.
            </p>
          </Card>

          {!isNew && (
            <Card>
              <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy-900"><Copy className="size-4" /> نشانی عمومی</h2>
              <code dir="ltr" className="block break-all rounded-lg bg-surface-3 p-2 text-[11px] text-navy-700">/services/{service.slug}</code>
            </Card>
          )}
        </div>
      </div>
    </AppShell>
  );
}


/* ------------------ اکسل کامل خدمات: گزارش پیش‌نمایش بخش‌ها ------------------ */

const FULL_SECTION_LABELS: Record<string, string> = {
  base: 'اطلاعات پایه', pricing: 'قیمت و زمان', policy: 'تنظیمات و خط‌مشی', form: 'فیلدهای فرم',
  documents: 'مدارک لازم', workflow: 'گردش کار', seo: 'سئو', faq: 'پرسش‌های متداول', guide: 'راهنمای خدمت',
};

function FullImportPreview({ preview }: { preview: any }) {
  const changes: any[] = preview.changes ?? [];
  const errors: any[] = preview.errors ?? [];
  const warnings: any[] = preview.warnings ?? [];
  const creates: any[] = preview.creates ?? [];
  const sections: string[] = preview.sections ?? [];
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap gap-2">
        <Badge tone="info">کل ردیف‌های فایل: {faNum(preview.totalRows ?? 0)}</Badge>
        <Badge tone={preview.changed ? 'warning' : 'default'}>به‌روزرسانی: {faNum(preview.changed ?? 0)}</Badge>
        <Badge tone={preview.created ? 'success' : 'default'}>خدمت تازه: {faNum(preview.created ?? 0)}</Badge>
        <Badge tone="default">بدون تغییر: {faNum(preview.unchanged ?? 0)}</Badge>
        {errors.length > 0 && <Badge tone="danger">خطا: {faNum(errors.length)}</Badge>}
        {warnings.length > 0 && <Badge tone="warning">هشدار: {faNum(warnings.length)}</Badge>}
      </div>

      {sections.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-navy-500">بخش‌های تشخیص‌داده‌شده از سرستون‌ها:</span>
          {sections.map((section) => (
            <Badge key={section} tone="info">{FULL_SECTION_LABELS[section] ?? section}</Badge>
          ))}
        </div>
      )}

      <p className="text-[11px] leading-5 text-navy-500">
        بخش هر برگه خودکار از سرستون‌ها تشخیص داده شد. سلول خالی یعنی «بدون تغییر». اسلاگی که در کاتالوگ نیست و در برگهٔ
        «اطلاعات پایه» عنوان معتبر دارد، خدمت تازه می‌سازد.
        {errors.length > 0
          ? ' چون فایل خطا دارد، دکمهٔ اعمال غیرفعال است؛ فایل را اصلاح و دوباره بارگذاری کنید.'
          : ' پیش از اعمال، یک نسخهٔ پشتیبان فقط‌دیتابیس به‌صورت خودکار ساخته می‌شود.'}
      </p>

      {errors.length > 0 && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
          <p className="mb-1 flex items-center gap-1 font-medium text-rose-800"><AlertTriangle className="size-4" /> خطاها (هیچ چیزی اعمال نمی‌شود)</p>
          <ul className="max-h-44 list-disc space-y-1 overflow-y-auto pr-5 text-[12px] text-rose-900">
            {errors.slice(0, 20).map((error: any, index: number) => (
              <li key={index}>ردیف {faNum(error.row)}{error.slug ? ` — «${error.slug}»` : ''}: {error.message}</li>
            ))}
            {errors.length > 20 && <li>…و {faNum(errors.length - 20)} خطای دیگر</li>}
          </ul>
        </div>
      )}

      {creates.length > 0 && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
          <p className="mb-1 font-medium text-emerald-800">خدمت‌های تازه‌ای که ساخته می‌شوند ({faNum(creates.length)}):</p>
          <ul className="max-h-32 list-disc space-y-1 overflow-y-auto pr-5 text-[12px] text-emerald-900">
            {creates.slice(0, 15).map((item: any) => (
              <li key={item.slug}>{item.title} <span className="text-[10px] text-emerald-700" dir="ltr">({item.slug})</span></li>
            ))}
            {creates.length > 15 && <li>…و {faNum(creates.length - 15)} مورد دیگر</li>}
          </ul>
        </div>
      )}

      {changes.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-line">
          <table className="w-full text-[12px]">
            <thead className="bg-surface-3 text-navy-600">
              <tr><th className="px-3 py-2 text-right font-medium">خدمت</th><th className="px-3 py-2 text-right font-medium">تغییرات</th></tr>
            </thead>
            <tbody>
              {changes.filter((change: any) => (change.fields?.length ?? 0) > 0).slice(0, 50).map((change: any) => (
                <tr key={change.slug} className="border-t border-line align-top">
                  <td className="px-3 py-2">
                    <div className="font-medium text-navy-800">{change.title}</div>
                    <div className="text-[10px] text-navy-400" dir="ltr">{change.slug}</div>
                  </td>
                  <td className="px-3 py-2">
                    {change.fields?.map((field: any, index: number) => (
                      <div key={index} className="flex flex-wrap items-baseline gap-1">
                        <span className="text-navy-500">{field.label}:</span>
                        <span className="text-navy-400 line-through decoration-navy-300">{String(field.from)}</span>
                        <span className="font-medium text-navy-900">← {String(field.to)}</span>
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {(preview.truncatedChanges || changes.length > 50) && (
            <p className="border-t border-line bg-surface-3 px-3 py-1.5 text-center text-[10px] text-navy-500">بخشی از تغییرات فهرست شده‌اند؛ همهٔ آن‌ها اعمال خواهند شد.</p>
          )}
        </div>
      )}

      {changes.filter((change: any) => (change.fields?.length ?? 0) > 0).length === 0 && creates.length === 0 && errors.length === 0 && (
        <p className="rounded-xl border border-line bg-surface-3 p-4 text-center text-navy-600">هیچ تغییری نسبت به وضعیت فعلی پیدا نشد.</p>
      )}
    </div>
  );
}

/* --------------------- اکسل قیمت و زمان خدمات: گزارش پیش‌نمایش --------------------- */

function ImportExcelPreview({ preview }: { preview: any }) {
  const changes: any[] = preview.changes ?? [];
  const errors: any[] = preview.errors ?? [];
  const warnings: any[] = preview.warnings ?? [];
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap gap-2">
        <Badge tone="info">کل ردیف‌های فایل: {faNum(preview.totalRows ?? 0)}</Badge>
        <Badge tone={changes.length || preview.changed ? 'warning' : 'default'}>تغییر: {faNum(preview.changed ?? 0)}</Badge>
        <Badge tone="default">بدون تغییر: {faNum(preview.unchanged ?? 0)}</Badge>
        {errors.length > 0 && <Badge tone="danger">خطا: {faNum(errors.length)}</Badge>}
        {warnings.length > 0 && <Badge tone="warning">هشدار: {faNum(warnings.length)}</Badge>}
      </div>

      <p className="text-[11px] leading-5 text-navy-500">
        فقط ستون‌های «قیمت پایه، تخفیف، مدت انجام و تنظیمات حالت فوری» از فایل خوانده می‌شوند؛ بقیه بخش‌های خدمت دست‌نخورده می‌مانند.
        {errors.length > 0
          ? ' چون فایل خطا دارد، دکمهٔ اعمال غیرفعال است؛ فایل را اصلاح و دوباره بارگذاری کنید.'
          : ' پیش از اعمال، یک نسخهٔ پشتیبان فقط‌دیتابیس به‌صورت خودکار ساخته می‌شود.'}
      </p>

      {errors.length > 0 && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
          <p className="mb-1 flex items-center gap-1 font-medium text-rose-800"><AlertTriangle className="size-4" /> خطاها (هیچ تغییری اعمال نمی‌شود)</p>
          <ul className="max-h-44 list-disc space-y-1 overflow-y-auto pr-5 text-[12px] text-rose-900">
            {errors.slice(0, 20).map((error: any, index: number) => (
              <li key={index}>ردیف {faNum(error.row)}{error.slug ? ` — «${error.slug}»` : ''}: {error.message}</li>
            ))}
            {errors.length > 20 && <li>…و {faNum(errors.length - 20)} خطای دیگر</li>}
          </ul>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
          <p className="mb-1 flex items-center gap-1 font-medium text-amber-800"><AlertTriangle className="size-4" /> هشدارها (اعمال را متوقف نمی‌کنند)</p>
          <ul className="max-h-28 list-disc space-y-1 overflow-y-auto pr-5 text-[12px] text-amber-900">
            {warnings.slice(0, 10).map((warning: any, index: number) => (
              <li key={index}>ردیف {faNum(warning.row)} — «{warning.slug}»: {warning.message}</li>
            ))}
            {warnings.length > 10 && <li>…و {faNum(warnings.length - 10)} هشدار دیگر</li>}
          </ul>
        </div>
      )}

      {changes.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-line">
          <table className="w-full text-[12px]">
            <thead className="bg-surface-3 text-navy-600">
              <tr><th className="px-3 py-2 text-right font-medium">خدمت</th><th className="px-3 py-2 text-right font-medium">تغییرات</th></tr>
            </thead>
            <tbody>
              {changes.slice(0, 50).map((change: any) => (
                <tr key={change.row} className="border-t border-line align-top">
                  <td className="px-3 py-2">
                    <div className="font-medium text-navy-800">{change.title}</div>
                    <div className="text-[10px] text-navy-400" dir="ltr">{change.slug}</div>
                  </td>
                  <td className="px-3 py-2">
                    {change.fields?.map((field: any, index: number) => (
                      <div key={index} className="flex flex-wrap items-baseline gap-1">
                        <span className="text-navy-500">{field.label}:</span>
                        <span className="text-navy-400 line-through decoration-navy-300">{String(field.from)}</span>
                        <span className="font-medium text-navy-900">← {String(field.to)}</span>
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {(preview.truncatedChanges || changes.length > 50) && (
            <p className="border-t border-line bg-surface-3 px-3 py-1.5 text-center text-[10px] text-navy-500">بخشی از تغییرات فهرست شده‌اند؛ همهٔ آن‌ها اعمال خواهند شد.</p>
          )}
        </div>
      )}

      {changes.length === 0 && errors.length === 0 && (
        <p className="rounded-xl border border-line bg-surface-3 p-4 text-center text-navy-600">هیچ تغییری نسبت به وضعیت فعلی پیدا نشد.</p>
      )}
    </div>
  );
}
