import { useCallback, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  ArrowLeft, Camera, Clapperboard, Clock, Download, Globe, House, Info, LayoutGrid, Mail, MapPin,
  Menu, MessageCircle, Newspaper, Phone, Send, ShieldCheck, Sparkles, UserRound, X,
} from 'lucide-react';
import clsx from 'clsx';
import { parseListSetting, telephoneHref, useSite } from '../lib/site';
import { PublicSeoExtras, EnamadBadge } from '../lib/trust-seo';
import { useAuth, homeFor } from '../lib/auth';
import { useBrand, BrandLockup } from '../lib/brand';
import { Skyline } from './visual';
import { AppStoreButtons } from './app-store-buttons';
import { ChatWidget } from './ChatWidget';
import { ThemeToggle } from '../lib/theme';
import { SiteAnnouncement } from './SiteAnnouncement';
import { NewYearCard } from './new-year-card';
import { CustomerPhoneFirstFlow } from './auth/CustomerPhoneFirstFlow';
import { ANDROID_APK_PATH } from '../lib/android-app';

const links = [
  { to: '/', label: 'خانه', end: true, icon: <House className="size-4" /> },
  { to: '/services', label: 'خدمات', icon: <LayoutGrid className="size-4" /> },
  { to: '/blog', label: 'بلاگ', icon: <Newspaper className="size-4" /> },
  { to: '/assistant', label: 'دستیار هوشمند', icon: <Sparkles className="size-4" /> },
  { to: '/contact', label: 'تماس با ما', icon: <Phone className="size-4" /> },
  { to: '/legal', label: 'قوانین و حریم خصوصی', icon: <Info className="size-4" /> },
];

function socialIcon(title: string) {
  if (title.includes('تلگرام')) return <Send className="size-4" />;
  if (title.includes('اینستا')) return <Camera className="size-4" />;
  if (title.includes('آپارات') || title.includes('ویدیو')) return <Clapperboard className="size-4" />;
  if (title.includes('ایتا') || title.includes('بله') || title.includes('واتساپ') || title.includes('سروش')) return <MessageCircle className="size-4" />;
  return <Globe className="size-4" />;
}

interface SocialLink { title: string; url: string }

