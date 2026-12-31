import { useEffect, useRef, useState } from 'react';
import { useSite } from '../../lib/site';
import { holdBootSplash } from '../../lib/boot-splash';

/**
 * The landing's share of the loading screen.
 *
 * This component used to paint its own full-screen curtain, and the site also
 * ships a pre-hydration splash in index.html — so a visitor watched two
 * different loading screens in a row for the same wait. It paints nothing now:
 * it *holds* the boot splash open instead, warms what the landing needs (site
 * data, the hero artwork, web fonts), and releases it. The New Year splash is
 * therefore the only loading screen, and the landing appears complete.
 *
 * It still waits for the essentials only. Warming every below-the-fold image
 * delayed the first useful paint and still did not guarantee lazy <img> elements
 * had decoded when fast-scrolling visitors reached them; below-the-fold artwork
 * loads progressively.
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
  const startedAtRef = useRef<number | null>(null);
  if (startedAtRef.current === null) startedAtRef.current = Date.now();

  const isTestEnv =
    import.meta.env.MODE === 'test' ||
    (typeof navigator !== 'undefined' && navigator.webdriver === true);

  const [ready, setReady] = useState(isTestEnv);

  const heroSrc = `${setting('landing.hero_image_url')}|${setting('landing.hero_slides')}`;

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

  /**
   * Hold the boot splash for as long as the landing is not ready. The cleanup
   * runs on `ready` and on unmount, so a visitor who navigates away mid-load
   * cannot leave the splash pinned open.
   */
  useEffect(() => {
    if (ready || isTestEnv) return undefined;
    return holdBootSplash('landing-preloader');
  }, [ready, isTestEnv]);

  // No curtain of its own: the boot splash is the loading screen (see above).
  return null;
}
