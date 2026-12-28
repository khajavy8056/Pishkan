import { Download, Store, Smartphone, Bell, Send, Wallet, Folder, ShieldCheck, CheckCircle2, Apple, Globe2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PublicLayout } from '../../components/public-layout';
import { useSite } from '../../lib/site';
import { useBrand } from '../../lib/brand';
import { useSeo } from '../../lib/seo';
import { ANDROID_APK_PATH } from '../../lib/android-app';

function StoreButton({
  href,
  icon,
  title,
  hint,
  tone,
  download = false,
}: {
  href?: string;
  icon: React.ReactNode;
  title: string;
  hint: string;
  tone: 'primary' | 'bazaar' | 'myket' | 'ios';
  download?: boolean;
}) {
  const base = 'flex items-center gap-3 rounded-2xl border px-4 py-3 text-right transition';
  const tones: Record<string, string> = {
    primary: 'border-brand-200 bg-brand-50 text-brand-900 hover:bg-brand-100',
    bazaar: 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100',
    myket: 'border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100',
    ios: 'border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100',
  };
  const content = (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/80 ring-1 ring-black/5">{icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-bold">{title}</span>
        <span className="block text-[11px] opacity-75">{href ? hint : 'به‌زودی'}</span>
      </span>
    </>
  );
  if (!href) {
    return <div className={`${base} ${tones[tone]} opacity-70`} aria-disabled="true">{content}</div>;
  }
  const external = /^https?:\/\//i.test(href);
  return (
    <a
      href={href}
      download={download ? '' : undefined}
      className={`${base} ${tones[tone]}`}
      {...(external && !download ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
    >
      {content}
    </a>
  );
}

export function DownloadAppPage() {
  const { setting } = useSite();
  const brand = useBrand();
  const siteName = brand.name || 'تک پیشخوان';

  const directUrl = ANDROID_APK_PATH;
  const bazaarUrl = String(setting('landing.app_bazaar_url') || '').trim();
  const myketUrl = String(setting('landing.app_myket_url') || '').trim();
  const appTitle = String(setting('landing.app_title') || '').trim() || 'اپلیکیشن اندروید ' + siteName;
  const appText = String(setting('landing.app_text') || '').trim()
    || `با اپلیکیشن اندروید ${siteName} می‌توانید خدمات را سریع‌تر ثبت کنید، مدارک را از گوشی بارگذاری کنید، وضعیت پرونده را پیگیری کنید و اعلان‌ها را دریافت کنید.`;
  // iOS has no store listing: the web app is installed from Safari's
  // «Add to Home Screen», so the entry opens the install page that walks the
  // customer through exactly that.
  const iosUrl = String(setting('landing.app_ios_url') || '').trim() || 'https://wpa.takpishkhan.com/install';
  const iosRoot = (() => { try { return new URL(iosUrl).origin; } catch { return iosUrl; } })();
  const apkNote = String(setting('landing.app_apk_note') || '').trim()
    || 'نصب با APK مستقیم ممکن است در بعضی دستگاه‌ها نیازمند تأیید منبع باشد.';

  const baseOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const canonical = `${baseOrigin}/download`;
  const logo = String(setting('site.logo_url') || '').trim();
  const ogImageSetting = String(setting('seo.og_image_url') || '').trim();
  const toAbs = (v: string) => {
    const s = String(v || '').trim();
    if (!s) return undefined;
    if (/^https?:\/\//i.test(s)) return s;
    if (!baseOrigin) return undefined;
    try { return new URL(s.startsWith('/') ? s : `/${s}`, baseOrigin).toString(); } catch { return undefined; }
  };
  const image = toAbs(ogImageSetting) || toAbs(logo);

  const features = [
    { icon: Send, text: 'ثبت سریع درخواست خدمات' },
    { icon: Bell, text: 'اعلان فوری تغییر وضعیت پرونده' },
    { icon: Wallet, text: 'مدیریت کیف پول و پرداخت آنلاین' },
    { icon: Folder, text: 'بارگذاری و مدیریت مدارک از گوشی' },
    { icon: ShieldCheck, text: 'ورود امن و پیگیری شفاف' },
    { icon: Smartphone, text: 'دسترسی آسان به خدمات در هر زمان' },
  ];

  const pageTitle = `دانلود اپلیکیشن ${siteName} برای اندروید و آیفون`;
  const pageDescription = `دانلود اپلیکیشن ${siteName} برای اندروید (APK، بازار، مایکت) و آیفون (افزودن به صفحهٔ اصلی) برای ثبت درخواست، پیگیری پرونده، پرداخت آنلاین و دریافت اعلان. ${appText}`.slice(0, 320);

  const storeLinks = [bazaarUrl || undefined, myketUrl || undefined].filter(Boolean) as string[];
  const softwareAppJsonLd: Record<string, unknown> = {
    '@type': 'SoftwareApplication',
    name: `${siteName} Android`,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Android',
    description: pageDescription,
    url: canonical,
    downloadUrl: directUrl || undefined,
    installUrl: directUrl || bazaarUrl || myketUrl || undefined,
    ...(storeLinks.length ? { sameAs: storeLinks } : {}),
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'IRR' },
    publisher: { '@type': 'Organization', name: siteName, url: baseOrigin || undefined },
  };

  useSeo({
    title: pageTitle,
    description: pageDescription,
    keywords: [`دانلود اپلیکیشن ${siteName}`, `اپ اندروید ${siteName}`, `اپلیکیشن ${siteName}`, 'دانلود اپلیکیشن پیشخوان', 'اپ خدمات آنلاین', 'پیشخوان اندروید'].join(', '),
    canonical: '/download',
    image,
    type: 'website',
    siteName,
    ogTitle: pageTitle,
    ogDescription: pageDescription,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': `${canonical}#webpage`,
          url: canonical,
          name: pageTitle,
          description: pageDescription,
          inLanguage: 'fa-IR',
          isPartOf: baseOrigin ? { '@id': `${baseOrigin}/#website` } : undefined,
          about: { '@id': `${canonical}#app` },
        },
        { ...softwareAppJsonLd, '@id': `${canonical}#app` },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'خانه', item: baseOrigin ? `${baseOrigin}/` : '/' },
            { '@type': 'ListItem', position: 2, name: 'دانلود اپلیکیشن', item: canonical },
          ],
        },
        {
          '@type': 'FAQPage',
          mainEntity: [
            { '@type': 'Question', name: `اپلیکیشن ${siteName} برای چه سیستم‌عاملی است؟`, acceptedAnswer: { '@type': 'Answer', text: `اپلیکیشن ${siteName} برای گوشی‌های اندروید ارائه شده است و می‌توانید آن را به‌صورت مستقیم یا از فروشگاه‌های معتبر دریافت کنید.` } },
            { '@type': 'Question', name: `با اپلیکیشن ${siteName} چه کارهایی می‌توان انجام داد؟`, acceptedAnswer: { '@type': 'Answer', text: `می‌توانید خدمات را ثبت کنید، مدارک را بارگذاری کنید، وضعیت پرونده را پیگیری کنید، اعلان‌ها را دریافت کنید و پرداخت‌ها را انجام دهید.` } },
            { '@type': 'Question', name: 'نصب مستقیم APK امن است؟', acceptedAnswer: { '@type': 'Answer', text: apkNote } },
          ],
        },
      ],
    },
  });

  return (
    <PublicLayout>
      <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6">
        <nav aria-label="مسیر صفحه" className="mb-6 flex flex-wrap items-center gap-1.5 text-xs text-navy-500">
          <Link to="/" className="hover:text-navy-900">خانه</Link>
          <span aria-hidden="true" className="text-navy-300">/</span>
          <span className="font-medium text-navy-700" aria-current="page">دانلود اپلیکیشن</span>
        </nav>

        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-[0.72rem] font-extrabold text-brand-800">
              <Smartphone className="size-3.5" />
              اپلیکیشن اندروید و آیفون
            </span>
            <h1 className="mt-4 text-3xl font-black leading-[1.45] text-navy-900 sm:text-4xl">
              دانلود اپلیکیشن {siteName} برای اندروید و آیفون
            </h1>
            <p className="mt-4 max-w-2xl text-sm leading-8 text-navy-600 sm:text-base">
              {appText}
            </p>

            {/* Two platforms, two cards: the Android card carries every install
                route (APK, بازار, مایکت) and the iOS card carries the web-app
                routes, because iOS has no store listing here. Grouping them keeps
                the choice obvious instead of presenting four equal rows. */}
            <div className="mt-6 grid gap-4 sm:max-w-2xl sm:grid-cols-2" id="platforms">
              <section
                className="rounded-3xl border border-brand-200/70 bg-gradient-to-b from-brand-50 to-white p-4 shadow-soft"
                aria-labelledby="platform-android"
              >
                <header className="flex items-center justify-between gap-2">
                  <h2 id="platform-android" className="flex items-center gap-2 text-sm font-black text-navy-900">
                    <span className="grid size-8 place-items-center rounded-xl bg-brand-100 text-brand-800">
                      <Smartphone className="size-4" />
                    </span>
                    اندروید
                  </h2>
                  <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-bold text-navy-500 ring-1 ring-black/5">
                    نسخهٔ رسمی
                  </span>
                </header>
                <p className="mt-2 text-[11px] leading-6 text-navy-500">نسخهٔ کامل با اعلان‌ها؛ یکی از سه راه زیر را انتخاب کنید.</p>
                <div className="mt-3 grid gap-2">
                  <StoreButton tone="primary" href={directUrl || undefined} download icon={<Download className="size-5 text-accent" />} title="دانلود مستقیم APK" hint="نصب مستقیم نسخه اندروید" />
                  <StoreButton tone="bazaar" href={bazaarUrl || undefined} icon={<Store className="size-5 text-emerald-700" />} title="دریافت از کافه‌بازار" hint="صفحه رسمی اپ در بازار" />
                  <StoreButton tone="myket" href={myketUrl || undefined} icon={<Store className="size-5 text-sky-700" />} title="دریافت از مایکت" hint="صفحه رسمی اپ در مایکت" />
                </div>
              </section>

              <section
                className="rounded-3xl border border-slate-200 bg-gradient-to-b from-slate-50 to-white p-4 shadow-soft"
                aria-labelledby="platform-ios"
              >
                <header className="flex items-center justify-between gap-2">
                  <h2 id="platform-ios" className="flex items-center gap-2 text-sm font-black text-navy-900">
                    <span className="grid size-8 place-items-center rounded-xl bg-slate-200 text-slate-800">
                      <Apple className="size-4" />
                    </span>
                    آیفون (iOS)
                  </h2>
                  <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-bold text-navy-500 ring-1 ring-black/5">
                    وب‌اپ
                  </span>
                </header>
                <p className="mt-2 text-[11px] leading-6 text-navy-500">در سافاری باز کنید و «افزودن به صفحهٔ اصلی» را بزنید؛ مثل یک اپ مستقل باز می‌شود.</p>
                <div className="mt-3 grid gap-2">
                  <StoreButton tone="ios" href={iosUrl} icon={<Apple className="size-5 text-slate-700" />} title="افزودن به صفحهٔ اصلی" hint="راهنمای گام‌به‌گام نصب در سافاری" />
                  <StoreButton tone="ios" href={iosRoot} icon={<Globe2 className="size-5 text-slate-700" />} title="باز کردن نسخهٔ وب" hint="بدون نصب، همین حالا" />
                </div>
              </section>
            </div>

            <p className="mt-4 max-w-xl text-[12px] leading-6 text-navy-500">
              {apkNote}
            </p>
          </div>

          <div className="card p-6">
            <h2 className="text-lg font-black text-navy-900">امکانات اپلیکیشن {siteName}</h2>
            <p className="mt-2 text-sm leading-7 text-navy-500">
              همه چیز برای ثبت و پیگیری خدمات، در گوشی شما.
            </p>
            <ul className="mt-5 space-y-3">
              {features.map((feature) => {
                const Icon = feature.icon;
                return (
                  <li key={feature.text} className="flex items-start gap-3 text-sm text-navy-700">
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-brand-50 text-accent ring-1 ring-brand-100">
                      <Icon className="size-4" />
                    </span>
                    <span className="pt-1">{feature.text}</span>
                  </li>
                );
              })}
            </ul>

            <div className="mt-6 rounded-2xl bg-surface-2 p-4 ring-1 ring-line">
              <p className="flex items-center gap-2 text-sm font-bold text-navy-900">
                <CheckCircle2 className="size-4 text-emerald-700" />
                مناسب برای استفاده روزمره
              </p>
              <p className="mt-2 text-xs leading-6 text-navy-500">
                برای ثبت درخواست، پیگیری وضعیت، دریافت اعلان و مدیریت مدارک می‌توانید از نسخه وب هم استفاده کنید. اپلیکیشن اندروید تجربه سریع‌تری روی گوشی می‌دهد.
              </p>
            </div>
          </div>
        </div>
      </main>
    </PublicLayout>
  );
}
