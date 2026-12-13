import { type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { House, LayoutGrid, Newspaper, Sparkles, UserRound } from 'lucide-react';
import clsx from 'clsx';
import { homeFor, useAuth } from '../../lib/auth';
import { useBrand } from '../../lib/brand';
import { useSeo } from '../../lib/seo';
import { parseListSetting, useSite } from '../../lib/site';
import { ChatWidget } from '../../components/ChatWidget';
import { getReferral } from '../../lib/referral';
import { LandingTopNav } from '../../components/landing/LandingTopNav';
import { LandingPreloader } from '../../components/landing/LandingPreloader';
import { LandingHero } from '../../components/landing/LandingHero';
import {
  LandingCategoryRail,
  LandingServicesSection,
  LandingTicker,
} from '../../components/landing/LandingServices';
import { LandingStatsBand } from '../../components/landing/LandingStatsBand';
import { LandingJourney } from '../../components/landing/LandingJourney';
import { LandingAppSection } from '../../components/landing/LandingAppSection';
import {
  LandingCtaSection,
  LandingFaqSection,
  LandingFeaturesSection,
  LandingFooter,
} from '../../components/landing/LandingFaqCtaFooter';

export function HomePage() {
  const { user } = useAuth();
  const panelLink = homeFor(user);
  const navigate = useNavigate();
  const { setting } = useSite();
  const brand = useBrand();

  const faqItems = parseListSetting<{ q: string; a: string }>(setting('landing.faq'), []);
  const siteName = brand.name || String(setting('site.name') || '').trim() || 'تک پیشخوان';
  const tagline = String(setting('site.tagline') || '').trim();
  const seoTitle = String(setting('seo.meta_title') || '').trim() || (tagline ? `${siteName} | ${tagline}` : siteName);
  const seoDescription = String(setting('seo.meta_description') || '').trim()
    || String(setting('site.hero_subtitle') || setting('site.description') || '').trim()
    || `خدمات آنلاین ${siteName}؛ ثبت درخواست، پیگیری پرونده و دریافت خدمات اداری به‌صورت شفاف و سریع.`;
  const seoKeywords = String(setting('seo.meta_keywords') || '').trim() || undefined;
  const canonicalBase = String(setting('seo.canonical_base') || '').trim().replace(/\/+$/, '');
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const siteUrl = canonicalBase || origin;
  const canonical = canonicalBase ? `${canonicalBase}/` : (origin ? `${origin}/` : '/');
  const toAbs = (value: unknown) => {
    const v = String(value ?? '').trim();
    if (!v) return undefined;
    try { return new URL(v, siteUrl || window.location.origin).toString(); } catch { return undefined; }
  };
  const ogImage = toAbs(setting('seo.og_image_url')) || toAbs(setting('site.logo_url')) || undefined;
  const sameAs = parseListSetting<{ title?: string; url?: string }>(setting('footer.socials'), [])
    .map((s) => String(s?.url || '').trim())
    .filter((u) => /^https?:\/\//i.test(u));
  const phone = String(setting('site.phone') || '').trim();
  const email = String(setting('site.email') || '').trim();
  const address = String(setting('site.address') || '').trim();
  const logo = toAbs(setting('site.logo_url'));

  useSeo({
    title: seoTitle,
    description: seoDescription.slice(0, 320),
    keywords: seoKeywords,
    canonical,
    image: ogImage,
    type: 'website',
    siteName,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Organization',
          '@id': siteUrl ? `${siteUrl}/#organization` : undefined,
          name: siteName,
          url: siteUrl || undefined,
          logo: logo ? { '@type': 'ImageObject', url: logo } : undefined,
          image: ogImage,
          email: email || undefined,
          telephone: phone || undefined,
          address: address ? { '@type': 'PostalAddress', streetAddress: address, addressCountry: 'IR' } : undefined,
          ...(sameAs.length ? { sameAs } : {}),
        },
        {
          '@type': 'WebSite',
          '@id': siteUrl ? `${siteUrl}/#website` : undefined,
          name: siteName,
          url: siteUrl || undefined,
          inLanguage: 'fa-IR',
          publisher: siteUrl ? { '@id': `${siteUrl}/#organization` } : undefined,
          potentialAction: {
            '@type': 'SearchAction',
            target: `${siteUrl || ''}/services?q={search_term_string}`,
            'query-input': 'required name=search_term_string',
          },
        },
        {
          '@type': 'WebPage',
          '@id': canonical ? `${canonical}#webpage` : undefined,
          url: canonical,
          name: seoTitle,
          description: seoDescription.slice(0, 320),
          inLanguage: 'fa-IR',
          isPartOf: siteUrl ? { '@id': `${siteUrl}/#website` } : undefined,
          about: siteUrl ? { '@id': `${siteUrl}/#organization` } : undefined,
        },
        ...(faqItems.filter((f) => f?.q && f?.a).length
          ? [{
              '@type': 'FAQPage',
              '@id': canonical ? `${canonical}#faq` : undefined,
              mainEntity: faqItems.filter((f) => f?.q && f?.a).slice(0, 30).map((f) => ({
                '@type': 'Question',
                name: String(f.q).trim(),
                acceptedAnswer: { '@type': 'Answer', text: String(f.a).trim() },
              })),
            }]
          : []),
      ].filter(Boolean),
    },
  });

  const openAuth = (_tab: 'login' | 'register' = 'login') => {
    // Customer login and signup share the same phone-first entrance. Skip the
    // extra "continue with mobile" dialog so the phone field is the first step.
    const referral = new URLSearchParams(window.location.search).get('ref') || getReferral();
    const query = new URLSearchParams();
    if (referral) query.set('ref', referral);
    const search = query.toString();
    navigate(`/login${search ? `?${search}` : ''}`);
  };

  const dockLinks: { to: string; label: string; icon: ReactNode; end?: boolean }[] = [
    { to: '/', label: 'خانه', icon: <House className="size-5" />, end: true },
    { to: '/services', label: 'خدمات', icon: <LayoutGrid className="size-5" /> },
    { to: '/blog', label: 'بلاگ', icon: <Newspaper className="size-5" /> },
    { to: '/assistant', label: 'دستیار', icon: <Sparkles className="size-5" /> },
  ];

  return (
    <>
      <div className="landing-shell">
        <div className="landing-bg-stage" aria-hidden="true">
          <div className="aurora">
            <div className="aurora-blob a1" />
            <div className="aurora-blob a2" />
            <div className="aurora-blob a3" />
          </div>
          <div className="dot-grid" />
          <div className="grain" />
        </div>

        <LandingPreloader />
        <LandingTopNav onOpenAuth={openAuth} />

        <main id="main-content">
          <LandingHero />
          <LandingTicker />
          <LandingCategoryRail />
          <LandingServicesSection />
          <LandingStatsBand />
          <LandingJourney />
          <LandingAppSection />
          <LandingFeaturesSection />
          <LandingFaqSection />
          <LandingCtaSection />
        </main>

        <LandingFooter />
      </div>

      <nav
        aria-label="دسترسی سریع موبایل"
        className="mobile-dock fixed inset-x-0 bottom-0 z-30 flex justify-around border-t border-line px-2 pt-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
      >
        {dockLinks.map((item) => (
          <NavLink
            key={`${item.to}-${item.label}`}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              clsx(
                'relative flex min-h-14 min-w-14 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 text-[10px] transition',
                isActive ? 'bg-primary-soft font-bold text-accent shadow-inner' : 'text-navy-500 hover:text-navy-800',
              )
            }
          >
            {({ isActive }) => (
              <>
                <span
                  aria-hidden="true"
                  className={clsx(
                    'absolute top-0 h-0.5 w-6 rounded-full bg-brand-700 transition-opacity',
                    isActive ? 'opacity-100' : 'opacity-0',
                  )}
                />
                {item.icon}
                <span>{item.label}</span>
              </>
            )}
          </NavLink>
        ))}

        {user ? (
          <NavLink
            to={panelLink}
            className={({ isActive }) =>
              clsx(
                'relative flex min-h-14 min-w-14 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 text-[10px] transition',
                isActive ? 'bg-primary-soft font-bold text-accent shadow-inner' : 'text-navy-500 hover:text-navy-800',
              )
            }
          >
            <UserRound className="size-5" />
            <span>پنل من</span>
          </NavLink>
        ) : (
          <button
            type="button"
            onClick={() => openAuth('login')}
            className="relative flex min-h-14 min-w-14 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 text-[10px] text-navy-500 transition hover:text-navy-800"
          >
            <UserRound className="size-5" />
            <span>ورود</span>
          </button>
        )}
      </nav>

      <ChatWidget placement="page" />
    </>
  );
}
