import clsx from 'clsx';
import { useSite } from './site';

/**
 * Single source of truth for the brand surface. Every header, sidebar,
 * footer, login screen and phone mockup reads the name / Latin name /
 * tagline / logo from here, so editing them once in «تنظیمات سامانه ←
 * صفحهٔ فرود و هویت بصری» rebrands the whole product at once.
 */
export function useBrand() {
  const { setting } = useSite();
  const logoFileId = setting('site.logo_file_id');
  return {
    name: setting('site.name') || 'تک پیشخوان',
    shortName: setting('site.short_name') || 'تک پیشخوان',
    nameEn: setting('site.name_en'),
    tagline: setting('site.tagline'),
    /**
     * The logo, in one place.
     *
     * An uploaded logo wins, then a configured URL, then the mark the site
     * ships (`/images/logo.png`) — never an inline approximation of it. Every
     * surface draws this value, which is the only way the tab icon, the header,
     * the footer, the preloader and the boot splash can agree with each other.
     */
    logoUrl: setting('site.logo_url') || (logoFileId ? '/api/public/brand-asset/logo' : '/images/logo.png'),
    heroImage: setting('landing.hero_image_url') || '/images/hero-building.webp',
    panelHero: setting('landing.panel_hero_url') || setting('landing.hero_image_url') || '/images/panel-hero.jpg',
    mascot: setting('landing.mascot_url') || '/images/mascot-robot.jpg',
  };
}

/**
 * The brand glyph.
 *
 * This used to fall back to an inline SVG «P» — a drawn look-alike of the mark,
 * which is why the logo in the tab, in the header and in the preloader were
 * three different shapes. The shipped mark is a real file now, and the inline
 * drawing is gone: a logo that exists twice is a logo that is wrong once.
 */
export function BrandMark({ className, imgClassName }: { className?: string; imgClassName?: string }) {
  const { logoUrl, name } = useBrand();
  return (
    <span className={clsx('grid shrink-0 place-items-center overflow-hidden rounded-2xl bg-white/95 shadow-lg shadow-primary/25 ring-1 ring-white/40', className ?? 'size-11')}>
      <img src={logoUrl} alt={name} className={clsx('size-full object-contain p-1', imgClassName)} />
    </span>
  );
}

/** Logo + wordmark lockup used in the public header, sidebars and footer. */
export function BrandLockup({
  tone = 'dark',
  compact = false,
  subtitle,
}: {
  /** dark = text for light surfaces · light = text for navy surfaces */
  tone?: 'dark' | 'light';
  compact?: boolean;
  /** overrides the second line (defaults to the Latin name, else tagline) */
  subtitle?: string;
}) {
  const brand = useBrand();
  const sub = subtitle ?? (brand.nameEn || brand.tagline);
  return (
    <span className="flex min-w-0 items-center gap-3">
      <BrandMark className={compact ? 'size-10' : 'size-12'} />
      <span className="min-w-0 leading-tight">
        <span className={clsx('block truncate font-black tracking-tight', compact ? 'text-base' : 'text-lg', tone === 'light' ? 'text-white' : 'text-navy-900')}>
          {brand.name}
        </span>
        {sub && (
          <span className={clsx('mt-0.5 block truncate text-[11px] font-medium', tone === 'light' ? 'text-white/65' : 'text-navy-500')} dir={brand.nameEn && !subtitle ? 'ltr' : undefined}>
            {sub}
          </span>
        )}
      </span>
    </span>
  );
}
