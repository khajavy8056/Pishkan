/**
 * Hero media slider — replaces the single fixed photograph in the public hero.
 *
 * ## Why it is built this way
 *
 * The brief asks for images that look *floating*, not framed: no rectangle, no
 * card, soft glass fade into the page. That single constraint rules out most of
 * the obvious carousel implementations, so the decisions below are deliberate:
 *
 *  - **No border, no box-shadow frame.** `box-shadow` paints around a still
 *    solid rectangle, so any shadow strong enough to "float" the image also
 *    draws the rectangle. Instead the pixels themselves are dissolved with
 *    `mask-image` (CSS: `.hero-media-mask`), using a radial ellipse for the
 *    corners *plus* one linear gradient per axis for the straight edges. The
 *    photo then ends in light, not in a line.
 *  - **The bloom lives outside the mask.** The soft coloured glow is a sibling
 *    layer behind the masked stage — if it were a `::before` of the masked
 *    element it would be clipped away by the very mask that makes the fade
 *    work.
 *  - **Only `opacity` + `transform` animate.** Cross-fade with a 1.04 → 1 scale
 *    settle. Animating `filter`, `blur` or background position on a full-width
 *    bitmap is the fastest way to lose frames on a mid-range Android, and the
 *    hero is the first thing painted.
 *
 * ## Behaviour
 *
 * Autoplay stops on hover, on focus, in a background tab, when the hero is
 * scrolled out of view, and permanently once the visitor drives it themselves.
 * A hero that keeps moving under someone's cursor is worse than a still image.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Sparkles } from 'lucide-react';
import clsx from 'clsx';
import { isInternalLink } from '../lib/site';
import { useAuth, homeFor } from '../lib/auth';
import { BrandMark, useBrand } from '../lib/brand';
import { faNum } from '../lib/format';

export interface HeroSlideButton {
  label: string;
  link: string;
  style?: 'primary' | 'ghost' | 'soft';
  /** Take the link from this site setting instead of the literal `link`. */
  source?: 'app_android_url' | 'app_bazaar_url' | 'app_myket_url' | 'panel_hero_url' | '';
}

export interface HeroSlide {
  id?: string;
  /** Admin panel switch; the hero only receives visible slides. */
  enabled?: boolean;
  title?: string;
  text?: string;
  image?: string;
  imageAlt?: string;
  /** Show a phone mockup instead of a photograph. */
  phone?: boolean;
  buttons?: HeroSlideButton[];
}

interface Props {
  slides: HeroSlide[];
  /** Used when a slide has no image of its own. */
  fallbackImage: string;
  fallbackAlt: string;
  /** Seconds between automatic advances. */
  intervalSeconds: number;
  /** True when the visitor prefers reduced motion — autoplay stays off. */
  reducedMotion: boolean;
  /** Small glass chip in the corner, matching the still hero it replaces. */
  tagline?: string;
}

/* -------------------------------------------------------------------------- */
/*                                  buttons                                   */
/* -------------------------------------------------------------------------- */

/**
 * A hero button that behaves like the rest of the site.
 *
 * Panel links send guests through the login door first and remember where they
 * were going, exactly like `CtaLink` in the copy column, so a "ثبت درخواست"
 * button never dead-ends on a 401. When a link is missing the button renders as
 * a disabled pill rather than a dead anchor: the requirement was that buttons
 * are either real or visibly unavailable, never decorative.
 */
function SlideButton({ button }: { button: HeroSlideButton }) {
  const { user } = useAuth();
  const label = button.label?.trim() || 'مشاهده';
  const link = (button.link ?? '').trim();
  const classes = clsx(
    'btn-lg inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-full',
    button.style === 'soft' && 'btn-soft',
    button.style === 'ghost' && 'border border-white/35 bg-white/12 font-bold text-white backdrop-blur-md hover:bg-white/20',
    (!button.style || button.style === 'primary') && 'btn-primary',
  );

  if (!link) {
    return (
      <span className={clsx(classes, 'cursor-not-allowed opacity-60')} aria-disabled="true">
        {label}
      </span>
    );
  }

  let href = link;
  if (isInternalLink(href) && href.startsWith('/app')) {
    if (!user) href = `/login?next=${encodeURIComponent(href)}`;
    else if (user.kind !== 'customer') href = homeFor(user);
  }
  if (isInternalLink(href)) return <Link to={href} className={classes}>{label}</Link>;
  return <a href={href} target="_blank" rel="noreferrer" className={classes}>{label}</a>;
}

