import { useEffect, useRef, useState } from 'react';
import { Check, ShieldCheck, Sparkles } from 'lucide-react';
import { faNum } from '../../lib/format';
import { useSite } from '../../lib/site';
import { usePrefersReducedMotion } from '../landing-motion';

/* ------------------------- paper contents ------------------------------- */

function PaperOne() {
  return (
    <div className="paper-card">
      <div className="paper-kicker">
        <span>درخواست جدید</span>
        <span className="rounded-full bg-cyan-400/15 px-2 py-0.5 text-[9px] font-extrabold text-kicker-cyan ring-1 ring-cyan-400/35">
          ثبت فوری
        </span>
      </div>
      <p className="paper-title">سابقهٔ بیمه تأمین اجتماعی</p>
      <div className="paper-row">
        <span className="truncate rounded-md border border-line bg-surface-2 px-2.5 py-1 text-[10px] font-bold text-paper-muted">
          علی رضایی
        </span>
        <span className="truncate rounded-md border border-line bg-surface-2 px-2.5 py-1 text-[10px] font-bold text-paper-muted">
          کد ملی: ۰۰۴۲…
        </span>
      </div>
      <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-emerald-400/10 px-2.5 py-1.5 ring-1 ring-emerald-400/25">
        <ShieldCheck className="size-3.5 shrink-0 text-emerald-500" />
        <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-300">
          کارت ملی پیوست شد
        </span>
      </div>
    </div>
  );
}

function PaperTwo() {
  return (
    <div className="paper-card">
      <div className="paper-kicker">
        <span>پرونده</span>
        <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[9px] text-paper-muted">
          #PK-2841
        </span>
      </div>
      <p className="paper-title">پرونده باز شد و در زنجیرهٔ خدمات قرار گرفت</p>
      <div className="paper-row">
        <span className="rounded-full bg-cyan-400/12 px-2.5 py-1 text-[9px] font-extrabold text-kicker-cyan ring-1 ring-cyan-400/30">
          در انتظار کارشناس
        </span>
      </div>
    </div>
  );
}

