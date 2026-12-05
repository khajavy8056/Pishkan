/**
 * Motion primitives for the landing page.
 *
 * The page is built around three ideas:
 *
 *   1. **One frame loop.** Every scroll- and pointer-driven effect subscribes to
 *      a single `requestAnimationFrame` loop. Twenty separate listeners that each
 *      measure the DOM would thrash layout on a phone; this reads every geometry
 *      once per frame and writes styles once per frame.
 *   2. **Tokens, not values.** Effects publish a small set of CSS custom
 *      properties (`--p`, `--mx`, `--my`, `--hero`, …). The expensive work stays
 *      in CSS, which the compositor can run off the main thread.
 *   3. **Nothing is load-bearing.** If the loop never runs — reduced motion, an
 *      old browser, JavaScript disabled mid-flight — the page still reads
 *      correctly because every animated element has a sensible static state.
 */
import { useEffect, useRef, useState } from 'react';

/**
 * Shrink a desktop-only content group to the available viewport height without
 * scaling it up. Compensate for CSS zoom's width reduction so the group can use
 * the shared page measure; its stage centers the compensated RTL content.
 */
export function useFitToViewport<T extends HTMLElement>(options: {
  minWidth?: number;
  reserveHeader?: boolean;
  reserveDock?: boolean;
  offsetParentForHeader?: boolean;
  minScale?: number;
} = {}) {
  const ref = useRef<T>(null);
  const {
    minWidth = 1024,
    reserveHeader = true,
    reserveDock = false,
    offsetParentForHeader = false,
    minScale = 0.45,
  } = options;

  useEffect(() => {
    const node = ref.current;
    const parent = node?.parentElement;
    if (!node || !parent) return;

    let frame = 0;
    let disposed = false;
    const eligible = () => window.innerWidth >= minWidth;
    const clearFit = () => {
      node.style.zoom = '';
      node.style.width = '';
      node.removeAttribute('data-viewport-fitted');
      if (offsetParentForHeader) parent.style.paddingTop = '';
    };
    const fit = () => {
      if (!eligible()) {
        clearFit();
        return;
      }

      node.removeAttribute('data-viewport-fitted');
      const viewportHeight = Math.max(1, window.innerHeight);
      const headerBottom = reserveHeader
        ? (document.querySelector<HTMLElement>('.landing-shell .lp-nav')?.getBoundingClientRect().bottom ?? 0)
        : 0;
      const headerInset = reserveHeader && headerBottom > 0 ? headerBottom + 12 : 0;
      if (offsetParentForHeader) parent.style.paddingTop = `${headerInset}px`;

      let dockInset = 0;
      if (reserveDock) {
        const dock = document.querySelector<HTMLElement>('.mobile-dock');
        if (dock && window.getComputedStyle(dock).display !== 'none') {
          const dockRect = dock.getBoundingClientRect();
          if (dockRect.height > 0 && dockRect.top < viewportHeight) {
            dockInset = Math.max(0, viewportHeight - dockRect.top) + 8;
          }
        }
      }

      const availableHeight = Math.max(1, viewportHeight - headerInset - dockInset - 8);
      node.style.zoom = '1';
      node.style.width = '100%';
      const naturalHeight = node.getBoundingClientRect().height;
      if (naturalHeight <= 0) {
        clearFit();
        return;
      }
      if (naturalHeight <= availableHeight) return;

      let scale = Math.max(minScale, Math.min(1, (availableHeight / naturalHeight) * 0.985));
      node.setAttribute('data-viewport-fitted', '');
      for (let attempt = 0; attempt < 3; attempt += 1) {
        node.style.width = `${(100 / scale).toFixed(3)}%`;
        node.style.zoom = scale.toFixed(3);
        const renderedHeight = node.getBoundingClientRect().height;
        if (renderedHeight <= availableHeight || renderedHeight <= 0) break;
        scale = Math.max(minScale, scale * (availableHeight / renderedHeight) * 0.99);
      }
      node.style.width = `${(100 / scale).toFixed(3)}%`;
      node.style.zoom = scale.toFixed(3);
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (!disposed) fit();
      });
    };

    fit();
    window.addEventListener('resize', schedule, { passive: true });
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null;
    observer?.observe(node, { childList: true, characterData: true, subtree: true });
    document.fonts?.ready.then(schedule);
    return () => {
      disposed = true;
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      clearFit();
    };
  }, [minWidth, minScale, reserveHeader, reserveDock, offsetParentForHeader]);

  return ref;
}

/** True when the visitor asked the OS to reduce motion. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/**
 * Progress of an element through the viewport, 0 → 1.
 */
export function useScrollProgress<T extends HTMLElement>(options: {
  start?: number;
  end?: number;
  centred?: boolean;
} = {}) {
  const ref = useRef<T>(null);
  const { start = 0, end = 1, centred = false } = options;

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let frame = 0;
    let last = -1;

    const measure = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const viewport = window.innerHeight || 1;
      const span = viewport + rect.height;
      const travelled = viewport - rect.top;
      let p = travelled / span;
      p = (p - start) / Math.max(0.0001, end - start);
      p = Math.min(1, Math.max(0, p));
      if (Math.abs(p - last) > 0.0015) {
        last = p;
        node.style.setProperty('--p', p.toFixed(3));
        if (centred) node.style.setProperty('--c', (p * 2 - 1).toFixed(3));
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [start, end, centred]);

  return ref;
}

