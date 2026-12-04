import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useBrand } from '../../lib/brand';
import { useSite } from '../../lib/site';

/**
 * The curtain waits for the essentials only: site data, the hero artwork and
 * web fonts. Warming every below-the-fold image delayed the first useful paint
 * and still did not guarantee lazy <img> elements had decoded when fast-scrolling
 * visitors reached them. Below-the-fold artwork is allowed to load progressively.
 */

const MAX_WAIT_MS = 4000;

/** Fetch one rendered image (with its srcset, when present) into the cache. */
function warmImage(el: HTMLImageElement, seen: Set<string>): Promise<void> {
  const src = el.currentSrc || el.src;
  const key = src || el.srcset;
  if (!key || seen.has(key)) return Promise.resolve();
  seen.add(key);
  return new Promise<void>((resolve) => {
    const clone = new Image();
    clone.decoding = 'async';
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

/** Warm only the large hero image; below-the-fold cards load progressively. */
function warmHeroImage(): Promise<void> {
  const hero = document.querySelector('.hero-media-frame img');
  if (!(hero instanceof HTMLImageElement)) return Promise.resolve();
  return warmImage(hero, new Set());
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export function LandingPreloader() {
  const { loading, setting } = useSite();
  const brand = useBrand();
  const startedAtRef = useRef<number | null>(null);
  if (startedAtRef.current === null) startedAtRef.current = Date.now();

  const isTestEnv =
    import.meta.env.MODE === 'test' ||
    (typeof navigator !== 'undefined' && navigator.webdriver === true);

  const [ready, setReady] = useState(isTestEnv);
  const [hidden, setHidden] = useState(isTestEnv);

  const heroSrc = setting('landing.hero_image_url') || '/images/landing-hero-building-1024.webp';

  useEffect(() => {
    if (isTestEnv || ready) return;

    let cancelled = false;
    let finished = false;
    let doneTimer: number | undefined;
    const done = () => {
      if (!cancelled) setReady(true);
    };
    const finalize = () => {
      if (cancelled || finished) return;
      finished = true;
      window.clearTimeout(maxTimer);
      // Small frame cushion so the first content paint settles before lifting the curtain.
      doneTimer = window.setTimeout(done, 140);
    };

    // Start the fail-open deadline immediately, even if public bootstrap never
    // returns. API failure must not leave the landing hidden behind this curtain.
    const elapsed = Date.now() - (startedAtRef.current ?? Date.now());
    const maxTimer = window.setTimeout(finalize, Math.max(0, MAX_WAIT_MS - elapsed));

    // When bootstrap is still in flight, keep the deadline but wait for either
    // its result or the timeout before warming the configured hero artwork.
    if (loading) {
      return () => {
        cancelled = true;
        window.clearTimeout(maxTimer);
        if (doneTimer) window.clearTimeout(doneTimer);
      };
    }

    const fontsPromise =
      typeof document !== 'undefined' && document.fonts?.ready
        ? document.fonts.ready.catch(() => undefined)
        : Promise.resolve();

    void (async () => {
      await fontsPromise;
      await nextFrame();
      await nextFrame();
      if (cancelled) return;
      await warmHeroImage();
      finalize();
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(maxTimer);
      if (doneTimer) window.clearTimeout(doneTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, heroSrc, isTestEnv, ready]);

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
        <p className="mt-1 text-xs font-semibold text-muted">در حال آماده‌سازی صفحه…</p>

        <div className="mt-5 h-1.5 w-44 overflow-hidden rounded-full bg-surface-3">
          <div className="h-full w-2/3 animate-[lpLoadSlide_1.1s_ease-in-out_infinite] rounded-full bg-gradient-to-l from-cyan-400 via-sky-400 to-emerald-400" />
        </div>
      </div>
    </div>
  );
}