/* -------------------------------------------------------------------------- */
/*                                 the slider                                 */
/* -------------------------------------------------------------------------- */

export function HeroSlider({ slides, fallbackImage, fallbackAlt, intervalSeconds, reducedMotion, tagline }: Props) {
  // A slide survives the filter if it has *something* to show. Text-only slides
  // are legitimate announcements, so the test is "has content", not "has image".
  const items = useMemo(
    () => slides.filter((slide) => slide && (slide.image || slide.phone || slide.title || slide.text)),
    [slides],
  );
  const count = items.length;

  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  /** Set on the first manual interaction; autoplay never resumes afterwards. */
  const [engaged, setEngaged] = useState(false);
  const [onScreen, setOnScreen] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  const regionRef = useRef<HTMLDivElement>(null);

  // Clamp when the list shrinks (an admin disables a slide while someone is
  // on the page) instead of rendering a blank frame.
  const safeIndex = count > 0 ? Math.min(index, count - 1) : 0;
  const go = useCallback(
    (next: number) => {
      if (count === 0) return;
      setIndex(((next % count) + count) % count);
      setEngaged(true);
    },
    [count],
  );

  // Pause when the hero is out of view so a hidden slider is not repainting.
  useEffect(() => {
    const node = regionRef.current;
    if (!node || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(
      (entries) => setOnScreen(entries[0]?.isIntersecting ?? true),
      { threshold: 0.25 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Pause in a background tab. Timers are throttled there anyway, but this also
  // stops the position drifting forward while nobody is watching.
  useEffect(() => {
    const onVisibility = () => setTabVisible(document.visibilityState !== 'hidden');
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const autoplay = count > 1 && !reducedMotion && !hovered && !focused && !engaged && onScreen && tabVisible;
  const intervalMs = Math.max(3000, Math.min(30000, (Number(intervalSeconds) || 6) * 1000));

  useEffect(() => {
    if (!autoplay) return;
    const timer = window.setInterval(() => setIndex((current) => (current + 1) % count), intervalMs);
    return () => window.clearInterval(timer);
  }, [autoplay, intervalMs, count]);

  // Keyboard control on the region so the slider is usable without a mouse.
  // In RTL the "next" arrow sits on the left, so ArrowLeft advances.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      go(safeIndex + 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      go(safeIndex - 1);
    }
  };

  // Nothing configured: hand back the site's original hero photograph, exactly
  // as it looked before the slider existed.
  if (count === 0) {
    return (
      <div className="hero-media relative animate-shine overflow-hidden rounded-[2rem] shadow-2xl shadow-brand-900/25 ring-1 ring-white/50">
        <img
          src={fallbackImage}
          alt={fallbackAlt}
          className="aspect-[16/10.5] w-full object-cover sm:aspect-[16/9.5]"
          fetchPriority="high"
        />
      </div>
    );
  }

  return (
    <div
      ref={regionRef}
      className="hero-media-shell relative"
      role="region"
      aria-roledescription="carousel"
      aria-label="معرفی سامانه"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        // Keep "focused" true while focus moves between the slider's own
        // buttons; only release when it leaves the region entirely.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={onKeyDown}
      tabIndex={0}
    >
      {/* Bloom behind the image: the "glass" light with no edge to trace. */}
      <div aria-hidden="true" className="hero-media-bloom" />

      {/* Masked stage. Fixed aspect ratio, identical to the photo it replaces,
          so swapping the slider in cannot shift the copy column or change the
          page's vertical rhythm. */}
      <div className="hero-media-mask relative aspect-[16/10.5] w-full sm:aspect-[16/9.5]">
        {items.map((slide, slideIndex) => {
          const active = slideIndex === safeIndex;
          return (
            <div
              key={slide.id || slideIndex}
              className={clsx(
                'hero-media-slide absolute inset-0 transition-[opacity,transform] duration-700 ease-out motion-reduce:transition-none',
                active ? 'z-10 opacity-100' : 'pointer-events-none z-0 opacity-0',
              )}
              // A small scale settle on entry: enough to read as motion, far
              // below the threshold where it looks like an effect.
              style={{ transform: active ? 'scale(1)' : 'scale(1.04)' }}
              aria-hidden={!active}
              role="group"
              aria-roledescription="slide"
              aria-label={`اسلاید ${faNum(slideIndex + 1)} از ${faNum(count)}`}
            >
              {slide.phone ? (
                <HeroPhone slide={slide} />
              ) : (
                <img
                  src={slide.image || fallbackImage}
                  alt={slide.imageAlt || fallbackAlt}
                  className="size-full object-cover"
                  // Only the first slide is above the fold; the rest are lazy
                  // so a five-slide hero does not compete with the LCP image.
                  loading={slideIndex === 0 ? 'eager' : 'lazy'}
                  {...(slideIndex === 0 ? { fetchPriority: 'high' as const } : {})}
                  draggable={false}
                />
              )}

              {!(slide.title || slide.text || (slide.buttons?.length ?? 0) > 0) && tagline && (
                <div className="hero-tagline">
                  <Sparkles className="size-4 text-amber-300" aria-hidden="true" />
                  {tagline}
                </div>
              )}
              {(slide.title || slide.text || (slide.buttons?.length ?? 0) > 0) && (
                <div className="hero-media-caption">
                  {tagline && (
                    <p className="hero-media-tagline">
                      <Sparkles className="size-3.5 text-amber-300" aria-hidden="true" />
                      {tagline}
                    </p>
                  )}
                  {slide.title && <p className="hero-media-title">{slide.title}</p>}
                  {slide.text && <p className="hero-media-text">{slide.text}</p>}
                  {(slide.buttons?.length ?? 0) > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {slide.buttons!.map((button, buttonIndex) => (
                        <SlideButton key={`${button.label}-${buttonIndex}`} button={button} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {count > 1 && (
        <>
          {/* Controls sit outside the mask so it does not clip them. */}
          <button type="button" onClick={() => go(safeIndex - 1)} aria-label="اسلاید قبلی" className="hero-nav absolute top-1/2 right-1 z-20 -translate-y-1/2 sm:-right-2">
            <ChevronRight className="size-5" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => go(safeIndex + 1)} aria-label="اسلاید بعدی" className="hero-nav absolute top-1/2 left-1 z-20 -translate-y-1/2 sm:-left-2">
            <ChevronLeft className="size-5" aria-hidden="true" />
          </button>

          <div className="relative z-20 mt-3 flex items-center justify-center gap-1" role="group" aria-label="انتخاب اسلاید">
            {items.map((slide, dotIndex) => (
              <button
                key={slide.id || dotIndex}
                type="button"
                onClick={() => go(dotIndex)}
                aria-label={`رفتن به اسلاید ${faNum(dotIndex + 1)}`}
                aria-current={dotIndex === safeIndex ? 'true' : undefined}
                className="hero-dot"
                data-active={dotIndex === safeIndex}
              >
                <span aria-hidden="true" />
              </button>
            ))}
          </div>
          {/* Announce changes without stealing focus. */}
          <p className="sr-only" aria-live="polite" aria-atomic="true">
            اسلاید {faNum(safeIndex + 1)} از {faNum(count)}
          </p>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                              the app slide                                 */
/* -------------------------------------------------------------------------- */

/**
 * The app slide's visual: a phone held at a slight angle, floating on a brand
 * wash. Kept as CSS rather than a bitmap so it stays crisp, themes itself, and
 * adds nothing to the critical path. If the admin uploads a screenshot for the
 * slide, it fills the screen instead — otherwise the mockup fakes a plausible
 * app screen using the configured brand.
 */
function HeroPhone({ slide }: { slide: HeroSlide }) {
  const brand = useBrand();
  return (
    <div className="hero-phone-wrap">
      <div className="hero-phone">
        <div className="hero-phone-screen">
          {slide.image ? (
            <img src={slide.image} alt={slide.imageAlt ?? ''} className="size-full object-cover" loading="lazy" />
          ) : (
            <div className="flex size-full flex-col items-center justify-center gap-2 px-3 text-center">
              <BrandMark className="size-11" />
              <span className="text-xs font-black text-white">{brand.name}</span>
              <span className="text-[9px] leading-4 text-white/70">
                پرونده، اعلان و کیف پول
                <br />
                روی گوشی شما
              </span>
              <span className="mt-1 rounded-full bg-white/15 px-2 py-0.5 text-[8px] font-bold text-white/85 ring-1 ring-white/20">
                نسخهٔ اندروید
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* Re-exported so the settings centre can import the shape from one place. */
export type { Props as HeroSliderProps };