export function PublicLayout({ children }: { children: ReactNode }) {
  const { site, setting } = useSite();
  const { user } = useAuth();
  const brand = useBrand();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const closeAuth = useCallback(() => setAuthOpen(false), []);
  const openAuth = useCallback(() => { setOpen(false); setAuthOpen(true); }, []);
  const isCustomerAuthRoute = location.pathname === '/login' || location.pathname === '/register';

  const socials = parseListSetting<SocialLink>(setting('site.social_links'), [])
    .filter((item) => item?.title && item?.url);
  const contactPhone = setting('contact.phone') || '+98 56 9101 0250';
  const contactAddress = setting('contact.address') || 'باهنر غربی، پلاک ۵۶';
  const appUrl = ANDROID_APK_PATH;
  const panelLink = homeFor(user);
  const dockItems: { to: string; label: string; icon: ReactNode; end?: boolean }[] = [
    { to: '/', label: 'خانه', icon: <House className="size-5" />, end: true },
    { to: '/services', label: 'خدمات', icon: <LayoutGrid className="size-5" /> },
    { to: '/blog', label: 'بلاگ', icon: <Newspaper className="size-5" /> },
    { to: '/assistant', label: 'دستیار', icon: <Sparkles className="size-5" /> },
    user
      ? { to: panelLink, label: 'پنل من', icon: <UserRound className="size-5" /> }
      : { to: '/login', label: 'ورود', icon: <UserRound className="size-5" /> },
  ];

  return (
    <div className="flex min-h-dvh flex-col">
      <PublicSeoExtras />
      <div className="print:hidden"><SiteAnnouncement /></div>
      {/* Small New Year corner card: a real discount code, dismissible for a
          day, and only while the code is actually redeemable. */}
      <NewYearCard />

      <header className="glass sticky top-0 z-30 print:hidden">
        <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-3 sm:gap-3 sm:px-6">
          <Link to="/" className="min-w-0 flex-1 rounded-2xl transition hover:opacity-90 lg:flex-none" aria-label={brand.name}>
            <BrandLockup compact />
          </Link>

          <nav className="mx-auto hidden items-center gap-1 rounded-full border border-line bg-surface-2/80 p-1 shadow-xs lg:flex" aria-label="ناوبری اصلی">
            {links.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                end={link.end}
                className={({ isActive }) => clsx(
                  'flex items-center gap-1.5 rounded-full px-4 py-2 text-sm whitespace-nowrap transition',
                  isActive
                    ? 'bg-primary font-bold text-primary-fg shadow-md shadow-primary/30'
                    : 'text-navy-600 hover:bg-surface hover:text-navy-900',
                )}
              >
                {link.icon}
                {link.label}
              </NavLink>
            ))}
          </nav>

          {contactPhone && (
            <a href={telephoneHref(contactPhone)} className="hidden items-center gap-1.5 text-sm font-medium text-navy-600 transition hover:text-navy-900 xl:flex">
              <Phone className="size-4" /> <span dir="ltr">{contactPhone}</span>
            </a>
          )}

          <ThemeToggle className="shrink-0" />

          {user ? (
            <Link to={panelLink} className="btn-primary btn-sm shrink-0">
              پنل من <ArrowLeft className="size-4" />
            </Link>
          ) : isCustomerAuthRoute ? (
            <Link to="/login" className="btn-primary btn-sm shrink-0">
              <UserRound className="size-4" /> <span className="sm:hidden">ورود</span><span className="hidden sm:inline">ورود / ثبت‌نام</span>
            </Link>
          ) : (
            <button type="button" onClick={openAuth} className="btn-primary btn-sm shrink-0" aria-label="ورود">
              <UserRound className="size-4" /> <span className="sm:hidden">ورود</span><span className="hidden sm:inline">ورود / ثبت‌نام</span>
            </button>
          )}

          <button className="icon-btn shrink-0 lg:hidden" onClick={() => setOpen((v) => !v)} aria-label="منو" aria-expanded={open}>
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>

        {open && (
          <div className="animate-pop border-t border-line bg-surface px-4 py-3 lg:hidden">
            <div className="flex flex-col gap-1">
              {links.map((link) => (
                <NavLink
                  key={link.to}
                  to={link.to}
                  end={link.end}
                  onClick={() => setOpen(false)}
                  className={({ isActive }) => clsx(
                    'flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm transition',
                    isActive ? 'bg-primary-soft font-bold text-accent' : 'text-navy-700 hover:bg-surface-3',
                  )}
                >
                  {link.icon}
                  {link.label}
                </NavLink>
              ))}
              {!user && (isCustomerAuthRoute
                ? <Link to="/login" className="btn-primary mt-2 justify-center" onClick={() => setOpen(false)}>ورود یا ثبت‌نام با شماره موبایل</Link>
                : <button type="button" className="btn-primary mt-2 justify-center" onClick={openAuth}>ورود یا ثبت‌نام با شماره موبایل</button>)}
            </div>
          </div>
        )}
      </header>

      {site?.maintenance && (
        <div className="bg-amber-50 px-4 py-2 text-center text-xs text-amber-800 ring-1 ring-amber-200 print:hidden">
          سامانه در حال به‌روزرسانی است؛ برخی بخش‌ها موقتاً در دسترس نیستند.
        </div>
      )}

      <main className="flex-1">{children}</main>

      <footer className="relative mt-16 overflow-hidden border-t border-shell-line bg-shell text-shell-muted print:hidden">
        <div aria-hidden="true" className="pointer-events-none absolute -top-32 left-1/4 size-80 rounded-full bg-brand-500/15 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -top-24 right-0 size-64 rounded-full bg-brand-400/10 blur-3xl" />
        <div className="relative mx-auto max-w-7xl px-4 pt-12 pb-6 sm:px-6">
          <div className="flex flex-wrap items-center gap-x-10 gap-y-7">
            <div>
              <BrandLockup />
              <p className="mt-3 max-w-xs text-[13px] leading-6 text-shell-muted">{brand.tagline || setting('site.description') || 'آیندهٔ خدمات دولتی، همین‌جاست…'}</p>
            </div>

            <nav aria-label="پیوندهای فوتر" className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
              {[
                { to: '/', label: 'خانه' },
                { to: '/services', label: 'خدمات' },
                { to: '/blog', label: 'بلاگ' },
                { to: '/assistant', label: 'دستیار هوشمند' },
                { to: '/download', label: 'دانلود اپلیکیشن' },
                { to: '/login', label: 'ورود مشتریان' },
                { to: '/contact', label: 'تماس با ما' },
                { to: '/legal#terms', label: 'شرایط استفاده' },
                { to: '/legal#privacy', label: 'حریم خصوصی' },
              ].map((link, index, arr) => (
                <span key={link.to} className="flex items-center gap-2">
                  <Link to={link.to} className="rounded-lg px-2 py-1 transition hover:text-shell-fg">{link.label}</Link>
                  {index < arr.length - 1 && <span aria-hidden="true" className="h-3.5 w-px bg-shell-line" />}
                </span>
              ))}
            </nav>

            {socials.length > 0 && (
              <div className="ms-auto flex items-center gap-2">
                {socials.map((social) => (
                  <a
                    key={`${social.title}-${social.url}`}
                    href={social.url}
                    target="_blank"
                    rel="noreferrer"
                    title={social.title}
                    aria-label={social.title}
                    className="grid size-10 place-items-center rounded-full border border-shell-line bg-surface/75 text-shell-fg transition hover:-translate-y-0.5 hover:border-line-strong hover:bg-surface dark:border-white/15 dark:bg-white/5 dark:hover:border-white/30 dark:hover:bg-white/10"
                  >
                    {socialIcon(social.title)}
                  </a>
                ))}
              </div>
            )}
          </div>

          <div className="mt-9 flex flex-wrap items-center gap-x-8 gap-y-2.5 border-t border-shell-line pt-5 text-xs text-shell-muted">
            {contactAddress && <span className="flex items-center gap-1.5"><MapPin className="size-3.5 text-accent" />{contactAddress}</span>}
            {contactPhone && (
              <a href={telephoneHref(contactPhone)} className="flex items-center gap-1.5 transition hover:text-shell-fg">
                <Phone className="size-3.5 text-accent" /> <span dir="ltr">{contactPhone}</span>
              </a>
            )}
            {setting('office.email') && (
              <a href={`mailto:${setting('office.email')}`} className="flex items-center gap-1.5 transition hover:text-shell-fg">
                <Mail className="size-3.5 text-accent" /> <span dir="ltr">{setting('office.email')}</span>
              </a>
            )}
            {setting('office.working_hours') && <span className="flex items-center gap-1.5"><Clock className="size-3.5 text-accent" />{setting('office.working_hours')}</span>}
            {(appUrl || setting('landing.app_bazaar_url') || setting('landing.app_myket_url')) && (
              <AppStoreButtons
                className="ms-auto"
                size="compact"
                links={{
                  direct: appUrl || undefined,
                  bazaar: setting('landing.app_bazaar_url') || undefined,
                  myket: setting('landing.app_myket_url') || undefined,
                  directLabel: setting('landing.app_button_label') || 'دانلود مستقیم',
                  showComingSoon: setting('landing.app_coming_soon') !== 'false',
                }}
              />
            )}
          </div>
        </div>

        <Skyline className="relative block h-14 w-full text-navy-900/[0.06] dark:text-white/[0.07]" />
        <div className="relative border-t border-shell-line px-4 pt-4 pb-20 text-center text-xs text-shell-muted lg:pb-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <span>© {setting('site.footer_text')} – {brand.name}</span>
            <EnamadBadge />
          </div>
        </div>
      </footer>

      <nav aria-label="دسترسی سریع موبایل" className="mobile-dock fixed inset-x-0 bottom-0 z-30 flex justify-around border-t border-line px-2 pt-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden print:hidden">
        {dockItems.map((item) => item.to === '/login' && !isCustomerAuthRoute ? (
          <button
            key={`${item.to}-${item.label}`}
            type="button"
            onClick={openAuth}
            aria-label="ورود"
            className="relative flex min-h-14 min-w-14 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 text-[10px] text-navy-500 transition hover:text-navy-800"
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ) : (
          <NavLink
            key={`${item.to}-${item.label}`}
            to={item.to}
            end={item.end}
            className={({ isActive }) => clsx(
              'relative flex min-h-14 min-w-14 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 text-[10px] transition',
              isActive ? 'bg-primary-soft font-bold text-accent shadow-inner' : 'text-navy-500 hover:text-navy-800',
            )}
          >
            {({ isActive }) => (
              <>
                <span aria-hidden="true" className={clsx('absolute top-0 h-0.5 w-6 rounded-full bg-brand-700 transition-opacity', isActive ? 'opacity-100' : 'opacity-0')} />
                {item.icon}
                <span>{item.label}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="print:hidden"><ChatWidget placement="page" /></div>
      {authOpen && <CustomerPhoneFirstFlow presentation="modal" onClose={closeAuth} />}
    </div>
  );
}

