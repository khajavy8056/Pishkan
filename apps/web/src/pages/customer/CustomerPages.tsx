import { MobileVerification } from '../../components/mobile-verification';
import { EmailVerification, EmailAlarmPrefs } from '../../components/email-card';
import { AppStoreButtons } from '../../components/app-store-buttons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ClipboardList, Wallet, MessageSquare, User, Sparkles, UploadCloud, Download, CheckCircle2,
  Clock, FileText, Send, Plus, CreditCard, ReceiptText, ShieldCheck, AlertTriangle, Trash2, Landmark,
  BellRing, ChevronLeft, ChevronRight, ArrowLeft, Headset, History, ListChecks, Megaphone, Star,
} from 'lucide-react';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import { fireTourHint } from '../../lib/tours';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Loading, Modal, Select, StatCard, StatusBadge, Textarea, WelcomePanel, useToast } from '../../components/ui';
import { DocumentViewer, FileSummary, FileThumbnail } from '../../components/documents';
import { api, ApiFailure } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { faDate, faDateTime, faNum, relative, requestAmount, rial, STATUS_LABELS } from '../../lib/format';
import { parseListSetting, useSite, type FormField } from '../../lib/site';
import { useBrand } from '../../lib/brand';
import { ANDROID_APK_PATH } from '../../lib/android-app';
import { CategoryArt, CategoryIcon, PhoneMockup, ShieldArt, Tilt } from '../../components/visual';
import { availableRequestDocumentRequirements, defaultRequestDocumentRequirementKey, requestDocumentRequirements } from '../../lib/request-documents';
import { ThemeSegmented } from '../../lib/theme';
import { clearReferral, getReferral, saveReferral } from '../../lib/referral';
import { DynamicField } from '../public/Services';
import { useGatewaySelection } from '../../components/GatewaySelection';
import { JalaliDateField } from '../../components/JalaliDateField';

/* ------------------------------- dashboard -------------------------------- */

