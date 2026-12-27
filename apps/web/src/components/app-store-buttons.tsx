/**
 * Android install buttons.
 *
 * Three ways to install: a direct APK from this server at the fixed
 * `/downloads/pishkan-android-latest.apk` path, plus the store pages configured
 * for Café Bazaar and Myket. The direct URL is supplied by callers and never
 * points customers to an external release host; unconfigured store links show
 * a disabled "coming soon" card instead of a dead link.
 *
 * The store glyphs are drawn here as inline SVG rather than shipped as image
 * files. They are simplified marks — a shop bag for Bazaar, a rounded "m" for
 * Myket — deliberately not reproductions of the official logos, so nothing in
 * the repo is a copied trademark. Swap in the real assets from each store's
 * press kit once the app is listed there.
 */
import { Check, Download, Store } from 'lucide-react';
import clsx from 'clsx';

export interface AppLinks {
  /** Direct APK. */
  direct?: string;
  bazaar?: string;
  myket?: string;
  /** Label for the direct button. */
  directLabel?: string;
  /** Render "coming soon" cards for stores that have no link. */
  showComingSoon?: boolean;
  /** Optional override for the iOS installable web app. */
  ios?: string;
}

type Destination = {
  id: 'direct' | 'bazaar' | 'myket';
  href?: string;
  label: string;
  hint: string;
  /** Tailwind-free inline colours so the surface reads as each store at a glance. */
  style: { backgroundImage: string; boxShadow: string };
  glyph: React.ReactNode;
};

/** Café Bazaar's mark: a shopping bag with a handle. */
function BazaarGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[1.15em]">
      <path
        d="M6.2 8.4h11.6a1.6 1.6 0 0 1 1.59 1.44l.7 8.1A2.2 2.2 0 0 1 17.9 20.4H6.1a2.2 2.2 0 0 1-2.19-2.46l.7-8.1A1.6 1.6 0 0 1 6.2 8.4Z"
        fill="currentColor"
      />
      <path
        d="M8.7 9.2V7.1a3.3 3.3 0 0 1 6.6 0v2.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Myket's mark: a rounded lowercase "m" in its blue. */
function MyketGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[1.15em]">
      <path
        d="M4 18V9.6a1 1 0 0 1 1.7-.7l2.9 2.9a1.4 1.4 0 0 0 2 0l2.9-2.9a1 1 0 0 1 1.7.7V18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="18.2" cy="15.4" r="1.7" fill="currentColor" />
    </svg>
  );
}

