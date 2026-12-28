import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Apple, ArrowDownToLine, ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Pause, Play, ShieldCheck, Store } from 'lucide-react';
import { faNum } from '../../lib/format';
import { FALLBACK_HERO_SLIDE, parseHeroSlides, safeHeroUrl, type HeroButton } from '../../lib/hero-slider';
import { useSite } from '../../lib/site';
import { ANDROID_APK_PATH } from '../../lib/android-app';

const HERO_SRCSET = '/images/landing-hero-building-640.webp 640w, /images/landing-hero-building-1024.webp 1024w, /images/landing-hero-building.webp 1536w';
const BUILDING = '/images/landing-hero-building-1024.webp';

export function HeroSlider({ brandName }: { brandName: string }) {
  const { site, setting } = useSite();
  const slides = useMemo(() => {
    const active = parseHeroSlides(setting('landing.hero_slides')).filter((s) => s.enabled);
    return active.length ? active : [FALLBACK_HERO_SLIDE];
  }, [site, setting]);
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [manualUntil, setManualUntil] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [userPaused, setUserPaused] = useState(false);
  const [explicitPlay, setExplicitPlay] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const downloadRef = useRef<HTMLButtonElement>(null);
  const dotsRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const safeIndex = Math.min(index, slides.length - 1);
  const menuOpen = menuFor === slides[safeIndex]?.id;
  const rotationStopped = userPaused || (reducedMotion && !explicitPlay);
  const interval = Math.min(30, Math.max(4, Number(setting('landing.hero_slide_interval')) || 7)) * 1000;

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReducedMotion(media.matches);
    change(); media.addEventListener?.('change', change);
    return () => media.removeEventListener?.('change', change);
  }, []);
  useEffect(() => {
    const change = () => setPageVisible(!document.hidden);
    change(); document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);
  useEffect(() => {
    if (rotationStopped || menuOpen || !pageVisible || slides.length < 2 || (!explicitPlay && (hovered || focused))) return;
    const wait = Math.max(interval, manualUntil - Date.now());
    const timer = window.setTimeout(() => setIndex((current) => (Math.min(current, slides.length - 1) + 1) % slides.length), wait);
    return () => window.clearTimeout(timer);
  }, [safeIndex, hovered, focused, menuOpen, rotationStopped, explicitPlay, pageVisible, slides.length, interval, manualUntil]);
  // Keep the current dot reachable even when the manager adds many slides;
  // scroll only the dots, never the page itself.
  useEffect(() => {
    const container = dotsRef.current;
    const active = container?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!container || !active) return;
    const bounds = container.getBoundingClientRect();
    const dot = active.getBoundingClientRect();
    if (dot.left < bounds.left) container.scrollLeft += dot.left - bounds.left;
    else if (dot.right > bounds.right) container.scrollLeft += dot.right - bounds.right;
  }, [safeIndex, slides.length]);
  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: PointerEvent) => { if (!regionRef.current?.contains(event.target as Node)) setMenuFor(null); };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [menuOpen]);
  const choose = (next: number) => { setMenuFor(null); setIndex((next + slides.length) % slides.length); setManualUntil(Date.now() + interval); };
  const resolveButton = (button: HeroButton) => safeHeroUrl(button.kind === 'direct' ? ANDROID_APK_PATH : button.kind === 'bazaar' ? setting('landing.app_bazaar_url') : button.kind === 'myket' ? setting('landing.app_myket_url') : button.url);
  const slide = slides[safeIndex]!;
  const legacyImage = safeHeroUrl(setting('landing.hero_image_url'));
  const customImage = safeHeroUrl(slide.imageUrl);
  const useDefaultCutout = slide.imageMode === 'cutout' && !customImage && !legacyImage;
  const source = customImage || legacyImage || (useDefaultCutout ? '/images/hero-building-cutout.webp' : BUILDING);
  const cutout = slide.imageMode === 'cutout' && (Boolean(customImage) || useDefaultCutout);
  const defaultBuilding = source === BUILDING;
  const layersOnly = slide.imageMode === 'layers' && (slide.layers ?? []).some((layer) => Boolean(safeHeroUrl(layer.imageUrl)));
  const buttons = (slide.buttons ?? []).filter((button) => button.enabled && button.label);
  const actions = buttons.filter((button) => button.kind === 'url' && resolveButton(button));
  const downloads = buttons.filter((button) => button.kind !== 'url');
  const hasCaption = slide.title || slide.description || actions.length > 0 || downloads.length > 0;
  const stats = site?.stats;

  return (
    <div ref={regionRef} className={`hero-media hero-slider${layersOnly ? ' hero-slider--layers' : ''}`} onKeyDown={(event) => { if (event.key === 'Escape' && menuOpen) { event.stopPropagation(); setMenuFor(null); downloadRef.current?.focus(); } }} role="region" aria-roledescription="اسلایدر" aria-label="تصاویر معرفی" onPointerDownCapture={() => setManualUntil(Date.now() + interval)} onFocusCapture={() => setFocused(true)} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) { setFocused(false); setMenuFor(null); } }}>
      <div className="hero-slider-glow" aria-hidden="true" />
      {!layersOnly && <div className={`hero-media-frame hero-slider-frame${cutout ? ' hero-slider-frame--cutout' : ''}`}>
        <img key={source} src={source} srcSet={defaultBuilding ? HERO_SRCSET : undefined} sizes="(min-width: 1024px) 46rem, 100vw" alt={slide.title || brandName} width={1536} height={1024} fetchPriority={safeIndex === 0 ? 'high' : 'auto'} decoding="async" onError={(event) => { if (!event.currentTarget.src.endsWith(BUILDING)) { event.currentTarget.srcset = ''; event.currentTarget.src = BUILDING; } }} />
      </div>}
      <div key={slide.id} className="hero-art-layers" aria-hidden="true">{(slide.layers ?? []).map((layer) => {
        const url = safeHeroUrl(layer.imageUrl);
        if (!url) return null;
        return <div key={layer.id} className="hero-art-layer" aria-hidden="true" style={{ left: `${layer.x}%`, top: `${layer.y}%`, width: `${layer.size}%`, '--hero-layer-y': `${layer.y}%`, '--hero-layer-size': `${layer.size}%` } as CSSProperties}>
          <div className={`hero-layer-surface hero-layer-style-${layer.style ?? 'original'}`} style={{ transform: `rotate(${layer.rotation}deg)` }}><img className={`hero-art-layer-image hero-effect-${layer.effect}`} src={url} alt="" decoding="async" /></div>
        </div>;
      })}</div>
      {hasCaption ? (
        <div className={`hero-slide-caption${menuOpen ? ' is-menu-open' : ''}`} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
          <div className="hero-slide-copy" aria-live={manualUntil > Date.now() ? 'polite' : 'off'}>
            {slide.title && <p className="hero-slide-title">{slide.title}</p>}
            {slide.description && <p className="hero-slide-description">{slide.description}</p>}
          </div>
          {(actions.length > 0 || downloads.length > 0) && <div className="hero-slide-actions">
            {actions.map((button, i) => <a key={`${button.kind}-${i}`} href={resolveButton(button)} className="hero-slide-action">{button.label}<ArrowLeft size={14} aria-hidden="true" /></a>)}
            {downloads.length > 0 && <button ref={downloadRef} type="button" className="hero-download-trigger" aria-expanded={menuOpen} aria-controls={menuId} onClick={() => setMenuFor(menuOpen ? null : slide.id)}><ArrowDownToLine size={16} aria-hidden="true" /><span>{slide.downloadLabel?.trim() || 'دانلود اپلیکیشن'}</span><ChevronDown size={15} className="hero-download-chevron" aria-hidden="true" /></button>}
          </div>}
          {downloads.length > 0 && <div id={menuId} className="hero-download-menu" hidden={!menuOpen} aria-label="راه‌های نصب اپلیکیشن برای اندروید و آیفون">
            {downloads.map((button, i) => {
              const url = resolveButton(button);
              const icon = button.kind === 'direct' ? <ArrowDownToLine size={17} /> : <Store size={17} />;
              const content = <><span className={`hero-download-icon hero-download-icon--${button.kind}`} aria-hidden="true">{icon}</span><span className="hero-download-label">{button.label}</span>{url ? <ArrowLeft size={15} aria-hidden="true" /> : <span className="hero-download-soon">به‌زودی</span>}</>;
              return url ? <a className="hero-download-option" href={url} download={button.kind === 'direct' ? '' : undefined} key={`${button.kind}-${i}`}>{content}</a> : <div className="hero-download-option is-unavailable" aria-disabled="true" key={`${button.kind}-${i}`}>{content}</div>;
            })}
            {/* iOS is installed from Safari, not from a store, so this entry hands
                the customer to the download page's iOS card instead of pretending
                there is a listing to open. */}
            <a className="hero-download-option" href="/download#platforms" key="ios-install">
              <span className="hero-download-icon hero-download-icon--ios" aria-hidden="true"><Apple size={17} /></span>
              <span className="hero-download-label">آیفون (افزودن به صفحهٔ اصلی)</span>
              <ArrowLeft size={15} aria-hidden="true" />
            </a>
          </div>}
        </div>
      ) : (
        <div className="hero-media-tag">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-700 to-brand-600 text-white shadow-lg shadow-cyan-500/30"><ShieldCheck className="size-5" /></span>
              <div className="min-w-0"><p className="text-xs font-black text-text">دفتر رسمی با پیگیری دیجیتال</p><p className="text-[11px] text-muted">{stats ? `${faNum(stats.services)}+ خدمت فعال · ${faNum(stats.completedRequests)}+ پرونده تکمیل‌شده` : 'ثبت آنی · ارجاع خودکار به کارشناس'}</p></div>
            </div>
            <span className="hidden rounded-full bg-emerald-500/15 px-2.5 py-1 text-[10px] font-extrabold text-[#047857] ring-1 ring-emerald-500/35 dark:bg-emerald-400/20 dark:text-[#6ee7b7] sm:inline-flex">آنلاین ۲۴/۷</span>
          </div>
        </div>
      )}
      {slides.length > 1 && <div className="hero-slider-controls" aria-label="کنترل اسلایدها" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <button type="button" className="hero-slider-arrow hero-slider-play" aria-label={rotationStopped ? 'شروع پخش خودکار اسلایدها' : 'توقف پخش خودکار اسلایدها'} title={rotationStopped ? 'شروع پخش خودکار' : 'توقف پخش خودکار'} onClick={() => { if (rotationStopped) { setUserPaused(false); setExplicitPlay(true); setManualUntil(0); } else { setUserPaused(true); setExplicitPlay(false); } }}>{rotationStopped ? <Play size={16} /> : <Pause size={16} />}</button>
        <button type="button" className="hero-slider-arrow" aria-label="اسلاید قبلی" onClick={(event) => { choose(safeIndex - 1); if (event.detail) event.currentTarget.blur(); }}><ChevronRight size={17} /></button>
        <div ref={dotsRef} className="hero-slider-dots">{slides.map((item, i) => <button type="button" key={item.id} onClick={(event) => { choose(i); if (event.detail) event.currentTarget.blur(); }} aria-label={`نمایش اسلاید ${faNum(i + 1)}${item.title ? `: ${item.title}` : ''}`} aria-current={i === safeIndex ? 'true' : undefined} className={i === safeIndex ? 'is-active' : ''} />)}</div>
        <button type="button" className="hero-slider-arrow" aria-label="اسلاید بعدی" onClick={(event) => { choose(safeIndex + 1); if (event.detail) event.currentTarget.blur(); }}><ChevronLeft size={17} /></button>
      </div>}
    </div>
  );
}
