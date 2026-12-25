import { Link } from 'react-router-dom';
import {
  ArrowLeft, Building2, Clock3, ExternalLink, Headphones, Mail, MapPin,
  MessageCircle, Navigation, Phone, ShieldCheck, Ticket,
} from 'lucide-react';
import { PublicLayout } from '../../components/public-layout';
import { useAuth } from '../../lib/auth';
import { useBrand } from '../../lib/brand';
import { useSeo } from '../../lib/seo';
import { telephoneHref, useSite } from '../../lib/site';

const DEFAULT_PHONE = '+98 56 9101 0250';
const DEFAULT_ADDRESS = 'باهنر غربی، پلاک ۵۶';
const DEFAULT_LATITUDE = 32.862765;
const DEFAULT_LONGITUDE = 59.219895;

function numericSetting(raw: string, fallback: number, min: number, max: number): number {
  if (!raw.trim()) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

export function ContactPage() {
  const { setting } = useSite();
  const { user, can } = useAuth();
  const brand = useBrand();

  const pageTitle = setting('contact.page_title').trim() || 'تماس با ما';
  const intro = setting('contact.intro').trim();
  const supportNote = setting('contact.support_note').trim();
  const officeName = setting('office.name').trim() || brand.name;
  const phone = setting('contact.phone').trim() || DEFAULT_PHONE;
  const address = setting('contact.address').trim() || DEFAULT_ADDRESS;
  const locality = setting('contact.city').trim();
  const region = setting('contact.province').trim();
  const city = [locality, region].filter(Boolean).join('، ');
  const email = setting('office.email').trim();
  const postalCode = setting('office.postal_code').trim();
  const workingHours = setting('office.working_hours').trim();
  const mapEnabled = setting('contact.map_enabled') !== 'false';
  const mapTitle = setting('contact.map_title').trim() || 'موقعیت دفتر و مسیریابی';
  const latitude = numericSetting(setting('contact.map_latitude'), DEFAULT_LATITUDE, -90, 90);
  const longitude = numericSetting(setting('contact.map_longitude'), DEFAULT_LONGITUDE, -180, 180);
  const zoom = numericSetting(setting('contact.map_zoom'), 16, 10, 19);
  const delta = 0.02 * (16 / zoom);
  const mapQuery = new URLSearchParams({
    bbox: `${longitude - delta},${latitude - delta},${longitude + delta},${latitude + delta}`,
    layer: 'mapnik',
    marker: `${latitude},${longitude}`,
  });
  const embedUrl = `https://www.openstreetmap.org/export/embed.html?${mapQuery.toString()}`;
  const directionsUrl = `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=${zoom}/${latitude}/${longitude}`;
  const chatEnabled = setting('support.guest_chat_enabled') !== 'false';
  const chatAvailable = !user ? chatEnabled : user.kind === 'customer' || can('support.view');
  const supportPath = user?.kind === 'customer'
    ? '/app/support'
    : user?.kind === 'admin'
      ? '/admin/support'
      : user
        ? '/staff/support'
        : '/login?next=%2Fapp%2Fsupport';

  const fullAddress = [address, city].filter(Boolean).join('، ');
  const postalAddress = address || locality || region || postalCode ? {
    '@type': 'PostalAddress',
    ...(address ? { streetAddress: address } : {}),
    ...(locality ? { addressLocality: locality } : {}),
    ...(region ? { addressRegion: region } : {}),
    ...(postalCode ? { postalCode } : {}),
    addressCountry: 'IR',
  } : undefined;
  const seoTitle = `${pageTitle} | ${brand.name}`;
  const seoDescription = intro || `راه‌های تماس با ${officeName}: تماس تلفنی، گفت‌وگوی آنلاین، ثبت تیکت پشتیبانی و مشاهدهٔ نشانی دفتر روی نقشه.`;
  useSeo({
    title: seoTitle,
    description: seoDescription,
    canonical: '/contact',
    type: 'website',
    ogTitle: seoTitle,
    ogDescription: seoDescription,
    siteName: brand.name,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'ContactPage',
          name: seoTitle,
          url: typeof window !== 'undefined' ? `${window.location.origin}/contact` : '/contact',
          inLanguage: 'fa-IR',
          mainEntity: {
            '@type': 'Organization',
            name: officeName,
            telephone: phone,
            ...(email ? { email } : {}),
            ...(postalAddress ? { address: postalAddress } : {}),
            ...(mapEnabled ? { geo: { '@type': 'GeoCoordinates', latitude, longitude } } : {}),
          },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'خانه', item: typeof window !== 'undefined' ? `${window.location.origin}/` : '/' },
            { '@type': 'ListItem', position: 2, name: pageTitle, item: typeof window !== 'undefined' ? `${window.location.origin}/contact` : '/contact' },
          ],
        },
      ],
    },
  });

  const openChat = () => window.dispatchEvent(new Event('pishkan:open-chat'));

  return (
    <PublicLayout>
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-10">
        <nav aria-label="مسیر صفحه" className="mb-4 text-xs text-navy-500">
          <Link to="/" className="rounded underline-offset-4 hover:text-accent hover:underline">خانه</Link>
          <ArrowLeft aria-hidden="true" className="mx-1 inline size-3.5" />
          <span aria-current="page" className="font-semibold text-navy-700">{pageTitle}</span>
        </nav>

        <header className="relative isolate overflow-hidden rounded-[1.75rem] border border-brand-200 bg-gradient-to-br from-brand-50 via-surface to-cyan-50 p-5 shadow-soft dark:from-brand-950/50 dark:via-surface dark:to-cyan-950/30 sm:p-8 lg:p-10">
          <div aria-hidden="true" className="pointer-events-none absolute -left-12 -top-16 -z-10 size-64 rounded-full bg-brand-400/10 blur-3xl" />
          <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
            <div>
              <span className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-surface/80 px-3 py-1.5 text-xs font-bold text-accent">
                <Headphones aria-hidden="true" className="size-4" /> پاسخ‌گویی و پشتیبانی
              </span>
              <h1 className="mt-4 text-2xl font-black leading-tight text-navy-950 sm:text-3xl lg:text-4xl">{pageTitle}</h1>
              {intro && <p className="mt-3 max-w-3xl text-sm leading-8 text-navy-700 sm:text-base">{intro}</p>}
              <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-navy-800">
                <Building2 aria-hidden="true" className="size-4 text-accent" /> {officeName}
              </p>
            </div>
            <a href={telephoneHref(phone)} className="inline-flex min-h-14 items-center justify-center gap-3 rounded-2xl bg-brand-700 px-5 py-3 text-sm font-extrabold text-white shadow-lg shadow-brand-900/15 transition hover:-translate-y-0.5 hover:bg-brand-800 dark:hover:bg-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2">
              <Phone aria-hidden="true" className="size-5" />
              <span className="text-right"><span className="block text-[10px] font-medium text-white/85">تماس تلفنی</span><span dir="ltr" className="block">{phone}</span></span>
              <ArrowLeft aria-hidden="true" className="size-4" />
            </a>
          </div>
        </header>

        <section aria-labelledby="contact-methods-title" className="mt-6">
          <div className="mb-3 flex items-end justify-between gap-4">
            <div>
              <p className="text-xs font-bold text-accent">راه‌های ارتباطی</p>
              <h2 id="contact-methods-title" className="mt-1 text-lg font-black text-navy-950 sm:text-xl">چطور می‌توانیم کمک کنیم؟</h2>
            </div>
            <ShieldCheck aria-hidden="true" className="hidden size-7 text-emerald-700 sm:block" />
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <article className="flex flex-col rounded-2xl border border-line bg-surface p-5 shadow-xs transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="grid size-11 place-items-center rounded-xl bg-brand-50 text-accent"><MessageCircle aria-hidden="true" className="size-5" /></div>
              <h3 className="mt-4 font-extrabold text-navy-900">گفت‌وگوی آنلاین</h3>
              <p className="mt-2 flex-1 text-sm leading-7 text-navy-600">برای یک پرسش کوتاه یا شروع گفت‌وگو با پشتیبانی، پیام خود را در پنجرهٔ چت بنویسید.</p>
              <button type="button" onClick={openChat} disabled={!chatAvailable} className="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-4 py-2 text-sm font-bold text-accent transition hover:bg-brand-100 disabled:cursor-not-allowed disabled:opacity-60">
                <MessageCircle aria-hidden="true" className="size-4" />
                {chatAvailable ? 'شروع گفت‌وگو' : 'چت مهمان موقتاً غیرفعال است'}
              </button>
            </article>

            <article className="flex flex-col rounded-2xl border border-line bg-surface p-5 shadow-xs transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="grid size-11 place-items-center rounded-xl bg-sky-50 text-sky-800"><Ticket aria-hidden="true" className="size-5" /></div>
              <h3 className="mt-4 font-extrabold text-navy-900">تیکت پشتیبانی</h3>
              <p className="mt-2 flex-1 text-sm leading-7 text-navy-600">برای پیگیری پرونده یا دریافت پاسخ مکتوب، تیکت را در حساب خود ثبت کنید. برای ثبت یا مشاهدهٔ تیکت لازم است وارد شوید.</p>
              <Link to={supportPath} className="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-bold text-sky-900 transition hover:bg-sky-100">
                <Ticket aria-hidden="true" className="size-4" /> {user ? 'ورود به تیکت‌های پشتیبانی' : 'ورود و ثبت تیکت'} <ArrowLeft aria-hidden="true" className="size-4" />
              </Link>
            </article>

            <article className="flex flex-col rounded-2xl border border-line bg-surface p-5 shadow-xs transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="grid size-11 place-items-center rounded-xl bg-emerald-50 text-emerald-800"><Phone aria-hidden="true" className="size-5" /></div>
              <h3 className="mt-4 font-extrabold text-navy-900">تماس تلفنی</h3>
              <p className="mt-2 flex-1 text-sm leading-7 text-navy-600">اگر تماس تلفنی برایتان مناسب‌تر است، از این شماره با دفتر تماس بگیرید.</p>
              <a href={telephoneHref(phone)} className="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-bold text-emerald-900 transition hover:bg-emerald-100">
                <Phone aria-hidden="true" className="size-4" /><span dir="ltr">{phone}</span>
              </a>
            </article>
          </div>
          {supportNote && (
            <p className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-6 text-amber-900">
              <ShieldCheck aria-hidden="true" className="mt-1 size-4 shrink-0" />{supportNote}
            </p>
          )}
        </section>

        <section aria-labelledby="office-details-title" className="mt-6 grid items-start gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(18rem,0.8fr)]">
          <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-xs">
            <div className="flex flex-col gap-4 border-b border-line p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
              <div>
                <p className="text-xs font-bold text-accent">نشانی و موقعیت</p>
                <h2 id="office-details-title" className="mt-1 text-lg font-black text-navy-950">{mapTitle}</h2>
                <p className="mt-2 flex items-start gap-2 text-sm leading-7 text-navy-700">
                  <MapPin aria-hidden="true" className="mt-1 size-4 shrink-0 text-accent" />
                  <span>{fullAddress}{postalCode && <span className="mt-1 block text-xs text-navy-500">کد پستی: <bdi dir="ltr" className="font-mono">{postalCode}</bdi></span>}</span>
                </p>
              </div>
              {mapEnabled && <a href={directionsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-line bg-surface-2 px-4 py-2 text-xs font-bold text-navy-800 transition hover:bg-surface-3">
                <Navigation aria-hidden="true" className="size-4 text-accent" /> مسیریابی <ExternalLink aria-hidden="true" className="size-3.5" />
              </a>}
            </div>
            {mapEnabled ? (
              <div className="relative bg-surface-3">
                <iframe
                  title={mapTitle}
                  src={embedUrl}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-72 w-full border-0 sm:h-80"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-[10px] text-navy-500">
                  <span>موقعیت بر اساس مختصات کارت ویزیت دیجیتال</span>
                  <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">© مشارکت‌کنندگان OpenStreetMap</a>
                </div>
              </div>
            ) : (
              <div className="p-5 text-sm text-navy-600">نمایش نقشه از تنظیمات مدیریت غیرفعال است؛ نشانی دفتر همچنان در دسترس است.</div>
            )}
          </div>

          <aside className="space-y-3">
            <div className="rounded-2xl border border-line bg-surface p-5 shadow-xs">
              <h2 className="flex items-center gap-2 font-extrabold text-navy-900"><Building2 aria-hidden="true" className="size-4 text-accent" />اطلاعات دفتر</h2>
              <dl className="mt-4 space-y-3 text-sm">
                <div><dt className="text-xs text-navy-500">نام دفتر</dt><dd className="mt-1 font-semibold text-navy-800">{officeName}</dd></div>
                <div><dt className="text-xs text-navy-500">نشانی</dt><dd className="mt-1 leading-7 text-navy-800">{fullAddress}</dd></div>
                {email && <div><dt className="text-xs text-navy-500">ایمیل</dt><dd className="mt-1"><a href={`mailto:${email}`} className="inline-flex items-center gap-2 font-semibold text-accent underline-offset-4 hover:underline"><Mail aria-hidden="true" className="size-4" /><span dir="ltr">{email}</span></a></dd></div>}
                {workingHours && <div><dt className="text-xs text-navy-500">ساعات پاسخ‌گویی</dt><dd className="mt-1 flex items-start gap-2 leading-7 text-navy-800"><Clock3 aria-hidden="true" className="mt-1 size-4 text-accent" />{workingHours}</dd></div>}
              </dl>
            </div>
            <div className="rounded-2xl border border-brand-200 bg-gradient-to-br from-brand-50 to-surface p-5">
              <h2 className="flex items-center gap-2 font-extrabold text-navy-900"><Headphones aria-hidden="true" className="size-4 text-accent" />پیش از ارسال پیام</h2>
              <p className="mt-2 text-sm leading-7 text-navy-700">برای پیگیری سریع‌تر، کد پیگیری درخواست را در تیکت وارد کنید. اطلاعات محرمانه را در پیام عمومی یا گفت‌وگو ارسال نکنید.</p>
              <Link to="/legal#privacy" className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-accent underline-offset-4 hover:underline">مشاهدهٔ سیاست حریم خصوصی <ArrowLeft aria-hidden="true" className="size-3.5" /></Link>
            </div>
          </aside>
        </section>

        {(email || workingHours) && <p className="sr-only">{email && `ایمیل: ${email}. `}{workingHours && `ساعات پاسخ‌گویی: ${workingHours}`}</p>}
      </div>
    </PublicLayout>
  );
}