/** A neutral badge for the direct download. */
function DirectGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[1.15em]">
      <path d="M12 4v9" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M7.6 9.6 12 14l4.4-4.4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 17.4h14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function AppStoreButtons({
  links,
  className,
  size = 'md',
}: {
  links: AppLinks;
  className?: string;
  size?: 'compact' | 'md' | 'lg';
}) {
  const compact = size === 'compact';
  const destinations: Destination[] = [
    {
      id: 'direct',
      href: links.direct,
      label: links.directLabel || 'دانلود مستقیم',
      hint: 'فایل APK',
      style: {
        backgroundImage: 'linear-gradient(180deg,#34d399 0%,#059669 55%,#047857 100%)',
        boxShadow: '0 16px 30px -14px rgb(5 150 105 / .6), inset 0 1px 0 rgb(255 255 255 / .4), inset 0 -2px 0 rgb(0 0 0 / .16)',
      },
      glyph: <DirectGlyph />,
    },
    {
      id: 'bazaar',
      href: links.bazaar,
      label: 'کافه‌بازار',
      hint: 'نصب از بازار',
      style: {
        backgroundImage: 'linear-gradient(180deg,#3ddc84 0%,#00b34a 58%,#008a39 100%)',
        boxShadow: '0 16px 30px -14px rgb(0 140 60 / .6), inset 0 1px 0 rgb(255 255 255 / .45), inset 0 -2px 0 rgb(0 0 0 / .18)',
      },
      glyph: <BazaarGlyph />,
    },
    {
      id: 'myket',
      href: links.myket,
      label: 'مایکت',
      hint: 'نصب از مایکت',
      style: {
        backgroundImage: 'linear-gradient(180deg,#4cc9ff 0%,#0091ea 58%,#0069b3 100%)',
        boxShadow: '0 16px 30px -14px rgb(0 120 200 / .6), inset 0 1px 0 rgb(255 255 255 / .5), inset 0 -2px 0 rgb(0 0 0 / .18)',
      },
      glyph: <MyketGlyph />,
    },
    {
      // iOS has no APK and no store listing for us: the app is the installable
      // web app on its own subdomain. The link goes straight to the install
      // page, which detects Safari and explains «Add to Home Screen».
      id: 'ios' as Destination['id'],
      href: links.ios || 'https://wpa.takpishkhan.com/install',
      label: 'نسخهٔ آیفون',
      hint: 'نصب روی صفحهٔ اصلی',
      style: {
        backgroundImage: 'linear-gradient(180deg,#b8c2d0 0%,#6b7787 55%,#3f4a58 100%)',
        boxShadow: '0 16px 30px -14px rgb(63 74 88 / .55), inset 0 1px 0 rgb(255 255 255 / .5), inset 0 -2px 0 rgb(0 0 0 / .18)',
      },
      glyph: <DirectGlyph />,
    },
  ];

  const visible = destinations.filter((item) => item.href || links.showComingSoon !== false);
  if (!visible.length) return null;

  return (
    <div className={clsx('flex flex-wrap', compact ? 'items-center gap-1.5' : 'items-stretch gap-2.5', className)}>
      {visible.map((item) => {
        const coming = !item.href;
        const accessibleLabel = `${item.label} — ${coming ? 'به‌زودی' : item.hint}`;
        const shortLabel = item.id === 'direct' ? 'APK' : item.id === 'bazaar' ? 'بازار' : 'مایکت';
        const base = clsx(
          'app-store-btn group relative flex overflow-hidden transition-all duration-200',
          compact
            ? 'app-store-btn--compact min-h-9 min-w-0 flex-none items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 text-[11px] leading-none text-shell-fg hover:border-white/20 hover:bg-white/10'
            : 'min-w-[9.5rem] flex-1 items-center gap-2.5 rounded-2xl px-4 text-white',
          !compact && (size === 'lg' ? 'py-3' : 'py-2.5'),
          coming && 'app-store-btn--soon cursor-default',
        );
        const compactStyle = compact ? { backgroundImage: 'none', boxShadow: 'none' } : undefined;

        const inner = (
          <>
            {!compact && <span aria-hidden="true" className="app-store-btn-gloss" />}
            <span
              className={clsx(
                'relative grid shrink-0 place-items-center',
                compact
                  ? 'size-6 rounded-full bg-white/10 ring-1 ring-white/10'
                  : 'size-9 rounded-xl bg-white/20 ring-1 ring-white/25',
                compact && (item.id === 'myket' ? 'text-sky-300' : 'text-emerald-300'),
                coming && 'opacity-60',
              )}
              style={{ fontSize: compact ? '0.75rem' : size === 'lg' ? '1rem' : '0.9rem' }}
            >
              {item.glyph}
            </span>
            <span className={clsx('relative min-w-0 text-right leading-tight', compact && 'font-bold')}>
              <span className={clsx('block truncate font-black', compact ? 'text-[11px]' : size === 'lg' ? 'text-[13.5px]' : 'text-[12.5px]')}>
                {compact ? shortLabel : item.label}
              </span>
              {compact ? (
                <span className="sr-only">{coming ? 'به‌زودی' : item.hint}</span>
              ) : (
                <span className="block truncate text-[10px] font-medium text-white/75">
                  {coming ? 'به‌زودی' : item.hint}
                </span>
              )}
            </span>
            {!compact && !coming && (
              <Download className="relative mr-auto size-4 shrink-0 text-white/70 transition group-hover:translate-y-0.5" />
            )}
          </>
        );

        if (coming) {
          return (
            <span key={item.id} className={base} style={compactStyle ?? { backgroundImage: 'linear-gradient(180deg,#64748b 0%,#475569 58%,#334155 100%)', boxShadow: 'inset 0 1px 0 rgb(255 255 255 / .18), inset 0 -2px 0 rgb(0 0 0 / .2)' }} aria-disabled="true" title={accessibleLabel}>
              {inner}
            </span>
          );
        }

        return (
          <a
            key={item.id}
            href={item.href}
            download={item.id === 'direct' ? '' : undefined}
            target={item.id === 'direct' ? undefined : '_blank'}
            rel={item.id === 'direct' ? undefined : 'noreferrer'}
            className={base}
            style={compactStyle ?? item.style}
            aria-label={accessibleLabel}
            title={accessibleLabel}
          >
            {inner}
          </a>
        );
      })}
    </div>
  );
}

/**
 * The one-line status under the buttons: tells the visitor what will happen
 * when a store button is not live yet, without pretending it is.
 */
export function AppInstallNote({ className }: { className?: string }) {
  return (
    <p className={clsx('mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-semibold text-white/85', className)}>
      <span className="flex items-center gap-1.5"><Check className="size-3.5 text-emerald-300" /> نصب رایگان</span>
      <span className="flex items-center gap-1.5"><Check className="size-3.5 text-emerald-300" /> بدون تبلیغات</span>
      <span className="flex items-center gap-1.5"><Store className="size-3.5 text-emerald-300" /> اندروید ۸ به بالا</span>
    </p>
  );
}
