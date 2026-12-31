import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * A 3-pixel loading line at the very top of the page.
 *
 * The SPA renders instantly from the shell, so "loading" here means *the new
 * route is mounting and its data is being fetched* — the few hundred
 * milliseconds during which a click otherwise looks ignored. A thin bar makes
 * that interval visible without covering the page, without a spinner in the
 * middle of the content, and without a full-screen overlay.
 *
 * Details that matter:
 *  - it is `position: fixed` and 3px tall, so it can never shift layout (CLS 0);
 *  - the animation is width-only (compositor friendly) and finishes on its own
 *    after 900 ms — the app has no global loading counter, so a bar that waited
 *    for one could hang forever;
 *  - `prefers-reduced-motion` gets a steady line that fades, not a moving one;
 *  - it sits above every panel (z-50) and is `pointer-events-none`.
 */
export function RouteProgress() {
  const { pathname, search } = useLocation();
  const [tick, setTick] = useState(0);
  const first = useRef(true);

  useEffect(() => {
    // The initial paint is covered by the boot splash; start with navigations.
    if (first.current) {
      first.current = false;
      return undefined;
    }
    setTick((value) => value + 1);
    return undefined;
  }, [pathname, search]);

  if (tick === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[3px]" aria-hidden="true">
      <div
        key={tick}
        className="route-progress__bar h-full w-full bg-gradient-to-l from-primary via-primary/80 to-accent"
      />
    </div>
  );
}
