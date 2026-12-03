import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useBrand } from '../../lib/brand';
import { useSite } from '../../lib/site';

/**
 * The curtain lifts only when the landing is genuinely ready — every image
 * the visitor is about to see, the hero, and the web fonts. Anything less
 * used to reveal a page painted half-finished: cards whose artwork popped in
 * late, journey steps whose layers drew in after the click-through, fonts
 * swapping mid-read. All of that is downloaded *before* the curtain lifts;
 * the cap below is a fail-open for pathological networks, not a budget.
 */

const MAX_WAIT_MS = 8000;

/** Fetch one rendered image (with its srcset, when present) into the cache. */
function warmImage(el: HTMLImageElement, seen: Set<string>): Promise<void> {
  const src = el.currentSrc || el.src;
  const key = src || el.srcset;
  if (!key || seen.has(key)) return Promise.resolve();
  seen.add(key);
  return new Promise<void>((resolve) => {
    const clone = new Image();
    const fin = () => resolve();
    clone.onload = fin;
    clone.onerror = fin;
    if (el.srcset) {
      // Let the browser pick exactly the candidate the in-page <img> picks;
      // the fetch populates the same cache entry, so first paint is cache-hot.
      clone.sizes = el.sizes;
      clone.srcset = el.srcset;
    } else {
      clone.src = src;
    }
  });
}

/** Every <img> currently in the document, warmed in parallel. */
function warmDocumentImages(): Promise<PromiseSettledResult<void>[]> {
  const seen = new Set<string>();
  const jobs: Promise<void>[] = [];
  document.querySelectorAll('img').forEach((node) => {
    if (node instanceof HTMLImageElement) jobs.push(warmImage(node, seen));
  });
  return Promise.allSettled(jobs);
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export function LandingPreloader() {
  const { site, setting } = useSite();
  const brand = useBrand();

  const isTestEnv =
    import.meta.env.MODE === 'test' ||
    (typeof navigator !== 'undefined' && navigator.webdriver === true);

  const [ready, setReady] = useState(isTestEnv);
  const [hidden, setHidden] = useState(isTestEnv);

  const heroSrc = setting('landing.hero_image_url') || '/images/landing-hero-building-1024.webp';

  useEffect(() => {
    if (isTestEnv || ready) return;
    if (!site) return;

    let cancelled = false;
    let finished = false;
    const done = () => {
      if (!cancelled) setReady(true);
    };
    const finalize = () => {
      if (cancelled || finished) return;
      finished = true;
      window.clearTimeout(maxTimer);
      // Small frame cushion so hydrated cards & counters settle before curtain lifts.
      window.setTimeout(done, 140);
    };

    // Fail-open: however degraded the network gets, the curtain never holds
    // longer than this. In the normal case readiness (below) wins by far.
    const maxTimer = window.setTimeout(finalize, MAX_WAIT_MS);

    const fontsPromise =
      typeof document !== 'undefined' && document.fonts?.ready
        ? document.fonts.ready.catch(() => undefined)
        : Promise.resolve();

    // Two frames: the first paints the React tree from `site`, the second
    // guarantees every <img> (hero, ticker, rail, service cards, journey, …) is
    // in the DOM so we can warm the exact set the visitor will scroll through.
    void (async () => {
      await fontsPromise;
      await nextFrame();
      await nextFrame();
      if (cancelled) return;
      await warmDocumentImages();
      finalize();
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(maxTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site, heroSrc, isTestEnv, ready]);

  useEffect(() => {
    if (!ready || hidden) return;
    const t = window.setTimeout(() => setHidden(true), 450);
    return () => window.clearTimeout(t);
  }, [ready, hidden]);

  if (hidden) return null;

  return (
    <div
      aria-hidden={ready}
      aria-label="در حال بارگذاری صفحه اصلی"
      className={`fixed inset-0 z-[120] flex flex-col items-center justify-center bg-canvas/82 px-6 backdrop-blur-2xl transition-opacity duration-500 ${
        ready ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
    >
      <div className="relative flex flex-col items-center text-center">
        <div className="relative grid size-20 place-items-center rounded-[1.75rem] bg-gradient-to-br from-cyan-400 via-sky-500 to-brand-700 text-white shadow-2xl shadow-cyan-500/35">
          {brand.logoUrl ? (
            <img src={brand.logoUrl} alt="" className="size-12 rounded-xl object-contain" />
          ) : (
            <ShieldCheck className="size-10" strokeWidth={2.2} />
          )}
          <span
            aria-hidden="true"
            className="absolute -inset-2 animate-ping rounded-[2rem] border border-cyan-400/35 opacity-40"
          />
        </div>

        <p className="mt-5 text-lg font-black text-text">{brand.name}</p>
        <p className="mt-1 text-xs font-semibold text-muted">در حال آماده‌سازی کامل صفحه و خدمات…</p>

        <div className="mt-5 h-1.5 w-44 overflow-hidden rounded-full bg-surface-3">
          <div className="h-full w-2/3 animate-[lpLoadSlide_1.1s_ease-in-out_infinite] rounded-full bg-gradient-to-l from-cyan-400 via-sky-400 to-emerald-400" />
        </div>
      </div>
    </div>
  );
}