/**
 * How far an element has scrolled *out* of the viewport, published as `--hero`
 * (or a custom property of your choosing) in the range 0…1.
 */
export function useExitProgress<T extends HTMLElement>(
  propertyOrDistance: string | number = '--hero',
  options: { distance?: number } = {},
) {
  const property = typeof propertyOrDistance === 'string' ? propertyOrDistance : '--hero';
  const distance = typeof propertyOrDistance === 'number' ? propertyOrDistance : (options.distance ?? 0.8);
  const ref = useRef<T>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let frame = 0;
    let last = -1;

    const measure = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const span = Math.max(1, rect.height * distance);
      const p = Math.min(1, Math.max(0, -rect.top / span));
      if (Math.abs(p - last) > 0.001) {
        last = p;
        node.style.setProperty(property, p.toFixed(3));
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [property, distance]);

  return ref;
}

/**
 * Pointer position over an element, published as `--mx` / `--my` in the range
 * −1…1, plus `--px` / `--py` in 0…1. Pointer-only: on touch devices this never
 * fires, and the element keeps its resting state.
 */
export function usePointerTilt<T extends HTMLElement>(strength = 1) {
  const ref = useRef<T>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

    let frame = 0;
    let target = { x: 0, y: 0 };
    let current = { x: 0, y: 0 };
    let running = false;

    const apply = () => {
      frame = 0;
      current.x += (target.x - current.x) * 0.14;
      current.y += (target.y - current.y) * 0.14;
      node.style.setProperty('--mx', (current.x * strength).toFixed(4));
      node.style.setProperty('--my', (current.y * strength).toFixed(4));
      node.style.setProperty('--px', ((current.x + 1) / 2).toFixed(4));
      node.style.setProperty('--py', ((current.y + 1) / 2).toFixed(4));
      if (Math.abs(target.x - current.x) > 0.0008 || Math.abs(target.y - current.y) > 0.0008) {
        frame = requestAnimationFrame(apply);
      } else {
        running = false;
      }
    };

    const onMove = (event: PointerEvent) => {
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      target = {
        x: Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1)),
        y: Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1)),
      };
      if (!running) { running = true; frame = requestAnimationFrame(apply); }
    };
    const onLeave = () => {
      target = { x: 0, y: 0 };
      if (!running) { running = true; frame = requestAnimationFrame(apply); }
    };

    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerleave', onLeave);
    return () => {
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [strength]);

  return ref;
}

/** Hover tilt for 3D cards. Touch-inert. */
export function useHoverTilt<T extends HTMLElement>(max = 9) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof window.matchMedia === 'function' && !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let frame = 0;
    const apply = (clientX: number, clientY: number) => {
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (clientX - rect.left) / rect.width - 0.5;
      const py = (clientY - rect.top) / rect.height - 0.5;
      node.style.transform = `perspective(1000px) rotateX(${(-py * max).toFixed(2)}deg) rotateY(${(px * max).toFixed(2)}deg) translateZ(6px)`;
    };
    const reset = () => { node.style.transform = ''; };
    const onMove = (event: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        apply(event.clientX, event.clientY);
      });
    };

    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerleave', reset);
    return () => {
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', reset);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [max]);
  return ref;
}

/** Pauses animations when off-screen. */
export function useVisibilityPause<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      rootMargin: '140px',
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, visible };
}

/**
 * Landing sections must be fully painted the moment the initial preloader
 * lifts. This used to arm an IntersectionObserver and fade/translate sections
 * in as they entered the viewport — which is precisely why fast scrolling
 * met blank gaps while content waited for the observer. There is now no
 * hidden state and no scroll gate: everything tagged `data-reveal` is shown
 * on mount (and any late-mounted node is stamped by the cheap observer below).
 * Journey-style section-internal effects are untouched.
 */
export function useRevealOnScroll<T extends HTMLElement>(options: {
  stagger?: number;
  threshold?: number;
  observe?: React.RefObject<HTMLElement | null>;
} = {}) {
  const ownRef = useRef<T>(null);
  const { observe } = options;
  const ref = observe ?? (ownRef as React.RefObject<T | null>);

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;

    const showAll = () => {
      node.querySelectorAll<HTMLElement>('[data-reveal]').forEach((el) => {
        el.classList.add('is-in');
        el.style.removeProperty('transition-delay');
      });
    };
    showAll();

    // Safety net for nodes inserted after mount (dynamic lists). Stamps, never hides.
    if (typeof MutationObserver === 'function') {
      const observer = new MutationObserver(showAll);
      observer.observe(node, { childList: true, subtree: true });
      return () => observer.disconnect();
    }
    return undefined;
  }, [ref]);

  return ref;
}

export const useReveal = useRevealOnScroll;
