/*
 * Leaving the boot splash.
 *
 * The splash lives in index.html, outside #root, so it survives React's first
 * paint (createRoot wipes #root). It is removed here, once the app actually has
 * something to show — not when the bundle merely started executing. Two things
 * would otherwise go wrong:
 *
 *  - Leaving immediately: the splash vanishes in the same tick the router
 *    mounts its Suspense fallback, and the visitor sees the bare spinner
 *    instead of a finished screen.
 *  - Leaving on a fixed timer: a slow connection loses the splash mid-load and
 *    the crawler snapshot (`seoShell`) flashes underneath it.
 *
 * So the caller says "the app is ready" and this module owns the timing: it
 * holds a floor so the branded screen never flickers past, then fades out and
 * deletes the node. A watchdog in index.html (boot-watchdog) keeps the splash
 * honest if the bundle never boots at all.
 */

/** Minimum time the splash stays up, measured from navigation start. */
const MIN_VISIBLE_MS = 900;
/** Must match the opacity transition in public/boot-splash.css. */
const FADE_MS = 400;

let leaving = false;

/**
 * Fade the splash out and remove it. Safe to call more than once, and safe to
 * call before the element exists (it simply does nothing).
 */
export function dismissBootSplash(): void {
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