function PaperThree() {
  return (
    <div className="paper-card">
      <div className="paper-kicker">
        <span>مدارک بارگذاری‌شده</span>
        <span className="flex items-center gap-1 rounded-full bg-emerald-400/12 px-2 py-0.5 text-[9px] font-extrabold text-emerald-600 ring-1 ring-emerald-400/30 dark:text-emerald-300">
          <Check className="size-3" strokeWidth={4} /> بررسی شد
        </span>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-1.5">
        {['کارت ملی', 'شناسنامه', 'عکس'].map((label) => (
          <div key={label} className="rounded-lg bg-surface-2 px-1 py-1.5 text-center ring-1 ring-line">
            <span className="mx-auto block h-6 w-full rounded-md bg-gradient-to-b from-white/40 to-transparent" />
            <span className="mt-1 block text-[8px] font-bold text-paper-muted">{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PaperFour() {
  return (
    <div className="paper-card">
      <div className="paper-kicker">
        <span>کارشناس مسئول</span>
        <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[9px] text-paper-muted">
          آزاد
        </span>
      </div>
      <div className="mt-2 flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet-400 to-brand-600 text-[10px] font-black text-white ring-2 ring-violet-300/40">
          م
        </span>
        <div className="min-w-0">
          <p className="truncate text-[0.78rem] font-extrabold text-paper-text">مهندس رضا محمدی</p>
          <p className="text-[9px] text-paper-muted">ارجاع فوری · کمترین بار کاری</p>
        </div>
      </div>
      <div className="mt-2.5">
        <div className="h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
          <div className="h-full w-2/3 rounded-full bg-gradient-to-l from-cyan-400 to-emerald-400" />
        </div>
        <p className="mt-1 text-[9px] font-semibold text-paper-muted">در حال بررسی مدارک · ۶۶٪</p>
      </div>
    </div>
  );
}

function PaperFive() {
  return (
    <div className="paper-card" style={{ borderColor: 'rgb(246 196 83 / 0.5)' }}>
      <div className="flex items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#fde68a] via-gold to-[#f59e0b] shadow-lg shadow-amber-500/35 ring-2 ring-[#fde68a]/60">
          <Check className="size-6 text-amber-950" strokeWidth={3.5} />
        </span>
        <div className="min-w-0">
          <p className="paper-kicker" style={{ color: '#b45309' }}>
            مُهر تأیید نهایی
          </p>
          <p className="paper-title" style={{ color: '#d97706' }}>
            نتیجه تحویل شد
          </p>
        </div>
      </div>
      <p className="mt-2 text-[9px] leading-4 text-paper-muted">
        رسید دیجیتال در آرشیو مدارک شما ذخیره شد.
      </p>
    </div>
  );
}

const PAPER_CONTENT = [PaperOne, PaperTwo, PaperThree, PaperFour, PaperFive];
const ROTATIONS = [-2.6, 1.7, -1.3, 2.4, -0.8];
const LIFTS = [0, 22, 40, 56, 70];
const STARTS = [-0.13, 0.02, 0.22, 0.42, 0.62];

const DEFAULT_STEPS = [
  {
    id: 'step-1',
    title: 'خدمت را انتخاب و درخواست را ثبت کنید',
    body: 'فرم همان خدمت را تکمیل کنید و مدارک لازم را بارگذاری کنید.',
    tag: 'شروع آنلاین',
  },
  {
    id: 'step-2',
    title: 'پرونده‌تان تشکیل می‌شود',
    body: 'پس از ثبت، کد پیگیری دریافت می‌کنید و درخواست برای بررسی ارسال می‌شود.',
    tag: 'کد پیگیری',
  },
  {
    id: 'step-3',
    title: 'مدارک شما بررسی می‌شود',
    body: 'کامل بودن مدارک بررسی می‌شود و اگر موردی کم باشد، به شما اطلاع می‌دهیم.',
    tag: 'بررسی مدارک',
  },
  {
    id: 'step-4',
    title: 'کارشناس درخواست را پیگیری می‌کند',
    body: 'پس از بررسی مدارک، کارشناس مسئول مراحل بعدی را دنبال می‌کند.',
    tag: 'پیگیری کارشناسی',
  },
  {
    id: 'step-5',
    title: 'نتیجه را آنلاین دریافت کنید',
    body: 'پس از تکمیل درخواست، نتیجه در حساب کاربری‌تان قرار می‌گیرد و اطلاع‌رسانی می‌شود.',
    tag: 'دریافت نتیجه',
  },
];

/* -------------------------- the journey section -------------------------- */

export function LandingJourney() {
  const { setting } = useSite();
  const trackRef = useRef<HTMLElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const arenaRef = useRef<HTMLDivElement>(null);
  const paperRefs = useRef<(HTMLDivElement | null)[]>([]);
  const railRef = useRef<HTMLDivElement>(null);
  const railMobileRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const reduced = usePrefersReducedMotion();

  const journeyTitle = setting('landing.journey_title') || 'درخواست شما، قدم‌به‌قدم تا نتیجه';
  const journeySubtitle =
    setting('landing.journey_subtitle') ||
    'مراحل روشن و قابل پیگیری؛ از ثبت درخواست و بررسی مدارک تا دریافت نتیجه.';

  const steps = DEFAULT_STEPS.map((fallback, idx) => ({
    ...fallback,
    title: setting(`landing.step${idx + 1}_title`) || fallback.title,
    body: setting(`landing.step${idx + 1}_body`) || fallback.body,
  }));
  const stepContentKey = steps.map(({ title, body }) => `${title}|${body}`).join('¦');

  const isDesktop = () => window.matchMedia('(min-width: 1024px)').matches;

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    let frame = 0;
    let mounted = true;
    let nearViewport = typeof IntersectionObserver !== 'function';
    const fitContent = () => {
      const sticky = stickyRef.current;
      const content = contentRef.current;
      if (!sticky || !content) return;

      // Re-read responsive CSS padding on every resize rather than compounding
      // the previous inline values as the viewport crosses breakpoints.
      sticky.style.paddingTop = '';
      sticky.style.paddingBottom = '';
      const desktop = isDesktop();
      const stickyStyle = window.getComputedStyle(sticky);
      const configuredTopPadding = Number.parseFloat(stickyStyle.paddingTop || '0');
      const configuredBottomPadding = Number.parseFloat(stickyStyle.paddingBottom || '0');
      const headerBottom = document.querySelector<HTMLElement>('.landing-shell .lp-nav')?.getBoundingClientRect().bottom ?? 0;
      const topPadding = Math.max(configuredTopPadding, headerBottom > 0 ? headerBottom + 12 : 0);

      let dockInset = 0;
      if (!desktop) {
        const dock = document.querySelector<HTMLElement>('.mobile-dock');
        if (dock && window.getComputedStyle(dock).display !== 'none') {
          const dockTop = dock.getBoundingClientRect().top;
          if (dockTop < window.innerHeight) dockInset = Math.max(0, window.innerHeight - dockTop) + 8;
        }
      }
      const bottomPadding = Math.max(configuredBottomPadding, dockInset);
      sticky.style.paddingTop = `${topPadding}px`;
      sticky.style.paddingBottom = `${bottomPadding}px`;

      const availableHeight = Math.max(1, sticky.clientHeight - topPadding - bottomPadding - 4);
      content.style.zoom = '1';
      content.style.width = '100%';
      const naturalHeight = content.getBoundingClientRect().height;
      if (naturalHeight <= 0) {
        content.style.zoom = '';
        content.style.width = '';
        return;
      }
      if (naturalHeight <= availableHeight) return;

      let scale = Math.min(1, (availableHeight / naturalHeight) * 0.985);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        content.style.width = `${(100 / scale).toFixed(3)}%`;
        content.style.zoom = scale.toFixed(3);
        const renderedHeight = content.getBoundingClientRect().height;
        if (renderedHeight <= availableHeight || renderedHeight <= 0) break;
        scale = Math.min(1, scale * (availableHeight / renderedHeight) * 0.99);
      }
      content.style.width = `${(100 / scale).toFixed(3)}%`;
      content.style.zoom = scale.toFixed(3);
    };
    const read = () => {
      frame = 0;
      if (!nearViewport) return;
      const desktop = isDesktop();

      const total = Math.max(1, track.offsetHeight - window.innerHeight);
      const start = track.getBoundingClientRect().top + window.scrollY;
      const p = Math.min(1, Math.max(0, (window.scrollY - start) / total));
      const index = Math.min(steps.length - 1, Math.max(0, Math.floor(p * steps.length)));

      if (railMobileRef.current) railMobileRef.current.style.width = `${(p * 100).toFixed(1)}%`;
      setActiveIndex((prev) => (prev === index ? prev : index));
      if (!desktop) return;

      paperRefs.current.forEach((paper, i) => {
        if (!paper) return;
        const startI = reduced ? -0.13 : STARTS[i];
        const span = 0.13;
        const t = Math.min(1, Math.max(0, (p - startI) / span));
        const arenaHeight = arenaRef.current?.offsetHeight ?? 380;
        const drop = (1 - t) * (arenaHeight * 1.7);
        paper.style.opacity = String(Math.min(1, Math.max(0, t)));
        paper.style.transform = `translateX(-50%) translateY(${LIFTS[i] - drop}px) rotate(${ROTATIONS[i]}deg) translateZ(${i * 110}px)`;
      });

      if (railRef.current) railRef.current.style.width = `${p * 100}%`;
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(read);
    };

    const observer =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(([entry]) => {
            nearViewport = entry.isIntersecting;
            track.toggleAttribute('data-scene-active', nearViewport && isDesktop());
            if (nearViewport) schedule();
          }, { rootMargin: '160px 0px' })
        : null;
    observer?.observe(track);

    const onResize = () => {
      fitContent();
      schedule();
    };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    fitContent();
    document.fonts?.ready.then(() => {
      if (mounted) {
        fitContent();
        schedule();
      }
    });
    if (nearViewport) read();
    return () => {
      mounted = false;
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
      track.removeAttribute('data-scene-active');
      if (frame) cancelAnimationFrame(frame);
    };
  }, [steps.length, stepContentKey, journeyTitle, journeySubtitle, reduced]);

  const jumpToStep = (index: number) => {
    const track = trackRef.current;
    if (!track) return;
    const total = Math.max(1, track.offsetHeight - window.innerHeight);
    const start = track.getBoundingClientRect().top + window.scrollY;
    const targetP = Math.min(0.98, Math.max(0, (index + 0.5) / steps.length));
    window.scrollTo({ top: start + total * targetP, behavior: 'smooth' });
  };

  return (
    <section
      ref={trackRef}
      id="journey"
      className="journey-track relative border-y border-line/40 bg-canvas-2/60"
      aria-label="مسیر ثبت یک درخواست"
    >
      <div ref={stickyRef} className="journey-sticky lp-container">
        <div ref={contentRef} className="journey-content">
          <header className="max-w-2xl">
            <span className="journey-eyebrow">
              <Sparkles className="size-3.5 text-[#d97706] dark:text-gold" />
              مراحل انجام درخواست
            </span>
            <h2 className="journey-heading">{journeyTitle}</h2>
            <p className="mt-2 text-sm leading-7 text-muted">{journeySubtitle}</p>
          </header>

          {/* desktop: inline rail inside the pinned viewport */}
          <div className="progress-rail mt-5 hidden lg:block" aria-hidden="true">
            <div ref={railRef} />
          </div>

          <div className="journey-body py-4 lg:py-6">
            {/* ---------------- the layered dossier (desktop) ---------------- */}
            <div className="relative order-first hidden self-stretch lg:order-last lg:block" aria-hidden="true">
              <div ref={arenaRef} className="stack-arena">
                <div className="stack-desk" />
                <div className="stack-orbit" />
                {PAPER_CONTENT.map((Paper, index) => (
                  <div
                    key={index}
                    ref={(el) => {
                      paperRefs.current[index] = el;
                    }}
                    className="paper-layer"
                    style={{ zIndex: index + 1 }}
                  >
                    <Paper />
                  </div>
                ))}
              </div>
            </div>

            {/* ---------------- the stepper ---------------- */}
            <div className="order-last min-w-0 lg:order-first">
              {/* mobile: sticky rail above the steps */}
              <div className="journey-mobile-rail" aria-hidden="true">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[0.72rem] font-extrabold text-brand-text">
                    مرحله {faNum(activeIndex + 1)} از {faNum(steps.length)}
                  </span>
                  <span className="truncate text-[0.68rem] font-semibold text-muted">
                    {steps[activeIndex]?.title}
                  </span>
                </div>
                <div className="progress-rail mt-2">
                  <div ref={railMobileRef} style={{ width: '0%' }} />
                </div>
              </div>

              <ol className="step-list mt-1 lg:mt-0">
                {steps.map((step, index) => {
                  const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'next';
                  return (
                    <li
                      key={step.id}
                      onClick={() => jumpToStep(index)}
                      className={`step-item cursor-pointer is-${state}`}
                    >
                      <span className="step-num">
                        {state === 'done' ? <Check className="size-4" strokeWidth={3.5} /> : faNum(index + 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="step-title">{step.title}</p>
                        <p className="step-body">{step.body}</p>
                        <span className="step-tag">{step.tag}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