export function CustomerDashboard() {
  const { user } = useAuth();
  const { site, setting } = useSite();
  const brand = useBrand();
  const [data, setData] = useState<any>(null);
  const [wallet, setWallet] = useState<{ balance: number; enabled: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [slide, setSlide] = useState(0);
  const [heroHover, setHeroHover] = useState(false);

  const load = () => {
    setLoading(true);
    api.get<{ data: any }>('/api/dashboard/summary')
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت داشبورد'))
      .finally(() => setLoading(false));
    api.get<{ data: any }>('/api/wallet/my')
      .then((res) => setWallet({ balance: Number(res.data?.balance ?? 0), enabled: res.data?.enabled !== false }))
      .catch(() => setWallet(null));
  };
  useEffect(load, []);

  const announcements = parseListSetting<{ title: string; date?: string; link?: string }>(setting('landing.announcements'), [])
    .filter((item) => item?.title);
  const noticeItems: { title: string; meta: string; link?: string }[] = announcements.length > 0
    ? announcements.slice(0, 3).map((item) => ({ title: item.title, meta: item.date ?? '', link: item.link }))
    : (data?.notifications ?? []).slice(0, 3).map((n: any) => ({
      title: n.title,
      meta: relative(n.createdAt),
      link: typeof n.link === 'string' && n.link.startsWith('/') ? n.link : undefined,
    }));
  const slideCount = 1 + (noticeItems.length > 0 ? 1 : 0) + (wallet ? 1 : 0);

  useEffect(() => {
    if (slideCount < 2 || heroHover) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const timer = setInterval(() => setSlide((v) => (v + 1) % slideCount), 7000);
    return () => clearInterval(timer);
  }, [slideCount, heroHover]);

  if (loading) return <AppShell variant="customer"><Loading rows={4} /></AppShell>;
  if (error) return <AppShell variant="customer"><ErrorState message={error} onRetry={load} /></AppShell>;

  const noticeIcons = [<Megaphone className="size-5" />, <Star className="size-5" />, <BellRing className="size-5" />];
  const showApp = setting('landing.show_app_section') !== 'false';
  const appUrl = ANDROID_APK_PATH;
  const quickCategories = (site?.categories ?? []).slice(0, 6);

  const slides: { key: string; title: string; sub?: string; text?: string; ctaTo: string; ctaLabel: string }[] = [
    {
      key: 'greet',
      title: `سلام ${user?.fullName ?? 'کاربر'} عزیز!`,
      sub: `به ${brand.name} خوش آمدید`,
      text: setting('site.welcome_message') || 'همراه شما در انجام امور اداری و خدمات دولتی',
      ctaTo: '/app/services',
      ctaLabel: 'ثبت درخواست جدید',
    },
  ];
  if (noticeItems.length > 0) {
    slides.push({
      key: 'notice',
      title: 'تازه‌ترین اطلاعیه',
      sub: noticeItems[0].title,
      text: noticeItems[0].meta || 'برای مشاهدهٔ جزئیات، روی دکمهٔ زیر کلیک کنید.',
      ctaTo: noticeItems[0].link ?? '/app/requests',
      ctaLabel: noticeItems[0].link ? 'مشاهده' : 'پیگیری درخواست‌ها',
    });
  }
  if (wallet) {
    slides.push({
      key: 'wallet',
      title: 'کیف پول شما',
      sub: `موجودی: ${rial(wallet.balance)}`,
      text: 'پرداخت هزینهٔ خدمات از کیف پول، سریع و بدون درگاه است.',
      ctaTo: '/app/wallet',
      ctaLabel: 'شارژ کیف پول',
    });
  }
  const activeSlide = Math.min(slide, slides.length - 1);
  const hero = slides[activeSlide];

  return (
    <AppShell variant="customer">
      {/* ------------------------------ hero ------------------------------ */}
      <section
        className="relative mb-6 overflow-hidden rounded-[2rem] shadow-soft ring-1 ring-line"
        onMouseEnter={() => setHeroHover(true)}
        onMouseLeave={() => setHeroHover(false)}
        aria-label="خوشامد"
      >
        <img src={brand.panelHero} alt="" aria-hidden="true" className="absolute inset-0 size-full object-cover" />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-l from-surface/95 via-surface/85 to-surface/35 sm:via-surface/70 sm:to-transparent"
        />

        <div className="relative flex min-h-[15rem] items-center sm:min-h-[16.5rem]">
          <div key={hero.key} className={clsx('animate-pop max-w-xl p-6 sm:p-9', slides.length > 1 && 'pb-16 sm:pb-9')}>
            <h1 className="text-[1.65rem] leading-[1.45] font-black tracking-tight text-navy-950 sm:text-4xl sm:leading-[1.4]">{hero.title}</h1>
            {hero.sub && <p className="mt-1.5 text-base font-extrabold text-navy-900 sm:text-lg">{hero.sub}</p>}
            {hero.text && <p className="mt-2 max-w-md text-[13px] leading-7 text-navy-600 sm:text-sm">{hero.text}</p>}
            <Link to={hero.ctaTo} className="btn-primary btn-lg animate-shine mt-5">
              {hero.ctaLabel} <ArrowLeft className="size-5" />
            </Link>
          </div>
        </div>

        <ShieldArt className="animate-floaty absolute bottom-7 left-[42%] hidden w-20 lg:block xl:left-[40%]" />

        {slides.length > 1 && (
          <div className="absolute bottom-4 left-5 flex items-center gap-2">
            <button
              type="button"
              aria-label="اسلاید قبلی"
              onClick={() => setSlide((activeSlide - 1 + slides.length) % slides.length)}
              className="grid size-9 place-items-center rounded-full bg-surface/90 text-navy-900 shadow-lg ring-1 ring-line backdrop-blur transition hover:scale-105 hover:bg-surface"
            >
              <ChevronRight className="size-5" />
            </button>
            <span className="flex items-center gap-1.5 rounded-full bg-surface/80 px-2.5 py-2 shadow ring-1 ring-line backdrop-blur">
              {slides.map((item, index) => (
                <button
                  key={item.key}
                  type="button"
                  aria-label={`اسلاید ${faNum(index + 1)}`}
                  aria-current={index === activeSlide}
                  onClick={() => setSlide(index)}
                  className={clsx('h-2 rounded-full transition-all', index === activeSlide ? 'w-5 bg-brand-600' : 'w-2 bg-navy-300 hover:bg-navy-400')}
                />
              ))}
            </span>
            <button
              type="button"
              aria-label="اسلاید بعدی"
              onClick={() => setSlide((activeSlide + 1) % slides.length)}
              className="grid size-9 place-items-center rounded-full bg-surface/90 text-navy-900 shadow-lg ring-1 ring-line backdrop-blur transition hover:scale-105 hover:bg-surface"
            >
              <ChevronLeft className="size-5" />
            </button>
          </div>
        )}
      </section>

      {/* -------------------------- quick access -------------------------- */}
      {quickCategories.length > 0 && (
        <section aria-label="دسترسی سریع به خدمات" className="mb-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-black text-navy-900">دسترسی سریع به خدمات</h2>
            <Link to="/app/services" className="text-xs font-bold text-accent hover:underline">همهٔ خدمات</Link>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-6">
            {quickCategories.map((category) => (
              <Link
                key={category.id}
                to={`/app/services?category=${category.slug}`}
                className="group relative rounded-[1.5rem] bg-surface p-3.5 pb-10 text-center shadow-soft ring-1 ring-line transition duration-300 hover:-translate-y-1.5 hover:shadow-xl sm:rounded-[1.7rem] sm:p-4 sm:pb-10"
              >
                <CategoryArt name={category.icon} color={category.color} className="mx-auto size-16 transition duration-300 group-hover:scale-110 group-hover:-rotate-3 sm:size-[4.4rem]" glyphClassName="size-9" />
                <span className="mt-3 block whitespace-normal break-words text-xs leading-5 font-bold text-navy-900">{category.title}</span>
                <span className="absolute bottom-3 left-3 grid size-5.5 place-items-center rounded-full bg-surface-3 text-brand-700 ring-1 ring-line transition group-hover:-translate-x-0.5">
                  <ChevronLeft className="size-3.5" />
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* ---------------------- wallet + latest requests ------------------- */}
      <div className="grid gap-5 lg:grid-cols-5">
        <div className="space-y-5 lg:col-span-2">
          <Card className="relative overflow-hidden">
            <div aria-hidden="true" className="pointer-events-none absolute -top-16 -left-12 size-44 rounded-full bg-brand-400/15 blur-3xl" />
            <div className="relative">
              <div className="mb-1 flex items-center justify-between">
                <h2 className="font-black text-navy-900">کیف پول شما</h2>
                <Link to="/app/wallet" className="text-xs font-bold text-accent hover:underline">مشاهدهٔ جزئیات</Link>
              </div>
              <div className="mt-1 flex items-center gap-4">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-navy-500">موجودی کیف پول</p>
                  <p className="mt-1.5 text-[1.6rem] leading-9 font-black tracking-tight text-navy-950">
                    {wallet ? rial(wallet.balance) : '—'}
                  </p>
                  {Number(data.stats.outstandingAmount ?? 0) > 0 && (
                    <p className="mt-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-amber-800">
                      <AlertTriangle className="size-3.5 shrink-0" /> ماندهٔ پرداخت پرونده‌ها: {rial(data.stats.outstandingAmount)}
                    </p>
                  )}
                </div>
                <Tilt maxX={8} maxY={10} className="w-28 shrink-0 sm:w-32">
                  <img src="/images/wallet-3d.jpg" alt="کیف پول" loading="lazy" className="animate-bob aspect-square w-full rounded-[1.6rem] object-cover shadow-lg ring-1 ring-line" />
                </Tilt>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link to="/app/wallet" className="btn-primary btn-sm min-w-[8rem] flex-1 justify-center"><Plus className="size-4" /> شارژ کیف پول</Link>
                <Link to="/app/wallet" className="btn-ghost btn-sm min-w-[8rem] flex-1 justify-center"><History className="size-4" /> تاریخچهٔ تراکنش‌ها</Link>
              </div>
            </div>
          </Card>

          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-black text-navy-900">فاکتورهای اخیر</h2>
              <Link to="/app/invoices" className="text-xs font-bold text-accent hover:underline">همهٔ فاکتورها</Link>
            </div>
            {data.invoices.length === 0 && <p className="text-sm text-navy-400">فاکتوری ندارید.</p>}
            <div className="space-y-2">
              {data.invoices.slice(0, 3).map((invoice: any) => (
                <Link key={invoice.id} to="/app/invoices" className="flex items-center justify-between gap-2 rounded-2xl bg-surface-3 px-3.5 py-2.5 transition hover:bg-brand-50">
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-navy-900">{invoice.title}</span>
                    <span className="block text-[10px] text-navy-500">{invoice.number}</span>
                  </span>
                  <span className="shrink-0 text-left">
                    <span className="block text-xs font-black text-navy-900">{rial(invoice.total)}</span>
                    <StatusBadge status={invoice.status} />
                  </span>
                </Link>
              ))}
            </div>
          </Card>
        </div>

        <Card className="lg:col-span-3">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-black text-navy-900">آخرین درخواست‌های شما</h2>
            <Link to="/app/requests" className="text-xs font-bold text-accent hover:underline">مشاهدهٔ همه</Link>
          </div>
          {data.recentRequests.length === 0 ? (
            <EmptyState title="هنوز درخواستی ثبت نکرده‌اید" description="از دسترسی سریع بالا یا فهرست خدمات، خدمت مورد نظر را انتخاب کنید."
              action={<Link to="/app/services" className="btn-primary btn-sm">مشاهدهٔ خدمات</Link>} />
          ) : (
            <div className="space-y-2.5">
              {data.recentRequests.map((request: any) => (
                <Link
                  key={request.id}
                  to={`/app/requests/${request.id}`}
                  className="group flex items-center gap-3 rounded-3xl bg-surface-2 px-4 py-3 ring-1 ring-line transition duration-300 hover:-translate-y-0.5 hover:bg-surface hover:shadow-md"
                >
                  <CategoryArt name={request.categoryIcon ?? request.serviceIcon} color={request.categoryColor} className="size-12 rounded-[1rem] transition group-hover:scale-105" glyphClassName="size-6" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-navy-900">{request.serviceTitle}{request.preRegistration && <span className="ms-2 badge bg-fuchsia-100 text-fuchsia-800">پیش‌ثبت‌نام</span>}</span>
                    <span className="mt-0.5 block text-[11px] text-navy-500">{faDateTime(request.createdAt)} • کد پیگیری {request.trackingCode}</span>
                  </span>
                  <StatusBadge status={request.status} label={request.statusLabel} />
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* ---------------------- app promo + announcements -------------------- */}
      <div className="mt-5 grid gap-5 lg:grid-cols-5">
        {showApp ? (
          <section
            className="relative overflow-hidden rounded-[1.4rem] text-white shadow-soft ring-1 ring-brand-700/40 lg:col-span-3"
            style={{ background: 'linear-gradient(120deg, #1e40af 0%, #2563eb 48%, #38bdf8 118%)' }}
            aria-label="اپلیکیشن موبایل"
          >
            <div aria-hidden="true" className="pointer-events-none absolute -top-24 left-[16%] size-60 rounded-full bg-white/15 blur-3xl" />
            <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 -left-10 size-64 rounded-full border-[14px] border-white/10" />
            <div className="relative grid items-center gap-4 p-6 sm:grid-cols-[1fr_auto] sm:p-7">
              <div>
                <h2 className="text-lg font-black sm:text-xl">{setting('landing.app_title') || `اپلیکیشن اندروید ${brand.name}`}</h2>
                <p className="mt-1.5 max-w-md text-xs leading-6 text-white/80">{setting('landing.app_text') || 'دسترسی سریع و آسان به خدمات در دستان شما'}</p>
                <ul className="mt-4 space-y-2 text-[13px] font-semibold">
                  {['ثبت درخواست‌ها', 'پیگیری پرونده‌ها', 'پرداخت آنلاین'].map((text) => (
                    <li key={text} className="flex items-center gap-2">
                      <span className="grid size-5 place-items-center rounded-full bg-emerald-400 text-[#064e3b]"><CheckCircle2 className="size-3.5" /></span>
                      {text}
                    </li>
                  ))}
                </ul>
                <AppStoreButtons
                  links={{
                    direct: appUrl || undefined,
                    bazaar: setting('landing.app_bazaar_url') || undefined,
                    myket: setting('landing.app_myket_url') || undefined,
                    directLabel: setting('landing.app_button_label') || 'دانلود مستقیم',
                    showComingSoon: setting('landing.app_coming_soon') !== 'false',
                  }}
                  className="mt-5 max-w-md"
                />
              </div>
              <div className="mx-auto hidden rotate-[7deg] sm:block">
                <Tilt maxX={8} maxY={10}>
                  <div className="w-36 lg:w-44">
                    <PhoneMockup />
                  </div>
                </Tilt>
              </div>
            </div>
            <img
              src="/images/android-mascot.jpg"
              alt="ربات اندروید"
              loading="lazy"
              className="animate-floaty-slow absolute -bottom-3 left-4 hidden w-20 rounded-[1.3rem] shadow-2xl ring-4 ring-white/25 md:block"
            />
          </section>
        ) : (
          <Card className="lg:col-span-3">
            <h2 className="mb-3 font-black text-navy-900">خدمات پرکاربرد</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {(data.popularServices ?? []).slice(0, 4).map((service: any) => (
                <Link key={service.id} to={`/app/services/${service.slug}`} className="rounded-3xl bg-surface-2 p-4 ring-1 ring-line transition hover:bg-brand-50">
                  <p className="text-sm font-bold text-navy-900">{service.title}</p>
                  <p className="mt-1 line-clamp-2 text-xs leading-5 text-navy-500">{service.summary}</p>
                </Link>
              ))}
            </div>
          </Card>
        )}

        <Card className="lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-black text-navy-900">آخرین اطلاعیه‌ها</h2>
            <Link to="/app/profile" className="text-xs font-bold text-accent hover:underline">مشاهدهٔ همه</Link>
          </div>
          {noticeItems.length === 0 && <p className="text-sm text-navy-400">اطلاعیه‌ای نیست.</p>}
          <div className="space-y-2.5">
            {noticeItems.map((item, index) => {
              const inner = (
                <>
                  <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-sky-400 to-brand-600 text-white shadow-md shadow-brand-600/25">
                    {noticeIcons[index % noticeIcons.length]}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-bold text-navy-900">{item.title}</span>
                    {item.meta && <span className="mt-0.5 block text-[11px] text-navy-400">{item.meta}</span>}
                  </span>
                </>
              );
              const cls = 'flex items-center gap-3 rounded-3xl bg-surface-2 px-3.5 py-3 ring-1 ring-line';
              return item.link ? (
                <Link key={`${item.title}-${index}`} to={item.link} className={clsx(cls, 'transition hover:bg-brand-50')}>{inner}</Link>
              ) : (
                <div key={`${item.title}-${index}`} className={cls}>{inner}</div>
              );
            })}
          </div>
        </Card>
      </div>

      {/* ----------------------------- trust strip ------------------------- */}
      <footer className="mt-6 flex flex-wrap items-center gap-3 rounded-[1.4rem] bg-surface px-4 py-3.5 shadow-soft ring-1 ring-line sm:px-5">
        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-navy-700">
          <span className="flex items-center gap-2 rounded-full bg-surface-2 px-3.5 py-2 ring-1 ring-line"><Landmark className="size-4 text-brand-600" /> سامانهٔ هوشمند خدمات دولتی</span>
          <span className="flex items-center gap-2 rounded-full bg-surface-2 px-3.5 py-2 ring-1 ring-line"><ShieldCheck className="size-4 text-emerald-600" /> امنیت و اعتماد</span>
          <span className="flex items-center gap-2 rounded-full bg-surface-2 px-3.5 py-2 ring-1 ring-line"><Headset className="size-4 text-sky-600" /> پشتیبانی {setting('office.working_hours') || 'در تمام روزهای هفته'}</span>
        </div>
        <span className="ms-auto text-xs font-semibold text-navy-400">{brand.name} | همراه شما، در مسیر خدمات بهتر</span>
      </footer>
    </AppShell>
  );
}

/* -------------------------------- requests -------------------------------- */

export function CustomerRequests() {
  const [params, setParams] = useSearchParams();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const group = params.get('group') ?? 'all';
  // `group` is mirrored into the URL so links/back-navigation keep the filter.
  const setGroup = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('group', value);
    setParams(next, { replace: true });
    setPage(1);
  };

  useEffect(() => {
    setLoading(true);
    api.list<any>('/api/requests', { group, page, pageSize: 10 })
      .then((res) => { setItems(res.data); setTotal(res.total); })
      .finally(() => setLoading(false));
  }, [group, page]);

  return (
    <AppShell variant="customer">
      <PageHeader title="درخواست‌های من" description="وضعیت هر پرونده، تاریخچه و مدارک را در یک نگاه ببینید."
        actions={<Link to="/app/services" className="btn-primary btn-sm"><Plus className="size-4" /> درخواست جدید</Link>} />

      <div className="mb-4 flex w-full gap-1 rounded-xl bg-surface p-1 ring-1 ring-line sm:w-fit">
        {[
          { key: 'all', label: 'همه' },
          { key: 'open', label: 'در جریان' },
          { key: 'closed', label: 'بسته‌شده' },
        ].map((tab) => (
          <button key={tab.key} onClick={() => setGroup(tab.key)}
            className={clsx('flex-1 rounded-lg px-4 py-2 text-sm transition sm:flex-initial sm:py-1.5', group === tab.key ? 'bg-brand-700 text-white' : 'text-navy-600 hover:bg-surface-3')}>
            {tab.label}
          </button>
        ))}
      </div>

      {loading && <Loading />}
      {!loading && items.length === 0 && (
        <EmptyState title="درخواستی در این دسته وجود ندارد" description="می‌توانید از میان خدمات، درخواست جدید ثبت کنید."
          action={<Link to="/app/services" className="btn-soft btn-sm">انتخاب خدمت</Link>} />
      )}

      <div className="space-y-3">
        {items.map((item) => (
          <Link key={item.id} to={`/app/requests/${item.id}`} className="card flex flex-wrap items-center justify-between gap-3 p-4 transition hover:shadow-lg">
            <div className="min-w-0">
              <p className="font-medium text-navy-900">{item.serviceTitle}</p>
              <p className="mt-0.5 text-xs text-navy-500">
                کد پیگیری {item.trackingCode} • ثبت {faDate(item.createdAt)}
                {item.assigneeName ? ` • کارشناس: ${item.assigneeName}` : ''}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <StatusBadge status={item.paymentStatus} />
              <StatusBadge status={item.status} label={item.statusLabel} />
            </div>
          </Link>
        ))}
      </div>

      {total > 10 && (
        <div className="mt-5 flex items-center justify-center gap-2">
          <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>قبلی</Button>
          <span className="text-sm text-navy-500">صفحه {faNum(page)}</span>
          <Button size="sm" variant="ghost" disabled={page * 10 >= total} onClick={() => setPage((p) => p + 1)}>بعدی</Button>
        </div>
      )}
    </AppShell>
  );
}

export function CustomerRequestDetail() {
  const { id } = useParams();
  const { notify } = useToast();
  const gatewaySelection = useGatewaySelection();
  const [request, setRequest] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [uploading, setUploading] = useState(false);
  const [paying, setPaying] = useState(false);
  const [viewer, setViewer] = useState<any>(null);
  const [reuseOpen, setReuseOpen] = useState(false);
  const [profileDocs, setProfileDocs] = useState<any[]>([]);
  const [reuseDocId, setReuseDocId] = useState('');
  const [reuseConfirm, setReuseConfirm] = useState(false);
  const [requirementKey, setRequirementKey] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [verificationConsent, setVerificationConsent] = useState(false);
  const [verificationBusy, setVerificationBusy] = useState(false);
  const verificationChallengeRef = useRef('');
  const fileInput = useRef<HTMLInputElement>(null);

  const load = (showLoading = true) => {
    if (showLoading) setLoading(true);
    api.get<{ data: any }>(`/api/requests/${id}`)
      .then((res) => { setRequest(res.data); setError(''); })
      .catch((err) => { if (showLoading) setError(err instanceof ApiFailure ? err.message : 'خطا'); })
      .finally(() => { if (showLoading) setLoading(false); });
  };
  useEffect(() => {
    const challengeId = request?.verificationCode?.id ?? '';
    const challengeStatus = request?.verificationCode?.status ?? '';
    if (verificationChallengeRef.current !== challengeId || challengeStatus !== 'requested') {
      setVerificationCode('');
      setVerificationConsent(false);
    }
    verificationChallengeRef.current = challengeId;
  }, [request?.verificationCode?.id, request?.verificationCode?.status]);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => load(false), 20_000);
    const refreshOnFocus = () => { if (document.visibilityState === 'visible') load(false); };
    window.addEventListener('focus', refreshOnFocus);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refreshOnFocus); };
  }, [id]);

  const addNote = async () => {
    if (!note.trim()) return;
    try {
      await api.post(`/api/requests/${id}/notes`, { message: note });
      setNote('');
      notify('یادداشت ثبت شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const submitVerificationCode = async () => {
    const challenge = request?.verificationCode;
    if (challenge?.status !== 'requested') return;
    if (!verificationConsent) { notify('برای ثبت کد، تأیید آگاهی از نوع و مجازبودن آن لازم است.', 'error'); return; }
    setVerificationBusy(true);
    try {
      await api.post(`/api/requests/${id}/verification-code/${challenge.id}/submit`, { code: verificationCode, consent: true });
      setVerificationCode('');
      setVerificationConsent(false);
      notify('کد در همین پرونده برای کارشناس مسئول ثبت شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ثبت کد ناموفق بود.', 'error');
      load(false);
    } finally {
      setVerificationBusy(false);
    }
  };

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const requirement = requestDocumentRequirements(request).find((item) => item.key === requirementKey);
      const documentQuality = Boolean(requirement && !requirement.key.startsWith('field:') && !/عکس (پرسنلی|شخصی)/.test(requirement.title));
      const uploaded = await api.upload<{ data: { id: string; name: string; processing: { status: string }; savingsPercent: number; notes?: string[] } }>(
        '/api/files/upload', file, { purpose: 'document', documentQuality: String(documentQuality) },
      );
      await api.post(`/api/requests/${id}/documents`, {
        fileId: uploaded.data.id,
        title: uploaded.data.name,
        requirementKey: requirementKey || undefined,
      });
      notify('مدرک بارگذاری شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بارگذاری', 'error');
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const openReuse = async () => {
    setReuseOpen(true);
    setReuseDocId('');
    setReuseConfirm(false);
    setRequirementKey(defaultRequestDocumentRequirementKey(request));
    try {
      const res = await api.get<{ data: any[] }>('/api/documents/mine');
      setProfileDocs(res.data.filter((doc) => doc.validity !== 'expired' && doc.status === 'approved'));
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در دریافت مدارک پروفایل', 'error');
      setProfileDocs([]);
    }
  };

  const submitReuse = async () => {
    if (!reuseDocId) { notify('یک مدرک را انتخاب کنید.', 'error'); return; }
    if (requestDocumentRequirements(request).length && !availableRequestDocumentRequirements(request).some((item) => item.key === requirementKey)) {
      notify('نیازمندی‌ای که برای این مدرک انتخاب شده دیگر قابل پیوست نیست.', 'error'); return;
    }
    const requirement = availableRequestDocumentRequirements(request).find((item) => item.key === requirementKey);
    if (!requirement?.documentType || !profileDocs.some(doc => doc.id === reuseDocId && doc.docType === requirement.documentType)) { notify('مدرک انتخاب‌شده با نوع نیازمندی سازگار نیست.', 'error'); return; }
    if (!reuseConfirm) { notify('تأیید استفاده از مدرک الزامی است.', 'error'); return; }
    setUploading(true);
    try {
      await api.post(`/api/requests/${id}/documents`, {
        customerDocumentId: reuseDocId,
        requirementKey: requirementKey || undefined,
        confirmReuse: true,
      });
      notify('مدرک پروفایل به پرونده پیوست شد.', 'success');
      setReuseOpen(false);
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در پیوست مدرک', 'error');
    } finally {
      setUploading(false);
    }
  };

  const pay = async (invoiceId: string) => {
    setPaying(true);
    try {
      const start = (provider?: string) => api.post<{ data: any }>(`/api/accounting/my/invoices/${invoiceId}/pay`, {
        clientPlatform: 'web', ...(provider ? { provider } : {}),
      });
      let res = await start();
      if (res.data.selectionRequired) {
        const provider = await gatewaySelection.chooseGateway(res.data.providers ?? []);
        if (!provider) return;
        res = await start(provider);
      }
      if (!res.data.paymentUrl) throw new Error('نشانی پرداخت دریافت نشد.');
      notify(res.data.message ?? 'در حال انتقال به درگاه پرداخت…', 'info');
      window.location.assign(res.data.paymentUrl);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : err instanceof Error ? err.message : 'خطا در شروع پرداخت', 'error');
    } finally {
      setPaying(false);
    }
  };

  const payFromWallet = async (invoiceId: string) => {
    setPaying(true);
    try {
      await api.post<{ data: any }>(`/api/wallet/my/invoices/${invoiceId}/pay`);
      notify('هزینه این فاکتور از کیف پول پرداخت شد.', 'success');
      load();
    } catch (err) {
      const details = err instanceof ApiFailure ? (err.details as any[] | undefined) : undefined;
      const shortage = Array.isArray(details) ? details.find((item) => item?.available !== undefined) : null;
      notify(shortage
        ? `موجودی کیف پول کافی نیست (موجودی ${rial(shortage.available)}).`
        : err instanceof ApiFailure ? err.message : 'پرداخت از کیف پول ناموفق بود', 'error');
    } finally {
      setPaying(false);
    }
  };

  const cancel = async () => {
    const reason = window.prompt('دلیل لغو درخواست را وارد کنید:');
    if (!reason) return;
    try {
      await api.post(`/api/requests/${id}/cancel`, { reason });
      notify('درخواست لغو شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  if (loading) return <AppShell variant="customer"><Loading /></AppShell>;
  if (error || !request) return <AppShell variant="customer"><ErrorState message={error || 'درخواست یافت نشد'} onRetry={load} /></AppShell>;

  const steps = request.workflow ?? [];
  const documentRequirements = requestDocumentRequirements(request);
  const availableDocumentRequirements = availableRequestDocumentRequirements(request);
  const canCancel = ['new', 'assigned', 'waiting_documents', 'waiting_customer'].includes(request.status);

  return (
    <AppShell variant="customer">
      <PageHeader
        title={request.serviceTitle}
        description={`کد پیگیری ${request.trackingCode} — ثبت‌شده در ${faDateTime(request.createdAt)}`}
        backTo="/app/requests"
        actions={
          <div className="flex gap-2">
            <Link to={`/app/messages?request=${request.id}`} className="btn-ghost btn-sm"><MessageSquare className="size-4" /> گفت‌وگو</Link>
            {canCancel && <Button size="sm" variant="danger" onClick={cancel}>لغو درخواست</Button>}
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={request.status} label={request.statusLabel} />
                <StatusBadge status={request.paymentStatus} />
                {request.preRegistration && <span className="badge bg-fuchsia-100 text-fuchsia-800 ring-1 ring-fuchsia-200">پیش‌ثبت‌نام تا {request.preRegistrationUntil ? faDate(request.preRegistrationUntil) : 'زمان شروع'}</span>}
                {request.estimatedCompletionAt && <span className="text-xs text-navy-500">برآورد پایان: {faDate(request.estimatedCompletionAt)}</span>}
                {request.deadlineAt && <span className="text-xs font-medium text-rose-700">مهلت قطعی: {faDate(request.deadlineAt)}</span>}
              </div>
              <span className="text-sm font-semibold text-navy-900">{requestAmount(request.total)}</span>
            </div>

            {steps.length > 0 && (
              <div className="mt-5">
                <div className="flex items-center justify-between text-[11px] text-navy-400">
                  <span>مراحل رسیدگی</span>
                  <span>{faNum(Math.min(request.currentStep + 1, steps.length))} از {faNum(steps.length)}</span>
                </div>
                <ol className="no-scrollbar mt-2 flex gap-1.5 overflow-x-auto pb-1 sm:overflow-visible sm:pb-0">
                  {steps.map((step: any, index: number) => (
                    <li key={step.title} className="min-w-[4.5rem] flex-1 sm:min-w-0">
                      <div className={clsx('h-1.5 rounded-full', index <= request.currentStep ? 'bg-brand-600' : 'bg-navy-100')} title={step.title} />
                      <p className="mt-1.5 line-clamp-1 text-[10px] text-navy-500">{step.title}</p>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </Card>

          {request.serviceRequiresVerificationCode && request.verificationCode && (
            <Card className="border-amber-200 bg-amber-50/60">
              <h2 className="mb-2 flex items-center gap-2 font-bold text-amber-950"><ShieldCheck className="size-4" /> کد تأییدِ لازم برای همین پرونده</h2>
              {request.verificationCode.status === 'requested' ? (
                <div className="space-y-3">
                  <p className="text-xs leading-6 text-amber-950">
                    کارشناس مسئول در مرحلهٔ «{request.verificationCode.stageTitle}» درخواست کد کرده است. فقط کدی را وارد کنید که برای اقدام همین خدمت و در همین زمان از سامانهٔ مقصد گرفته‌اید؛ کد ورود پیکشان، رمز ثابت، کد دسترسی، کد پیگیری یا کد خروجی خدمت نیست.
                  </p>
                  <Field label="کد یک‌بارمصرف" required hint="اگر پیام سامانهٔ مقصد می‌گوید کد را با دیگران به اشتراک نگذارید، آن را اینجا ثبت نکنید.">
                    <Input value={verificationCode} onChange={(event) => setVerificationCode(event.target.value)}
                      inputMode="numeric" autoComplete="one-time-code" maxLength={12} dir="ltr" className="text-left"
                      placeholder="کد پیامک‌شده برای همین اقدام" />
                  </Field>
                  <label className="flex items-start gap-2 rounded-xl bg-white/80 p-3 text-[11px] leading-6 text-amber-950 ring-1 ring-amber-200">
                    <input type="checkbox" className="mt-1 size-4" checked={verificationConsent} onChange={(event) => setVerificationConsent(event.target.checked)} />
                    <span>تأیید می‌کنم این کد برای اقدام مشخص همین پرونده صادر شده و ارائهٔ آن به کارشناس مجاز است؛ هیچ رمز ورود، کد رهگیری یا کدی را که سامانه صریحاً منع اشتراک آن را گفته ثبت نمی‌کنم.</span>
                  </label>
                  <Button size="sm" loading={verificationBusy} disabled={!verificationCode.trim() || !verificationConsent}
                    onClick={() => void submitVerificationCode()}>ثبت کد در پرونده</Button>
                  <p className="text-[10px] text-amber-800">درخواست در {faDateTime(request.verificationCode.requestedAt)} ثبت شده و تا {faDateTime(request.verificationCode.expiresAt)} معتبر است. کد در پیامک یا اعلان نمایش داده نمی‌شود.</p>
                </div>
              ) : request.verificationCode.status === 'submitted' ? (
                <p className="text-xs leading-6 text-amber-950">کد در پرونده ثبت شده است و فقط کارشناس مسئول یا مدیرِ مجاز دفتر می‌تواند برای ادامهٔ همین مرحله آن را ببیند. برای امنیت، در یادداشت یا گفت‌وگو دوباره نفرستید.</p>
              ) : (
                <p className="text-xs leading-6 text-amber-950">
                  {request.verificationCode.status === 'used' ? 'کارشناس ثبت کرده که کد برای همین مرحله استفاده شد.'
                    : request.verificationCode.status === 'invalidated' ? 'کارشناس ثبت کرده که کد پذیرفته نشد؛ اگر نیاز به کد تازه باشد، درخواست جدیدی در همین پرونده می‌بینید.'
                      : request.verificationCode.status === 'expired' ? 'مهلت این درخواست تمام شده است. اگر کار ادامه دارد، از کارشناس بخواهید درخواست تازه‌ای در همین پرونده ثبت کند.'
                        : 'این درخواست کد لغو شده است.'}
                </p>
              )}
            </Card>
          )}

          {(() => {
            const delivery = [...(request.events ?? [])].reverse().find((event: any) => event.type === 'delivery');
            if (!delivery) return null;
            const deliveredDocs = (request.documents ?? []).filter((doc: any) => doc.kind === 'staff' && doc.status === 'approved');
            return (
              <Card className="border-emerald-200 bg-emerald-50/60">
                <h2 className="mb-2 flex items-center gap-2 font-bold text-emerald-900">کار تحویل شد</h2>
                <p className="whitespace-pre-wrap text-sm leading-7 text-emerald-900">
                  {String(delivery.message ?? '').replace(/^تحویل نهایی به مشتری:\s*/, '')}
                </p>
                <p className="mt-1 text-[11px] text-emerald-700">{faDateTime(delivery.createdAt)}</p>
                {deliveredDocs.length > 0 && (
                  <div className="mt-3 space-y-1.5">
                    {deliveredDocs.map((doc: any) => (
                      <a key={doc.id} href={doc.file?.originalUrl ?? doc.file?.displayUrl} target="_blank" rel="noreferrer"
                        className="flex items-center gap-2 rounded-xl bg-surface/80 px-3 py-2 text-xs font-medium text-emerald-900 ring-1 ring-emerald-200 transition hover:bg-surface">
                        <FileText className="size-4 shrink-0 text-emerald-700" />
                        <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                        <span className="shrink-0 text-[10px] text-emerald-700">دریافت فایل</span>
                      </a>
                    ))}
                  </div>
                )}
              </Card>
            );
          })()}

          <Card>
            <h2 className="mb-4 font-bold text-navy-900">تاریخچه پرونده</h2>
            <ol className="relative space-y-4 border-r border-navy-100 pr-4">
              {request.events.map((event: any) => (
                <li key={event.id} className="relative">
                  <span className="absolute -right-[21px] top-1.5 size-2.5 rounded-full bg-brand-500 ring-4 ring-surface" />
                  <p className="text-sm text-navy-800">{event.message}</p>
                  <p className="mt-0.5 text-[11px] text-navy-400">
                    {faDateTime(event.createdAt)} {event.actorName ? `• ${event.actorName}` : ''}
                  </p>
                </li>
              ))}
            </ol>
          </Card>

          <Card>
            <h2 className="mb-3 font-bold text-navy-900">اطلاعات فرم</h2>
            <dl className="grid gap-3 sm:grid-cols-2">
              {Object.entries(request.formData ?? {}).map(([key, value]) => (
                <div key={key} className="rounded-xl bg-surface-3 px-3 py-2">
                  <dt className="text-[11px] text-navy-500">{key}</dt>
                  <dd className="mt-0.5 text-sm text-navy-800">{String(value)}</dd>
                </div>
              ))}
            </dl>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <h2 className="mb-3 flex items-center gap-2 font-bold text-navy-900"><FileText className="size-4 text-accent" /> مدارک</h2>
            <div className="space-y-2">
              {request.documents.map((doc: any) => (
                <div key={doc.id} className="flex gap-2 rounded-xl bg-surface-3 p-2.5">
                  <FileThumbnail file={doc.file} onOpen={() => setViewer(doc)} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium text-navy-900">{doc.title}</span>
                        <span className="block text-[10px] text-navy-500">
                          {faDate(doc.createdAt)}{doc.documentType ? ` • ${doc.documentType}` : ''}
                        </span>
                      </span>
                      <StatusBadge status={doc.status} />
                    </div>
                    <FileSummary file={doc.file} />
                    {doc.reviewNote && <p className="mt-1 text-[11px] text-rose-700">{doc.reviewNote}</p>}
                    {doc.replacesDocumentId && <p className="mt-1 text-[10px] text-brand-700">نسخه جایگزین مدرک قبلی است.</p>}
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => setViewer(doc)} className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline">
                        <Download className="size-3" /> مشاهده
                      </button>
                      <a href={`${doc.file.originalUrl ?? `/api/files/${doc.file.id}?variant=original`}&download=true`}
                        className="text-[11px] text-navy-500 hover:underline">نسخه اصلی</a>
                    </div>
                  </div>
                </div>
              ))}
              {request.documents.length === 0 && <p className="text-xs text-navy-400">مدرکی بارگذاری نشده است.</p>}
            </div>

            {documentRequirements.length > 0 && (
              <Field label="مدرک موردنیاز" required hint="برای ثبت جایگزین، همان مدرکی را انتخاب کنید که پیش‌تر رد شده است.">
                <Select
                  value={requirementKey}
                  onChange={(event) => setRequirementKey(event.target.value)}
                  options={[
                    { value: '', label: 'انتخاب مدرک موردنیاز' },
                    ...availableDocumentRequirements.map((item) => ({ value: item.key, label: item.title })),
                  ]}
                />
                {availableDocumentRequirements.length === 0 && (
                  <p className="mt-1 text-[10px] text-navy-500">همه نیازمندی‌ها مدرک در انتظار بررسی یا تأییدشده دارند.</p>
                )}
              </Field>
            )}
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              accept=".jpg,.jpeg,.png,.webp,.pdf"
              onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
            />
            <Button variant="ghost" className="mt-3 w-full" loading={uploading}
              disabled={documentRequirements.length > 0 && !availableDocumentRequirements.some((item) => item.key === requirementKey)}
              onClick={() => {
                // Re-uploading something the profile already holds is the mistake
                // this whole flow is meant to prevent — a fresh photo of an old
                // card is worse quality and needs a second review. The tip is
                // asked for here and granted by the server, so it appears on the
                // second or third time, never on the first.
                const reusedBefore = profileDocs.length > 0 || (request.documents ?? []).some((doc: any) => doc.customerDocumentId);
                if (reusedBefore) void fireTourHint('document-from-profile');
                fileInput.current?.click();
              }}>
              <UploadCloud className="size-4" /> بارگذاری مدرک
            </Button>
            <Button variant="ghost" className="mt-2 w-full" data-tour="profile-document-picker" onClick={openReuse}
              disabled={documentRequirements.length > 0 && availableDocumentRequirements.length === 0}>
              <FileText className="size-4" /> افزودن از مدارک من
            </Button>
            <p className="mt-2 text-[10px] leading-5 text-navy-500">
              تصویر مدرک را خوانا و بدون برش بارگذاری کنید.
            </p>
          </Card>

          {request.invoices?.some((invoice: any) => invoice.purpose === 'external_cost' && invoice.status !== 'paid' && invoice.status !== 'void') && (
            <Card className="border-sky-200 bg-sky-50/70">
              <h2 className="flex items-center gap-2 font-bold text-sky-900"><Landmark className="size-4" /> هزینهٔ سازمانی در انتظار پرداخت</h2>
              <p className="mt-2 text-xs leading-6 text-sky-900">
                کارشناس مبلغ اعلامی سازمان مربوطه را برای پروندهٔ شما مشخص کرده است. این مبلغ هزینهٔ خودِ سازمان است و جزو حق‌الزحمهٔ دفتر نیست.
                برای اینکه کارتان ادامه پیدا کند، فاکتور «هزینهٔ سازمانی» را در بخش فاکتورها پرداخت کنید.
              </p>
            </Card>
          )}

          <Card>
            <h2 className="mb-3 flex items-center gap-2 font-bold text-navy-900"><Wallet className="size-4 text-accent" /> فاکتورها</h2>
            <div className="space-y-2">
              {request.invoices.map((invoice: any) => (
                <div key={invoice.id} className="rounded-xl bg-surface-3 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-navy-900">{invoice.number}</span>
                    <span className="flex items-center gap-1">
                      {invoice.purpose === 'external_cost' && <Badge tone="info">هزینهٔ سازمانی</Badge>}
                      <StatusBadge status={invoice.status} />
                    </span>
                  </div>
                  {invoice.title && <p className="mt-0.5 text-[11px] font-medium text-navy-700">{invoice.title}</p>}
                  {invoice.purpose === 'external_cost' && (
                    <p className="text-[10px] leading-5 text-navy-500">مبلغ سازمان مربوطه است و جزو حق‌الزحمهٔ دفتر نیست.</p>
                  )}
                  <p className="mt-1 text-sm font-semibold text-navy-900">{rial(invoice.total)}</p>
                  <p className="text-[11px] text-navy-500">پرداخت‌شده: {rial(invoice.paidAmount)}</p>
                  {invoice.status !== 'paid' && invoice.status !== 'void' && (
                    <div className="mt-2 space-y-1.5">
                      <Button size="sm" className="w-full" loading={paying} onClick={() => pay(invoice.id)}>
                        <CreditCard className="size-4" /> پرداخت آنلاین
                      </Button>
                      <Button size="sm" variant="ghost" className="w-full" loading={paying} onClick={() => payFromWallet(invoice.id)}>
                        <Wallet className="size-4" /> پرداخت از کیف پول
                      </Button>
                    </div>
                  )}
                </div>
              ))}
              {request.invoices.length === 0 && <p className="text-xs text-navy-400">فاکتوری صادر نشده است.</p>}
            </div>
          </Card>

          <Card>
            <h2 className="mb-3 font-bold text-navy-900">یادداشت به کارشناس</h2>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="سؤال یا توضیح خود را بنویسید…" />
            <Button className="mt-2 w-full" onClick={addNote} disabled={!note.trim()}><Send className="size-4" /> ارسال یادداشت</Button>
          </Card>
        </div>
      </div>
      <DocumentViewer file={viewer?.file ?? null} title={viewer?.title ?? 'مدرک'} open={Boolean(viewer)} onClose={() => setViewer(null)} />

      <Modal
        open={reuseOpen}
        onClose={() => setReuseOpen(false)}
        title="افزودن مدرک از پروفایل"
        footer={(
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setReuseOpen(false)}>انصراف</Button>
            <Button loading={uploading}
              disabled={!reuseDocId || !reuseConfirm || (documentRequirements.length > 0 && !availableDocumentRequirements.some((item) => item.key === requirementKey))}
              onClick={submitReuse}>پیوست به پرونده</Button>
          </div>
        )}
      >
        <div className="space-y-3">
          {profileDocs.length === 0 && (
            <p className="text-xs leading-6 text-navy-500">
              مدرک معتبری در پروفایل شما نیست. از بخش «مدارک من» یک مدرک بارگذاری کنید یا همین‌جا فایل جدید بفرستید.
            </p>
          )}
          {documentRequirements.length > 0 && (
            <Field label="مدرک موردنیاز پرونده" required>
              <Select
                value={requirementKey}
                onChange={(event) => { setRequirementKey(event.target.value); setReuseDocId(''); }}
                options={[
                  { value: '', label: 'انتخاب مدرک موردنیاز' },
                  ...availableDocumentRequirements.filter((item) => item.documentType).map((item) => ({ value: item.key, label: item.title })),
                ]}
              />
              {availableDocumentRequirements.length === 0 && <p className="mt-1 text-[10px] text-navy-500">نیازمندی قابل پیوست جدیدی وجود ندارد.</p>}
            </Field>
          )}
          {profileDocs.filter((doc) => doc.docType === availableDocumentRequirements.find(item => item.key === requirementKey)?.documentType).map((doc) => (
            <label key={doc.id} className={clsx('flex cursor-pointer items-center gap-2 rounded-xl border p-2 text-xs',
              reuseDocId === doc.id ? 'border-brand-500 bg-brand-50/50' : 'border-navy-100')}>
              <input type="radio" name="profile-doc" className="size-4" checked={reuseDocId === doc.id}
                onChange={() => setReuseDocId(doc.id)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-navy-900">{doc.docTypeLabel}</span>
                <span className="block text-[10px] text-navy-500">
                  {doc.file.width && doc.file.height ? `${faNum(doc.file.width)}×${faNum(doc.file.height)}` : 'سند'}
                  {doc.expiresAt ? ` • اعتبار تا ${faDate(doc.expiresAt)}` : ' • بدون تاریخ انقضا'}
                </span>
              </span>
              <StatusBadge status={doc.status} />
            </label>
          ))}
          <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-[11px] leading-6 text-amber-900">
            <input type="checkbox" className="mt-1 size-4" checked={reuseConfirm} onChange={(e) => setReuseConfirm(e.target.checked)} />
            <span>تأیید می‌کنم استفاده دوباره این مدرک در این پرونده با اطلاع و موافقت من انجام می‌شود.</span>
          </label>
        </div>
      </Modal>
      {gatewaySelection.dialog}
    </AppShell>
  );
}

/* -------------------------------- invoices -------------------------------- */

export function CustomerInvoices() {
  const { notify } = useToast();
  const gatewaySelection = useGatewaySelection();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [wallet, setWallet] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<any>(null);
  const [busy, setBusy] = useState('');

  const load = () => {
    setLoading(true);
    Promise.all([
      api.list<any>('/api/accounting/my/invoices'),
      api.list<any>('/api/accounting/my/payments'),
      api.get<{ data: any }>('/api/wallet/my').catch(() => null),
    ]).then(([inv, pay, walletRes]) => {
      setInvoices(inv.data); setPayments(pay.data); setWallet(walletRes?.data ?? null);
    }).finally(() => setLoading(false));
  };
  useEffect(load, []);

  // Two customer payment paths only: the online gateway (redirect + server-side
  // verification) and an immediate, ledgered wallet debit.
  const pay = async (invoice: any) => {
    setBusy(invoice.id);
    try {
      const start = (provider?: string) => api.post<{ data: any }>(`/api/accounting/my/invoices/${invoice.id}/pay`, {
        clientPlatform: 'web', ...(provider ? { provider } : {}),
      });
      let res = await start();
      if (res.data.selectionRequired) {
        const provider = await gatewaySelection.chooseGateway(res.data.providers ?? []);
        if (!provider) return;
        res = await start(provider);
      }
      if (!res.data.paymentUrl) throw new Error('نشانی پرداخت دریافت نشد.');
      notify(res.data.message ?? 'در حال انتقال به درگاه پرداخت…', 'info');
      window.location.assign(res.data.paymentUrl);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : err instanceof Error ? err.message : 'خطا', 'error');
    } finally {
      setBusy('');
    }
  };

  const payWithWallet = async (invoice: any) => {
    setBusy(invoice.id);
    try {
      const res = await api.post<{ data: any }>(`/api/wallet/my/invoices/${invoice.id}/pay`);
      notify('هزینه این فاکتور از کیف پول پرداخت شد.', 'success');
      setWallet(res.data.wallet ?? wallet);
      load();
    } catch (err) {
      const details = err instanceof ApiFailure ? (err.details as any[] | undefined) : undefined;
      const shortage = Array.isArray(details) ? details.find((item) => item?.available !== undefined) : null;
      notify(shortage
        ? `موجودی کیف پول کافی نیست. موجودی: ${rial(shortage.available)} — مبلغ لازم: ${rial(shortage.required)}`
        : err instanceof ApiFailure ? err.message : 'پرداخت از کیف پول ناموفق بود', 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <AppShell variant="customer">
      <PageHeader
        title="فاکتورها و پرداخت‌ها"
        description="پرداخت هزینه خدمات فقط از دو مسیر انجام می‌شود: درگاه پرداخت آنلاین یا کیف پول."
        actions={<><Link to="/app/wallet"><Button size="sm" variant="ghost"><Wallet className="size-4" /> کیف پول: {rial(wallet?.balance ?? 0)}</Button></Link></>}
      />

      {loading && <Loading />}
      {!loading && invoices.length === 0 && <EmptyState title="فاکتوری ندارید" description="پس از ثبت درخواست، فاکتور مربوطه در این بخش نمایش داده می‌شود." />}

      <div className="grid gap-4 lg:grid-cols-2">
        {invoices.map((invoice) => (
          <Card key={invoice.id}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-navy-900">{invoice.title}</p>
                <p className="mt-0.5 text-xs text-navy-500">{invoice.number} • {faDate(invoice.createdAt)}</p>
              </div>
              <StatusBadge status={invoice.status} />
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-surface-3 p-2">
                <p className="text-[10px] text-navy-500">مبلغ کل</p>
                <p className="mt-0.5 text-xs font-semibold text-navy-900">{rial(invoice.total)}</p>
              </div>
              <div className="rounded-xl bg-emerald-50/70 p-2">
                <p className="text-[10px] text-emerald-700">پرداخت‌شده</p>
                <p className="mt-0.5 text-xs font-semibold text-emerald-800">{rial(invoice.paidAmount)}</p>
              </div>
              <div className="rounded-xl bg-amber-50/70 p-2">
                <p className="text-[10px] text-amber-700">باقی‌مانده</p>
                <p className="mt-0.5 text-xs font-semibold text-amber-800">{rial(invoice.remaining)}</p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={() => setSelected(invoice)}><ReceiptText className="size-4" /> جزئیات</Button>
              {invoice.remaining > 0 && invoice.status !== 'void' && (
                <>
                  <Button size="sm" loading={busy === invoice.id} onClick={() => pay(invoice)}>
                    <CreditCard className="size-4" /> پرداخت آنلاین
                  </Button>
                  <Button size="sm" variant="ghost" loading={busy === invoice.id} onClick={() => payWithWallet(invoice)}>
                    <Wallet className="size-4" /> پرداخت از کیف پول
                  </Button>
                </>
              )}
            </div>
          </Card>
        ))}
      </div>

      <Card className="mt-6">
        <h2 className="mb-3 font-bold text-navy-900">تراکنش‌ها</h2>
        {payments.length === 0 ? <p className="text-sm text-navy-400">تراکنشی ثبت نشده است.</p> : (
          <>
            <div className="divide-y divide-line md:hidden">
              {payments.map((payment) => (
                <div key={payment.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-navy-900">{rial(payment.amount)}</span>
                    <StatusBadge status={payment.status} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-navy-500">
                    <span>{STATUS_LABELS[payment.method] ?? payment.method}</span>
                    <span>{faDateTime(payment.createdAt)}</span>
                  </div>
                  {payment.reference && <p className="mt-1 text-[11px] text-navy-400" dir="ltr">پیگیری: {payment.reference}</p>}
                </div>
              ))}
            </div>
            <div className="hidden table-wrap md:block">
              <table className="table">
                <thead><tr><th>تاریخ</th><th>مبلغ</th><th>روش</th><th>وضعیت</th><th>شماره پیگیری</th></tr></thead>
                <tbody>
                  {payments.map((payment) => (
                    <tr key={payment.id}>
                      <td>{faDateTime(payment.createdAt)}</td>
                      <td>{rial(payment.amount)}</td>
                      <td>{STATUS_LABELS[payment.method] ?? payment.method}</td>
                      <td><StatusBadge status={payment.status} /></td>
                      <td className="text-xs text-navy-500">{payment.reference ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={`فاکتور ${selected?.number ?? ''}`}>
        {selected && (
          <div className="space-y-3 text-sm">
            <p><span className="text-navy-500">عنوان:</span> {selected.title}</p>
            <div className="table-wrap">
              <table className="table table-compact">
                <thead><tr><th>شرح</th><th>تعداد</th><th>مبلغ</th></tr></thead>
                <tbody>
                  {selected.items.map((item: any, index: number) => (
                    <tr key={index}><td>{item.title}</td><td>{faNum(item.qty)}</td><td>{rial(item.amount)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="rounded-xl bg-surface-3 p-3">
              <div className="flex justify-between"><span>جمع</span><span>{rial(selected.subtotal)}</span></div>
              <div className="flex justify-between"><span>تخفیف</span><span>{rial(selected.discount)}</span></div>
              <div className="flex justify-between"><span>مالیات</span><span>{rial(selected.tax)}</span></div>
              <div className="mt-1 flex justify-between border-t border-line pt-1 font-bold"><span>مبلغ نهایی</span><span>{rial(selected.total)}</span></div>
            </div>
          </div>
        )}
      </Modal>
      {gatewaySelection.dialog}
    </AppShell>
  );
}

/* ------------------------------- custom offers ---------------------------- */

export function CustomerOffers() {
  const { notify } = useToast();
  const [offers, setOffers] = useState<any[]>([]);
  const [intakes, setIntakes] = useState<any[]>([]);
  const [intakeForm, setIntakeForm] = useState({ title: '', description: '' });
  const [intakeBusy, setIntakeBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [accepting, setAccepting] = useState<any>(null);
  const [values, setValues] = useState<Record<string, any>>({});
  const [service, setService] = useState<any>(null);

  const load = () => {
    setLoading(true);
    Promise.all([
      api.list<any>('/api/catalog/offers'),
      api.list<any>('/api/catalog/custom-requests').catch(() => ({ data: [] as any[] })),
    ]).then(([offerRes, intakeRes]) => { setOffers(offerRes.data); setIntakes(intakeRes.data); })
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const submitIntake = async () => {
    setIntakeBusy(true);
    try {
      await api.post('/api/catalog/custom-requests', {
        title: intakeForm.title.trim(),
        description: intakeForm.description.trim(),
      });
      setIntakeForm({ title: '', description: '' });
      notify('درخواست شما ثبت شد؛ کارشناس دفتر آن را بررسی و قیمت‌گذاری می‌کند و نتیجه همین‌جا اعلام می‌شود.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ثبت درخواست ناموفق بود.', 'error');
    } finally { setIntakeBusy(false); }
  };

  const cancelIntake = async (intake: any) => {
    try {
      await api.post(`/api/catalog/custom-requests/${intake.id}/cancel`, {});
      notify('درخواست اختصاصی لغو شد.', 'info');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const openAccept = async (offer: any) => {
    setAccepting(offer);
    setValues({});
    try {
      const res = await api.get<{ data: any }>(`/api/public/services/${offer.title ? '' : ''}`).catch(() => null);
      void res;
      const detail = await api.get<{ data: any }>(`/api/catalog/custom-services`);
      const item = detail.data.find((s: any) => s.id === offer.serviceId);
      setService(item ?? null);
    } catch {
      setService(null);
    }
  };

  const accept = async () => {
    if (!accepting) return;
    try {
      const res = await api.post<{ data: any }>(`/api/catalog/offers/${accepting.id}/accept`, { formData: values });
      notify('پیشنهاد پذیرفته شد و گردش کار آغاز شد.', 'success');
      setAccepting(null);
      load();
      if (res.data?.request?.id) window.location.href = `/app/requests/${res.data.request.id}`;
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const decline = async (offer: any) => {
    const reason = window.prompt('دلیل رد پیشنهاد (اختیاری):') ?? '';
    try {
      await api.post(`/api/catalog/offers/${offer.id}/decline`, { reason });
      notify('پیشنهاد رد شد.', 'info');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  return (
    <AppShell variant="customer">
      <PageHeader title="پیشنهادهای خدمت اختصاصی" description="خدماتی که کارشناس دفتر مخصوص شما تعریف کرده است؛ و اگر خدمتتان در فهرست سایت نیست، همین‌جا درخواست بدهید." />

      <Card className="mb-4">
        <h2 className="flex items-center gap-2 font-bold text-navy-900"><Sparkles className="size-4 text-accent" /> خدمت موردنظرتان در فهرست نیست؟</h2>
        <p className="mt-1 text-xs leading-6 text-navy-500">
          شرح بدهید چه کاری لازم دارید؛ کارشناس دفتر آن را بررسی می‌کند، مخصوص شما تعریف و قیمت‌گذاری می‌کند و پیشنهادش همین‌جا برای تأیید و پرداخت نمایش داده می‌شود.
        </p>
        <div className="mt-3 space-y-3">
          <Field label="عنوان خواسته" required>
            <Input value={intakeForm.title} onChange={(e) => setIntakeForm({ ...intakeForm, title: e.target.value })}
              placeholder="مثلاً: پیگیری وام ازدواج در بانک…" />
          </Field>
          <Field label="شرح کامل" required>
            <Textarea value={intakeForm.description} onChange={(e) => setIntakeForm({ ...intakeForm, description: e.target.value })}
              placeholder="هرچه دقیق‌تر بنویسید، قیمت‌گذاری سریع‌تر و دقیق‌تر انجام می‌شود…" />
          </Field>
          <Button loading={intakeBusy} disabled={intakeForm.title.trim().length < 3 || intakeForm.description.trim().length < 10}
            onClick={() => void submitIntake()}>
            <Send className="size-4" /> ثبت درخواست اختصاصی
          </Button>
        </div>
      </Card>

      {intakes.length > 0 && (
        <div className="mb-4 space-y-2">
          <h2 className="font-bold text-navy-900">درخواست‌های اختصاصی من</h2>
          {intakes.map((intake) => (
            <Card key={intake.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-navy-900">{intake.title}</p>
                  <p className="mt-1 line-clamp-2 text-xs leading-6 text-navy-500">{intake.description}</p>
                  <p className="mt-1 text-[11px] text-navy-400">{faDate(intake.createdAt)}</p>
                  {intake.status === 'priced' && (
                    <p className="mt-1 text-[11px] font-medium text-emerald-700">پیشنهاد قیمت آماده است؛ در فهرست پایین همین صفحه آن را تأیید و پرداخت کنید.</p>
                  )}
                  {intake.status === 'rejected' && intake.staffNote && (
                    <p className="mt-1 rounded-lg bg-rose-50 px-3 py-2 text-[11px] leading-6 text-rose-800">{intake.staffNote}</p>
                  )}
                </div>
                <span className="flex items-center gap-2">
                  <Badge tone={intake.status === 'priced' ? 'success' : intake.status === 'rejected' ? 'danger' : intake.status === 'pending' ? 'warning' : 'default'}>
                    {intake.statusLabel}
                  </Badge>
                  {intake.status === 'pending' && (
                    <Button size="sm" variant="ghost" onClick={() => void cancelIntake(intake)}>لغو</Button>
                  )}
                </span>
              </div>
            </Card>
          ))}
        </div>
      )}

      {loading && <Loading />}
      {!loading && offers.length === 0 && (
        <EmptyState title="پیشنهاد اختصاصی فعالی ندارید" description="وقتی کارشناس برای خواسته‌تان قیمت بگذارد، پیشنهادش اینجا برای تأیید نمایش داده می‌شود." />
      )}

      <div className="space-y-3">
        {offers.map((offer) => (
          <Card key={offer.id}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-navy-900">{offer.title}</p>
                <p className="mt-1 text-xs leading-6 text-navy-500">{offer.description}</p>
                {offer.message && <p className="mt-2 rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand-900">{offer.message}</p>}
                <p className="mt-2 text-[11px] text-navy-400">
                  مبلغ: {rial(offer.amount)} • اعتبار تا {faDate(offer.expiresAt)}
                </p>
              </div>
              <StatusBadge status={offer.expired && offer.status === 'pending' ? 'expired' : offer.status} />
            </div>
            {offer.status === 'pending' && !offer.expired && (
              <div className="mt-3 flex gap-2">
                <Button size="sm" onClick={() => openAccept(offer)}>پذیرش پیشنهاد</Button>
                <Button size="sm" variant="ghost" onClick={() => decline(offer)}>رد پیشنهاد</Button>
              </div>
            )}
          </Card>
        ))}
      </div>

      <Modal open={Boolean(accepting)} onClose={() => setAccepting(null)} title="تأیید پیشنهاد خدمت"
        footer={<><Button variant="ghost" onClick={() => setAccepting(null)}>انصراف</Button><Button onClick={accept}>تأیید و شروع</Button></>}>
        <p className="text-sm leading-7 text-navy-700">
          با تأیید این پیشنهاد، فاکتور مربوطه قابل پرداخت می‌شود و گردش کار پرونده آغاز خواهد شد.
        </p>
      </Modal>
    </AppShell>
  );
}

/* -------------------------------- messages -------------------------------- */

export function CustomerMessages() {
  const [params] = useSearchParams();
  // `/app/messages/:threadId` is what a message notification points at; the
  // conversation named in the link must be the one that opens.
  const { threadId: threadParam } = useParams();
  const navigate = useNavigate();
  const requestId = params.get('request');
  const { notify } = useToast();
  const [threads, setThreads] = useState<any[]>([]);
  const [active, setActive] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const loadThreads = async () => {
    const res = await api.list<any>('/api/messages/threads');
    setThreads(res.data);
    return res.data;
  };

  const openThread = async (thread: any) => {
    setActive(thread);
    const res = await api.get<{ data: any }>(`/api/messages/threads/${thread.id}`);
    setMessages(res.data.messages);
    setThreads((prev) => prev.map((t) => (t.id === thread.id ? { ...t, unread: 0 } : t)));
  };

  useEffect(() => {
    (async () => {
      try {
        let list = await loadThreads();
        if (threadParam) {
          const thread = list.find((t: any) => t.id === threadParam);
          if (thread) await openThread(thread);
          else navigate('/app/messages', { replace: true });
          return;
        }
        if (requestId) {
          const created = await api.post<{ data: any }>('/api/messages/threads', { requestId });
          list = await loadThreads();
          const thread = list.find((t: any) => t.id === created.data.id);
          if (thread) await openThread(thread);
        } else if (list[0]) {
          await openThread(list[0]);
        }
      } catch (err) {
        notify(err instanceof ApiFailure ? err.message : 'گفت‌وگو باز نشد.', 'error');
      } finally {
        setLoading(false);
      }
    })();
  }, [requestId, threadParam, navigate, notify]);

  const send = async () => {
    if (!text.trim() || !active) return;
    setSending(true);
    try {
      await api.post(`/api/messages/threads/${active.id}/messages`, { body: text });
      setText('');
      const res = await api.get<{ data: any }>(`/api/messages/threads/${active.id}`);
      setMessages(res.data.messages);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ارسال پیام', 'error');
    } finally {
      setSending(false);
    }
  };

  const newThread = async () => {
    const subject = window.prompt('موضوع گفت‌وگو:');
    if (!subject) return;
    try {
      const res = await api.post<{ data: any }>('/api/messages/threads', { subject, message: subject });
      const list = await loadThreads();
      const thread = list.find((t: any) => t.id === res.data.id);
      if (thread) await openThread(thread);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  return (
    <AppShell variant="customer">
      <PageHeader title="پیام‌ها" description="گفت‌وگوی عمومی با دفتر و گفت‌وگوی هر پرونده جداگانه نگهداری می‌شود."
        actions={<Button size="sm" variant="ghost" onClick={newThread}><Plus className="size-4" /> گفت‌وگوی جدید</Button>} />

      {loading && <Loading />}
      {!loading && (
        <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
          <Card pad={false} className="overflow-hidden">
            <div className="border-b border-line px-4 py-3 text-sm font-semibold text-navy-900">گفت‌وگوها</div>
            <div className="max-h-[60vh] overflow-y-auto scrollbar-thin">
              {threads.length === 0 && <p className="px-4 py-6 text-sm text-navy-400">گفت‌وگویی ندارید.</p>}
              {threads.map((thread) => (
                <button key={thread.id} onClick={() => openThread(thread)}
                  className={clsx('flex w-full items-start justify-between gap-2 border-b border-navy-900/5 px-4 py-3 text-right transition hover:bg-surface-3',
                    active?.id === thread.id && 'bg-brand-50/60')}>
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5">
                      {thread.request && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-brand-50 px-1.5 py-0.5 text-[10px] font-bold text-brand-700">
                          <FileText className="size-3" />
                          {faNum(thread.request.trackingCode)}
                        </span>
                      )}
                      <span className="block truncate text-sm font-medium text-navy-900">{thread.subject}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-navy-500">{thread.lastMessage ?? ''}</span>
                  </span>
                  {thread.unread > 0 && <span className="badge bg-rose-600 text-white">{faNum(thread.unread)}</span>}
                </button>
              ))}
            </div>
          </Card>

          <Card pad={false} className="flex h-[62vh] flex-col overflow-hidden">
            {!active ? (
              <div className="grid flex-1 place-items-center text-sm text-navy-400">یک گفت‌وگو را انتخاب کنید.</div>
            ) : (
              <>
                <div className="border-b border-line px-4 py-3">
                  <p className="text-sm font-semibold text-navy-900">{active.subject}</p>
                  {active.request ? (
                    <Link to={`/app/requests/${active.request.id}`}
                      className="mt-1 inline-flex max-w-full items-center gap-1.5 rounded-md bg-brand-50 px-1.5 py-0.5 text-[11px] font-bold text-brand-700 transition hover:bg-brand-100">
                      <FileText className="size-3.5 shrink-0" />
                      <span className="truncate">پرونده {faNum(active.request.trackingCode)} — {active.request.title}</span>
                      <span className="shrink-0 text-navy-500">وضعیت: {STATUS_LABELS[active.request.status] ?? active.request.status}</span>
                    </Link>
                  ) : (
                    <p className="text-[11px] text-navy-500">
                      گفت‌وگوی عمومی • وضعیت: {STATUS_LABELS[active.status] ?? active.status}
                    </p>
                  )}
                </div>
                <div className="flex-1 space-y-3 overflow-y-auto p-4 scrollbar-thin">
                  {messages.map((message) => {
                    const isMine = message.senderRole === 'customer';
                    const avatar = message.senderAvatarFileId ? `/api/files/${message.senderAvatarFileId}` : null;
                    return (
                      <div key={message.id} className={clsx('flex gap-2', isMine ? 'justify-start' : 'justify-end')}>
                        {!isMine && (
                          <div className="mt-1 flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand-100 text-[11px] font-bold text-brand-700">
                            {avatar ? <img src={avatar} alt="" className="size-full object-cover" /> : (message.senderName || 'د').slice(0, 1)}
                          </div>
                        )}
                        <div className={clsx('max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm leading-6',
                          isMine ? 'bg-brand-700 text-white' : 'bg-surface-3 text-navy-800')}>
                          {!isMine && (
                            <p className="mb-1 text-[11px] font-bold text-navy-900">
                              {message.senderName ?? 'دفتر'}
                              {message.senderJobTitle ? <span className="mr-1 font-normal text-navy-500">({message.senderJobTitle})</span> : null}
                            </p>
                          )}
                          <p className="whitespace-pre-wrap">{message.body}</p>
                          <p className={clsx('mt-1 text-[10px]', isMine ? 'text-white/80' : 'text-navy-400')}>
                            {isMine ? (message.senderName ?? 'شما') : (message.senderName ?? 'دفتر')} • {faDateTime(message.createdAt)}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex gap-2 border-t border-line p-3">
                  <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()}
                    placeholder="پیام خود را بنویسید…" className="input" aria-label="متن پیام" />
                  <Button onClick={send} loading={sending}><Send className="size-4" /></Button>
                </div>
              </>
            )}
          </Card>
        </div>
      )}
    </AppShell>
  );
}

/* --------------------------------- profile -------------------------------- */

export function CustomerProfile() {
  const { user, refresh } = useAuth();
  const { notify } = useToast();
  const [cities, setCities] = useState<any[]>([]);
  const [form, setForm] = useState<any>({ firstName:'',lastName:'',cityId:'', fullName: '', email: '', nationalId: '', address: '', postalCode: '', city: '', province: '', jobTitle: '', birthDate: '', fatherName: '', birthCertificateNo: '', birthPlace: '', landline: '', iban: '', bankName: '', cardNumber: '' });
  const [records, setRecords] = useState<{ key: string; label: string; value: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [referralCode, setReferralCode] = useState(() => getReferral());
  const [referralSaving, setReferralSaving] = useState(false);
  const [referralApplied, setReferralApplied] = useState(false);
  const [discounts, setDiscounts] = useState<any[] | null>(null);
  const [discountError, setDiscountError] = useState(false);

  useEffect(() => {
    api.get<{ data: any[] }>('/api/discount-codes/mine').then(r => setDiscounts(r.data)).catch(() => setDiscountError(true));
    api.get<{ data: any }>('/api/auth/me').then((res) => {
      const profile=res.data.profileState?.profile ?? {};
      setForm({
        firstName:profile.first_name ?? '',lastName:profile.last_name ?? '',cityId:profile.city_id ?? '',
        fullName: res.data.fullName ?? '', email: res.data.email ?? '', nationalId: res.data.nationalId ?? '',
        address:profile.address ?? '',postalCode:profile.postal_code ?? '',city:profile.city ?? '',province:profile.province ?? '',jobTitle:profile.job_title ?? '',
        birthDate:profile.birth_date ?? '',fatherName:profile.father_name ?? '',birthCertificateNo:profile.birth_certificate_no ?? '',birthPlace:profile.birth_place ?? '',
        landline:profile.landline ?? '',iban:profile.iban ?? '',bankName:profile.bank_name ?? '',cardNumber:profile.card_number ?? '',
      });
    });
    api.get<{data:any[]}>('/api/public/cities').then(r=>setCities(r.data)).catch(()=>notify('دریافت فهرست شهرها ناموفق بود.','error'));
    api.get<{ data: any[] }>('/api/customers/me/records').then((res) => setRecords(res.data.map((r) => ({ key: r.key, label: r.label ?? '', value: r.value ?? '' })))).catch(() => undefined);
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await api.patch('/api/auth/profile', form);
      await refresh();
      notify('پروفایل ذخیره شد.', 'success');
      // Saving again with the required fields still empty is the pattern the
      // hint exists for — the count and the caps are the server's, so a person
      // who fills half the form on the web and half in the app is one person.
      if (user?.profileState?.complete === false) void fireTourHint('profile-incomplete');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    } finally {
      setSaving(false);
    }
  };

  const applyReferral = async () => {
    if (!referralCode.trim()) return;
    setReferralSaving(true);
    try {
      await api.post('/api/referrals/apply', { referralCode: referralCode.trim() });
      clearReferral();
      setReferralCode('');
      setReferralApplied(true);
      notify('کد معرف با موفقیت ثبت شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ثبت کد معرف انجام نشد.', 'error');
    } finally {
      setReferralSaving(false);
    }
  };

  const saveRecords = async () => {
    try {
      await api.put('/api/customers/me/records', { records });
      notify('اطلاعات پرتکرار ذخیره شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  return (
    <AppShell variant="customer">
      <PageHeader title="پروفایل من" description="اطلاعات حساب خود را کامل نگه دارید تا ثبت درخواست‌ها سریع‌تر شود." />

      {user?.profileState?.complete === false && <div className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-7 text-amber-900">برای ادامه، {user.profileState.missing.join('، ')} را تکمیل کنید. اعتبار قالب کد ملی به معنی احراز هویت رسمی نیست.</div>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 font-bold text-navy-900">اطلاعات حساب</h2>
          <MobileVerification />
          <EmailVerification />
          <div className="space-y-4">
            <Field label="نام و نام خانوادگی" required><Input value={form.fullName} onChange={e=>setForm({...form,fullName:e.target.value})} autoComplete="name" /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="موبایل" hint="شماره موبایل از طرف پشتیبانی قابل تغییر است.">
                <Input value={user?.mobile ?? ''} disabled dir="ltr" className="text-left" />
              </Field>
              <Field label="کد ملی"><Input value={form.nationalId} onChange={(e) => setForm({ ...form, nationalId: e.target.value })} dir="ltr" className="text-left" maxLength={10} /></Field>
            </div>
            <Field label="ایمیل"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} dir="ltr" className="text-left" /></Field>
            <Field label="نشانی"><Textarea value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="استان محل سکونت" required><Select value={form.province} onChange={e=>setForm({...form,province:e.target.value,city:'',cityId:''})} options={[{value:'',label:'انتخاب استان'},...Array.from(new Set<string>(cities.map(c=>String(c.province)))).sort((a,b)=>a.localeCompare(b,'fa')).map(province=>({value:province,label:province}))]} /></Field>
              <Field label="شهر محل سکونت" required hint="ابتدا استان را انتخاب کنید؛ در صورت نبود شهر با دفتر تماس بگیرید."><Select value={form.cityId} onChange={e=>{const city=cities.find(c=>c.id===e.target.value);setForm({...form,cityId:e.target.value,city:city?.name ?? ''})}} options={[{value:'',label:form.province?'انتخاب شهر':'ابتدا استان را انتخاب کنید'},...cities.filter(c=>c.province===form.province).map(c=>({value:c.id,label:c.name}))]} disabled={!form.province} /></Field>
              <Field label="کد پستی"><Input value={form.postalCode} onChange={(e) => setForm({ ...form, postalCode: e.target.value })} dir="ltr" className="text-left" maxLength={10} /></Field>
            </div>
            {user?.profileState?.complete === false && <div className="rounded-2xl border border-brand-200 bg-brand-50/60 p-4 dark:border-brand-500/20 dark:bg-brand-500/10">
              <div className="mb-2 flex items-center justify-between gap-3"><b className="text-sm text-navy-900 dark:text-white">کد معرف (اختیاری)</b>{referralApplied && <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300">ثبت شد</span>}</div>
              {referralApplied ? <p className="text-xs text-emerald-700 dark:text-emerald-300">کد معرف برای این حساب ثبت شد.</p> : <>
                <p className="mb-3 text-xs leading-6 text-navy-500 dark:text-slate-300">اگر کد دعوت دارید، آن را اینجا وارد کنید. ثبت کد معرف اختیاری است.</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input value={referralCode} onChange={(event) => { setReferralCode(event.target.value); if (event.target.value) saveReferral(event.target.value); else clearReferral(); }} dir="ltr" className="text-left" placeholder="کد معرف" autoComplete="off" />
                  <Button variant="ghost" loading={referralSaving} disabled={!referralCode.trim()} onClick={applyReferral}>ثبت کد معرف</Button>
                </div>
              </>}
            </div>}
            <Button loading={saving} data-tour="profile-form" onClick={save}>ذخیره پروفایل</Button>
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <h2 className="mb-2 font-bold text-navy-900">پیامک اطلاع‌رسانی و تخفیف</h2>
            <p className="mb-3 text-xs leading-6">این انتخاب فقط پیام‌های گروهی اطلاع‌رسانی و تبلیغاتی را کنترل می‌کند و پیامک ورود یا وضعیت پرونده را غیرفعال نمی‌کند.</p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!user?.smsMarketingOptOut} onChange={async (e) => { try { await api.put('/api/auth/sms-marketing-preference', {optOut:!e.target.checked}); await refresh(); notify('انتخاب پیامکی ذخیره شد.', 'success'); } catch (err) { notify(err instanceof ApiFailure ? err.message : 'ذخیره انتخاب ناموفق بود.', 'error'); } }} /> دریافت پیامک‌های اطلاع‌رسانی و تخفیف</label>
          </Card>
          <Card>
            <h2 className="mb-2 font-bold text-navy-900">اعلان‌های ایمیلی من</h2>
            <p className="mb-3 text-xs text-navy-500">مشخص کنید کدام رویدادها به ایمیل شما ارسال شوند.</p>
            <EmailAlarmPrefs />
          </Card>
          <Card>
            <h2 className="mb-2 font-bold text-navy-900">تخفیفات من</h2>
            <p className="mb-3 text-xs text-navy-500">کد را هنگام ثبت درخواست وارد کنید؛ شرایط خدمت و مبلغ هنگام ثبت بررسی می‌شود.</p>
            {discountError ? <p role="alert" className="text-sm text-rose-700">دریافت تخفیف‌ها ناموفق بود. صفحه را دوباره باز کنید یا با دفتر تماس بگیرید.</p> : discounts === null ? <p>در حال دریافت…</p> : discounts.length === 0 ? <p className="text-sm text-navy-500">در حال حاضر تخفیفی برای شما نمایش داده نشده است.</p> : <ul className="space-y-3">{discounts.map(d => <li key={d.id} className="rounded-xl bg-surface-3 p-3 text-sm"><div className="flex flex-wrap justify-between gap-2"><b>{d.title}</b><span className={d.usable ? 'text-emerald-700' : 'text-rose-700'}>{d.usable ? 'قابل استفاده با رعایت شرایط' : 'فعلاً قابل استفاده نیست'}</span></div><p className="mt-1"><code dir="ltr">{d.code}</code> · {d.type === 'percent' ? `${faNum(d.value)}٪` : rial(d.value)} · {d.serviceTitle ?? d.categoryTitle ?? 'همه خدمات'}</p>{d.expiresAt && <p className="text-xs">تا {faDate(d.expiresAt)}</p>}{d.audience === 'first_purchase' && <p className="text-xs">ویژه خرید اول</p>}</li>)}</ul>}
          </Card>
          <Card>
            <h2 className="mb-1 font-bold text-navy-900">اطلاعات پرتکرار</h2>
            <p className="mb-3 text-xs leading-6 text-navy-500">
              این مقادیر برای پر کردن سریع فرم‌ها استفاده می‌شوند و اطلاعـات ثبت‌شده در پرونده‌های قبلی را تغییر نمی‌دهند.
            </p>
            <div className="space-y-2">
              {records.map((record, index) => (
                <div key={index} className="flex gap-2">
                  <Input value={record.label} placeholder="عنوان (مثلاً شماره بیمه)"
                    onChange={(e) => setRecords(records.map((r, i) => (i === index ? { ...r, label: e.target.value } : r)))} />
                  <Input value={record.value} placeholder="مقدار"
                    onChange={(e) => setRecords(records.map((r, i) => (i === index ? { ...r, value: e.target.value } : r)))} />
                  <Button size="sm" variant="ghost" onClick={() => setRecords(records.filter((_, i) => i !== index))} aria-label="حذف">
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setRecords([...records, { key: `field_${Date.now()}`, label: '', value: '' }])}>
                <Plus className="size-4" /> افزودن
              </Button>
              <Button size="sm" onClick={saveRecords} disabled={records.length === 0}>ذخیره</Button>
            </div>
          </Card>

          <Card>
            <h2 className="mb-1 font-bold text-navy-900">حالت نمایش</h2>
            <p className="mb-3 text-xs leading-6 text-navy-500">روشنایی رابط را انتخاب کنید؛ گزینهٔ «سیستم» با تنظیم دستگاه هماهنگ می‌شود و انتخاب شما در این مرورگر ذخیره می‌ماند.</p>
            <ThemeSegmented />
          </Card>

          <Card>
            <h2 className="mb-2 font-bold text-navy-900">وضعیت حساب</h2>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-navy-500">وضعیت</dt><dd><StatusBadge status={user?.status ?? 'active'} /></dd></div>
              <div className="flex justify-between"><dt className="text-navy-500">تأیید موبایل</dt><dd>{user?.mobileVerified ? 'تأیید‌شده' : 'تأیید نشده'}</dd></div>
              <div className="flex justify-between"><dt className="text-navy-500">ورود دومرحله‌ای</dt><dd>{user?.mfaEnabled ? 'فعال' : 'غیرفعال'}</dd></div>
            </dl>
          </Card>
        </div>

        <Card className="lg:col-span-2">
          <h2 className="mb-1 font-bold text-navy-900">اطلاعات تکمیلی (تکمیل خودکار فرم خدمات)</h2>
          <p className="mb-4 text-xs leading-6 text-navy-500">
            این موارد یک بار ذخیره می‌شوند تا هنگام ثبت درخواست هر خدمت، با دکمهٔ «استفاده از اطلاعات پروفایل من» فرم‌ها به‌صورت خودکار پر شوند و نیازی به نوشتن دوباره نباشد.
          </p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="نام پدر"><Input value={form.fatherName} onChange={(e) => setForm({ ...form, fatherName: e.target.value })} /></Field>
            <Field label="شماره شناسنامه"><Input value={form.birthCertificateNo} onChange={(e) => setForm({ ...form, birthCertificateNo: e.target.value })} dir="ltr" className="text-left" /></Field>
            <Field label="محل تولد"><Input value={form.birthPlace} onChange={(e) => setForm({ ...form, birthPlace: e.target.value })} /></Field>
            <Field label="تاریخ تولد"><JalaliDateField value={form.birthDate} onChange={(e) => setForm({ ...form, birthDate: e })} /></Field>
            <Field label="تلفن ثابت"><Input value={form.landline} onChange={(e) => setForm({ ...form, landline: e.target.value })} dir="ltr" className="text-left" placeholder="۰۲۱…" /></Field>
            <Field label="شغل"><Input value={form.jobTitle} onChange={(e) => setForm({ ...form, jobTitle: e.target.value })} /></Field>
            <Field label="شماره شبا" hint="برای وام و یارانه استفاده می‌شود."><Input value={form.iban} onChange={(e) => setForm({ ...form, iban: e.target.value })} dir="ltr" className="text-left" placeholder="IR…" maxLength={26} /></Field>
            <Field label="نام بانک"><Input value={form.bankName} onChange={(e) => setForm({ ...form, bankName: e.target.value })} /></Field>
            <Field label="شماره کارت بانکی"><Input value={form.cardNumber} onChange={(e) => setForm({ ...form, cardNumber: e.target.value })} dir="ltr" className="text-left" maxLength={19} /></Field>
          </div>
          <Button className="mt-4" loading={saving} onClick={save}>ذخیره اطلاعات تکمیلی</Button>
        </Card>
      </div>
    </AppShell>
  );
}
