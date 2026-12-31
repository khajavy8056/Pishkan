/*
 * Leaving the boot splash.
 *
 * The splash lives in index.html, outside #root, so it survives React's first
 * paint (createRoot wipes #root). It is removed here, once the app actually has
 * something to show — not when the bundle merely started executing. Three things
 * would otherwise go wrong:
 *
 *  - Leaving immediately: the splash vanishes in the same tick the router
 *    mounts its Suspense fallback, and the visitor sees the bare spinner
 *    instead of a finished screen.
 *  - Leaving on a fixed timer: a slow connection loses the splash mid-load and
 *    the crawler snapshot (`seoShell`) flashes underneath it.
 *  - Two loading screens: the landing page has its own curtain (`LandingPreloader`)
 *    that waits for site data, fonts and the hero artwork. Lifting the splash as
 *    soon as settings arrive made the visitor watch that curtain straight after
 *    this one — the same screen twice, in two different designs.
 *
 * So the caller says "the app is ready" and this module owns the timing, and a
 * screen that still has work to do can *hold* the splash open until it is done
 * (`holdBootSplash`). The landing preloader uses that: it holds, warms the hero,
 * releases, and never paints a curtain of its own. One page load, one loading
 * screen.
 *
 * `dismissBootSplash` remains the forced path (the watchdog and the backstop
 * timer use it), so a holder that never releases cannot trap the visitor.
 */

/** Minimum time the splash stays up, measured from navigation start. */
const MIN_VISIBLE_MS = 900;
/** Must match the opacity transition in public/boot-splash.css. */
const FADE_MS = 400;

let leaving = false;
let ready = false;
const holds = new Set<string>();

function leave(): void {
  if (leaving) return;
  const el = document.getElementById('boot-splash');
  if (!el) {
    leaving = true;
    return;
  }
  leaving = true;
  // performance.now() is milliseconds since navigation start, so this floor
  // covers the whole page load, not just the life of the bundle.
  const wait = Math.max(0, MIN_VISIBLE_MS - performance.now());
  window.setTimeout(() => {
    el.classList.add('is-leaving');
    window.setTimeout(() => el.remove(), FADE_MS);
  }, wait);
}

/** The app has something to show. Leaves as soon as no screen is holding on. */
export function markAppReady(): void {
  ready = true;
  if (holds.size === 0) leave();
}

/**
 * Keep the splash up while `id` finishes its own preparation. Returns the
 * release function; calling it more than once is harmless.
 */
export function holdBootSplash(id: string): () => void {
  holds.add(id);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds.delete(id);
    if (ready) leave();
  };
}

/**
 * Force the splash out — the 6 s backstop and the 12 s watchdog use this, so a
 * page that never reports ready (a failed bootstrap, a hung image) still ends up
 * on the site instead of behind a loading screen forever.
 */
export function dismissBootSplash(): void {
  ready = true;
  holds.clear();
  leave();
}
