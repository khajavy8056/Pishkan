/**
 * Landing page contract.
 *
 * Verifies the structural anchors, backend/context wiring, accessibility
 * attributes, fail-open scroll reveals, mobile/reduced-motion CSS guards, and
 * Android install route behavior of the redesigned landing page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { SiteContext, SiteProvider } from '../src/lib/site';
import { ThemeProvider } from '../src/lib/theme';
import { ToastProvider } from '../src/components/ui';
import { HomePage } from '../src/pages/public/Home';
import { AppStoreButtons } from '../src/components/app-store-buttons';

function renderAt(routePath: string, element: React.ReactElement) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <SiteProvider>
          <ToastProvider>
            <MemoryRouter initialEntries={[routePath]}>{element}</MemoryRouter>
          </ToastProvider>
        </SiteProvider>
      </AuthProvider>
    </ThemeProvider>,
  );
}

function renderWithSettings(overrides: Record<string, string>) {
  const base = { ...BOOTSTRAP_SETTINGS };
  return render(
    <ThemeProvider>
      <AuthProvider>
        <SiteContext.Provider
          value={{
            site: { ...BOOTSTRAP_SITE, settings: { ...base, ...overrides } } as never,
            loading: false,
            reload: async () => {},
            setting: (key: string) => {
              const value = (overrides[key] ?? base[key]) as unknown;
              return value === undefined || value === null ? '' : String(value);
            },
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={['/']}>
              <HomePage />
            </MemoryRouter>
          </ToastProvider>
        </SiteContext.Provider>
      </AuthProvider>
    </ThemeProvider>,
  );
}

const BOOTSTRAP_SETTINGS: Record<string, string> = {
  'site.name': 'دفتر پیشخوان دولت',
  'site.short_name': 'پیشخوان',
  'office.name': 'دفتر پیشخوان مرکزی',
};
const BOOTSTRAP_SITE = {
  version: '1.0.0-test',
  settings: BOOTSTRAP_SETTINGS,
  categories: [],
  popularServices: [],
  stats: { services: 10, customers: 100, completedRequests: 42 },
};

const STYLES = fs.readFileSync(path.resolve(__dirname, '../src/styles.css'), 'utf8');
const LANDING_STYLES = fs.readFileSync(path.resolve(__dirname, '../src/styles/landing.css'), 'utf8');

describe('landing page', () => {
  it('renders the hero, aurora shell, 5-layer journey stack and app section', async () => {
    const { container } = renderAt('/', <HomePage />);

    expect(container.querySelector('.landing-shell')).toBeTruthy();
    expect(container.querySelector('.aurora')).toBeTruthy();
    expect(container.querySelector('h1.hero-title')).toBeTruthy();
    expect(container.querySelector('.hero-media-frame img')).toBeTruthy();
    expect(container.querySelector('.journey-track')).toBeTruthy();
    expect(container.querySelector('.phone')).toBeTruthy();
  });

  it('fits the first three desktop stages without changing the mobile stage layout', async () => {
    const { container } = renderAt('/', <HomePage />);
    await waitFor(() => expect(container.querySelector('.landing-first-stage .ticker-track')).toBeTruthy());
    expect(container.querySelector('.landing-first-stage .hero-title')).toBeTruthy();
    expect(container.querySelector('.landing-category-stage [aria-label="دسته‌بندی خدمات"]')).toBeTruthy();
    expect(container.querySelector('.landing-services-stage #services')).toBeTruthy();
    for (const stage of [
      '.landing-stats-stage',
      '.landing-app-stage',
      '.landing-features-stage',
      '.landing-faq-stage',
      '.landing-cta-stage',
      '.landing-footer-stage',
    ]) {
      expect(container.querySelector(stage), `${stage} should share desktop viewport fitting`).toBeTruthy();
    }

    const home = fs.readFileSync(path.resolve(__dirname, '../src/pages/public/Home.tsx'), 'utf8');
    const fitHook = fs.readFileSync(path.resolve(__dirname, '../src/components/landing-motion.ts'), 'utf8');
    expect(home).toContain('minWidth: 1024');
    expect(fitHook).toContain('Math.min(1, (availableHeight / naturalHeight)');
    expect(fitHook).toContain('window.innerWidth >= minWidth');
    expect(fitHook).toContain('(100 / scale).toFixed(3)');
    expect(fitHook).toContain("node.setAttribute('data-viewport-fitted', '')");
    expect(LANDING_STYLES).toContain('.landing-shell .landing-viewport-stage');
    expect(LANDING_STYLES).toContain('.landing-viewport-content[data-viewport-fitted] .lp-container {');
    expect(LANDING_STYLES).toContain('justify-items: unsafe center;');
  });

  it('uses clearer, task-focused headlines across the landing page', async () => {
    const { container } = renderAt('/', <HomePage />);
    await waitFor(() => expect(container.querySelector('h1.hero-title')).toBeTruthy());
    expect(container.querySelector('h1.hero-title')?.textContent).toBe('خدمات اداری را آنلاین، ساده و مطمئن انجام دهید');
    expect(container.textContent).toContain('چه خدمتی نیاز دارید؟');
    expect(container.textContent).toContain('خدماتی که بیشتر انتخاب می‌شوند');
    expect(container.textContent).toContain('درخواست شما، قدم‌به‌قدم تا نتیجه');
    expect(container.textContent).toContain('خدمات موردنیازتان، همیشه در دسترس');
  });

  it('assembles the request journey out of five paper layers and steps', async () => {
    const { container } = renderAt('/', <HomePage />);
    const papers = container.querySelectorAll('.paper-layer');
    expect(papers.length).toBe(5);
    const steps = container.querySelectorAll('.step-item');
    expect(steps.length).toBe(5);
    expect(container.querySelector('.journey-mobile-rail')).toBeTruthy();
    expect(container.textContent).toContain('نتیجه را آنلاین دریافت کنید');
  });

  it('keeps every scroll-driven section hooked up to a reveal container', async () => {
    const { container } = renderAt('/', <HomePage />);
    const reveals = container.querySelectorAll('[data-reveal]');
    expect(reveals.length).toBeGreaterThan(5);
  });

  it('keeps the hero and landing sections mounted when scrolling down and back to the top', async () => {
    const { container } = renderAt('/', <HomePage />);
    const landmarks = ['#top', '#services', '#journey', '#app'].map((selector) => {
      const node = container.querySelector(selector);
      expect(node, `missing landing landmark ${selector}`).toBeTruthy();
      return node;
    });

    for (const y of [900, 2600, 5200, 1800, 0]) {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
      fireEvent.scroll(window);
      await waitFor(() => {
        landmarks.forEach((node) => expect(node?.isConnected).toBe(true));
      });
    }

    ['#top', '#services', '#journey', '#app'].forEach((selector, index) => {
      expect(container.querySelector(selector)).toBe(landmarks[index]);
    });
  });

  it('keeps near-fold artwork eager and defers card images to avoid flooding mobile decode', async () => {
    const { container } = renderAt('/', <HomePage />);
    await waitFor(() => expect(container.querySelector('.svc-card img')).toBeTruthy());
    const tickerImages = container.querySelectorAll('.ticker-item img');
    const categoryImages = container.querySelectorAll('.cat-card img');
    const serviceImages = container.querySelectorAll('.svc-card img');
    expect(tickerImages.length).toBeGreaterThan(0);
    expect(categoryImages.length + serviceImages.length).toBeGreaterThan(0);
    tickerImages.forEach((image) => expect(image.getAttribute('loading')).toBe('eager'));
    categoryImages.forEach((image) => expect(image.getAttribute('loading')).toBe('eager'));
    serviceImages.forEach((image) => {
      expect(image.getAttribute('loading')).toBe('lazy');
      expect(image.getAttribute('fetchpriority')).toBeNull();
    });
    const preloader = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingPreloader.tsx'), 'utf8');
    expect(preloader).toContain('warmHeroImage');
    expect(preloader).not.toContain("querySelectorAll('img')");
    expect(preloader).not.toContain('if (!site) return;');
    expect(preloader).toContain('const { loading, setting } = useSite();');
    expect(preloader.indexOf('const maxTimer = window.setTimeout')).toBeLessThan(preloader.indexOf('if (loading)'));
    expect(preloader).toContain('Math.max(0, MAX_WAIT_MS - elapsed)');
  });

  it('keeps landing effects on mobile while bounding explicit compositor layers and preserving Journey animation', () => {
    const styles = fs.readFileSync(path.resolve(__dirname, '../src/styles/landing.css'), 'utf8');
    const journey = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingJourney.tsx'), 'utf8');
    expect(styles).toMatch(/@media \(max-width: 767px\), \(max-width: 1023px\) and \(hover: none\)[\s\S]*?\.landing-shell \.aurora-blob \{ filter: blur\(46px\); \}/);
    expect(styles).toContain('Keep the complete aurora, glass, and glow treatment on touch screens.');
    expect(styles).not.toContain('.landing-shell .landing-bg-stage { display: none; }');
    expect(styles).not.toContain('backdrop-filter: none;');
    expect(styles).not.toContain('.landing-shell .hero-media-glow { filter: none; }');
    expect(styles).toContain('.landing-shell .hero-media-frame {');
    expect(styles).toContain('will-change: transform;');
    expect(styles).toMatch(/\.landing-shell \.aurora-blob \{[\s\S]*?filter: blur\(46px\);/);
    expect(styles).toContain('.landing-shell .journey-track[data-scene-active] .paper-layer { will-change: transform, opacity; }');
    expect(styles).not.toContain('filter: drop-shadow(0 24px 38px var(--stage-shadow));');
    expect(styles).toContain('transform: translate3d(-50%, 0, 0);');
    expect(styles).toContain('Avoid pinning');
    expect(journey).toContain('paper.style.opacity');
    expect(journey).toContain('window.addEventListener(\'scroll\', schedule');
    expect(journey).toContain("rootMargin: '160px 0px'");
    expect(journey).toContain('if (!nearViewport) return;');
    const topNav = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingTopNav.tsx'), 'utf8');
    expect(topNav).toContain('scroll-hairline');
    expect(topNav).toContain('progressRef');
    expect(topNav).toContain('scaleX(${visibleProgress.toFixed(4)})');
    expect(topNav).not.toContain('useScrollState');
    expect(fs.readFileSync(path.resolve(__dirname, '../src/components/landing-motion.ts'), 'utf8')).not.toContain('export function useScrollState');
  });

  it('pins and scales the whole Journey on every viewport and keeps the app content responsive', () => {
    const styles = fs.readFileSync(path.resolve(__dirname, '../src/styles/landing.css'), 'utf8');
    const journey = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingJourney.tsx'), 'utf8');
    const app = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingAppSection.tsx'), 'utf8');
    const topNav = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingTopNav.tsx'), 'utf8');
    expect(styles).toContain('.landing-shell .journey-track { position: relative; height: 300vh; height: 300svh; }');
    expect(styles).toMatch(/\.landing-shell \.journey-sticky \{[\s\S]*?position: sticky;[\s\S]*?height: 100svh;/);
    expect(styles).toContain('.landing-shell .journey-content { display: flex; flex-direction: column; gap: 0.9rem; width: 100%; min-width: 0; align-self: unsafe center; }');
    expect(styles).toContain('.landing-shell .journey-content .step-item { padding: 0.55rem 0.7rem; gap: 0.55rem; }');
    expect(styles).not.toMatch(/\.journey-track \{ height: auto; \}/);
    expect(journey).toContain('const fitContent = () =>');
    expect(journey).toContain('content.style.zoom = scale.toFixed(3)');
    expect(journey).toContain("window.addEventListener('resize', onResize, { passive: true })");
    expect(journey).toContain('const total = Math.max(1, track.offsetHeight - window.innerHeight);');
    expect(journey).toContain('const targetP = Math.min(0.98, Math.max(0, (index + 0.5) / steps.length));');
    expect(app).toContain('app-panel-content');
    expect(styles).toContain('.landing-shell .app-panel-content { zoom: 0.92; gap: 1rem; padding: 1rem; }');
    expect(topNav).toContain('Math.max(0.035, progress)');
    expect(topNav).toContain("bar.style.opacity = '1'");
    expect(styles).not.toContain('scroll-snap-type:');
  });

  it('keeps the hero visible while scrolling and preserves choreography only in the request journey', () => {
    const styles = fs.readFileSync(path.resolve(__dirname, '../src/styles/landing.css'), 'utf8');
    const hero = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingHero.tsx'), 'utf8');
    const journey = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingJourney.tsx'), 'utf8');
    expect(hero).not.toContain('useExitProgress');
    expect(styles).toMatch(/\.landing-shell \.hero-piece-text,[\s\S]*?opacity: 1;[\s\S]*?transition: none;/);
    expect(journey).toContain('paper.style.opacity');
    expect(journey).toContain('window.addEventListener(\'scroll\', schedule');
  });

  it('marks the hero search as a combobox backed by public search and can dismiss it', async () => {
    const { container } = renderAt('/', <HomePage />);
    const input = container.querySelector('input[aria-label="جست‌وجوی خدمات"]')!;
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-expanded')).toBe('false');

    fireEvent.change(input, { target: { value: 'بیمه' } });
    await waitFor(() => expect(input.getAttribute('aria-expanded')).toBe('true'), { timeout: 2000 });
    expect(container.querySelector('#hero-search-results')).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(input.getAttribute('aria-expanded')).toBe('false'));
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('shows an honest empty state when categories or popular services are empty', async () => {
    const { container } = renderWithSettings({});
    await waitFor(() => expect(container.querySelector('h1')).toBeTruthy());
    const servicesSection = container.querySelector('[aria-label="خدمات پرکاربرد"]');
    expect(servicesSection).toBeTruthy();
    expect(servicesSection!.textContent).toContain('هنوز خدمتی در فهرست پرکاربرد منتشر نشده است');
  });

  it('offers all three Android install routes on the landing page', async () => {
    const { container } = renderAt('/', <HomePage />);
    const cards = container.querySelectorAll('.install-card');
    expect(cards.length).toBe(3);
    const labels = Array.from(cards).map((el) => el.textContent ?? '');
    expect(labels.some((t) => t.includes('دانلود مستقیم'))).toBe(true);
    expect(labels.some((t) => t.includes('کافه‌بازار'))).toBe(true);
    expect(labels.some((t) => t.includes('مایکت'))).toBe(true);
    cards.forEach((el) => {
      expect(el.tagName).toBe('SPAN');
      expect(el.getAttribute('aria-disabled')).toBe('true');
      expect(el.textContent).toContain('به‌زودی');
    });
  });

  it('turns landing install cards into real external links once URLs are configured', async () => {
    const { container } = renderWithSettings({
      'landing.app_android_url': 'https://example.ir/app.apk',
      'landing.app_bazaar_url': 'https://cafebazaar.ir/app/pishkan',
      'landing.app_myket_url': '',
    });
    const anchors = container.querySelectorAll('a.install-card');
    expect(anchors.length).toBe(2);
    expect(anchors[0].getAttribute('href')).toBe('https://example.ir/app.apk');
    expect(anchors[1].getAttribute('href')).toBe('https://cafebazaar.ir/app/pishkan');
    const soon = container.querySelectorAll('span.install-card');
    expect(soon.length).toBe(1);
    expect(soon[0].textContent).toContain('مایکت');
  });

  it('keeps shared AppStoreButtons working across direct, Bazaar and Myket routes', async () => {
    const { container, rerender } = render(
      <AppStoreButtons
        links={{ direct: 'https://example.ir/app.apk', bazaar: 'https://cafebazaar.ir/app/x', myket: '' }}
      />,
    );
    const anchors = container.querySelectorAll('a.app-store-btn');
    expect(anchors.length).toBe(2);
    expect(anchors[0].getAttribute('href')).toBe('https://example.ir/app.apk');
    expect(anchors[1].getAttribute('href')).toBe('https://cafebazaar.ir/app/x');
    const soon = container.querySelectorAll('span.app-store-btn');
    expect(soon.length).toBe(1);
    expect(soon[0].textContent).toContain('مایکت');

    rerender(<AppStoreButtons links={{ direct: 'https://example.ir/app.apk', showComingSoon: false }} />);
    expect(container.querySelectorAll('.app-store-btn').length).toBe(1);
  });

  it('labels the interactive category rail controls for screen readers', async () => {
    const { container } = renderAt('/', <HomePage />);
    const labelled = container.querySelectorAll('[aria-label="دسته‌های قبلی"], [aria-label="دسته‌های بعدی"]');
    expect(labelled.length).toBeGreaterThan(0);
  });

  it('renders the FAQ as native disclosure widgets the office can edit', async () => {
    const faq = [
      { q: 'چطور درخواست ثبت کنم؟', a: 'از دکمهٔ ثبت درخواست شروع کنید.' },
      { q: 'وضعیتم را کجا ببینم؟', a: 'در فهرست درخواست‌ها.' },
    ];
    const { container } = renderWithSettings({ 'landing.faq': JSON.stringify(faq) });
    await waitFor(() => expect(container.querySelectorAll('details')).toHaveLength(2));
    const details = Array.from(container.querySelectorAll('details'));
    expect(details[0].querySelector('summary')?.textContent).toContain('چطور درخواست ثبت کنم؟');
    expect(details[0].textContent).toContain('از دکمهٔ ثبت درخواست شروع کنید.');
  });

  it('hides the FAQ section entirely when the office clears it', async () => {
    const { container } = renderWithSettings({ 'landing.faq': '[]' });
    await waitFor(() => expect(container.querySelector('h1')).toBeTruthy());
    expect(container.querySelectorAll('details')).toHaveLength(0);
  });

  it('honours landing.show_stats and landing.show_app_section toggles', async () => {
    const { container } = renderWithSettings({
      'landing.show_stats': 'false',
      'landing.show_app_section': 'false',
    });
    await waitFor(() => expect(container.querySelector('h1')).toBeTruthy());
    expect(container.querySelector('.stat-grid')).toBeNull();
    expect(container.querySelector('#app')).toBeNull();
  });

  it('renders every reveal-tagged block fully visible on mount, without any observer gate', async () => {
    const { container } = renderAt('/', <HomePage />);
    await screen.findByRole('heading', { level: 1 });
    const hidden = Array.from(container.querySelectorAll('[data-reveal]'))
      .filter((el) => !el.classList.contains('is-in'))
      .map((el) => (el.textContent || '').trim().slice(0, 40) || el.className.slice(0, 40));
    expect(hidden).toEqual([]);
    expect(container.querySelector('.reveal-armed')).toBeNull();
  });

  it('wires the theme switcher in the header to light, dark and system modes', async () => {
    renderAt('/', <HomePage />);
    const darkBtn = screen.getByRole('button', { name: 'تیره' });
    fireEvent.click(darkBtn);
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('neutralises 3D perspective on narrow viewports', () => {
    const mobileBlock = LANDING_STYLES.slice(LANDING_STYLES.indexOf('@media (max-width: 767px)'));
    expect(mobileBlock).toContain('.device-scene');
    expect(mobileBlock).toContain('.card-3d');
    expect(mobileBlock).toContain('transform: none !important');
  });

  it('turns every animation off for reduced motion', () => {
    expect(STYLES).toContain('@media (prefers-reduced-motion: reduce)');
    expect(LANDING_STYLES).toContain('@media (prefers-reduced-motion: reduce)');
    expect(LANDING_STYLES).toContain('animation: none !important');
    expect(STYLES).toContain('[data-reveal]');
  });

  it('never hides reveal-tagged content at all — no hidden state exists', () => {
    expect(STYLES).not.toContain('reveal-armed');
    const baseRule = STYLES.match(/\[data-reveal\] \{([^}]*)\}/)?.[1] ?? '';
    expect(baseRule).toContain('opacity: 1');
    const bareHidden = [...STYLES.matchAll(/(?:^|})\s*\[data-reveal[^{]*\{([^}]*)\}/g)]
      .filter((m) => /opacity:\s*0(?!\.)/.test(m[1]));
    expect(bareHidden).toHaveLength(0);
  });

  it('keeps the pinned Journey and its compact progress rail active on mobile', () => {
    expect(LANDING_STYLES).toContain('.landing-shell .journey-mobile-rail { display: block; }');
    expect(LANDING_STYLES).toContain('.landing-shell .journey-content { display: flex; flex-direction: column; gap: 0.9rem; width: 100%; min-width: 0; align-self: unsafe center; }');
    expect(LANDING_STYLES).toContain('.landing-shell .journey-sticky { gap: 0.35rem; padding: 4.9rem 0 0.8rem; }');
    expect(LANDING_STYLES).not.toContain('.landing-shell .journey-track { height: auto; }');
    expect(LANDING_STYLES).toContain('overflow-x: clip');
    expect(LANDING_STYLES).toContain('.landing-shell .landing-bg-stage');
    expect(LANDING_STYLES).toContain('--svc-tint');
    const journey = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingJourney.tsx'), 'utf8');
    expect(journey).not.toContain("if (!isDesktop()) {");
    expect(journey).toContain("document.querySelector<HTMLElement>('.mobile-dock')");
    expect(journey).toContain('const bottomPadding = Math.max(configuredBottomPadding, dockInset);');
    expect(journey).toContain('(100 / scale).toFixed(3)');
    expect(LANDING_STYLES).not.toContain('.journey-content { zoom: 0.82; }');
  });

  it('renders the category ticker as a single horizontal marquee track', async () => {
    const { container } = renderAt('/', <HomePage />);
    await waitFor(() => expect(container.querySelector('.ticker-wrap .ticker-track .ticker-item')).toBeTruthy());
  });

  /**
   * Wide-monitor contract.
   *
   * The page used to repeat `max-w-7xl` in every section while the ticker band
   * ran edge to edge, which produced the two complaints users actually filed:
   * dead background on both sides of a 1440p/4K screen, and a marquee that
   * disagreed with the columns above and below it. Both are prevented by one
   * shared measure: every section reads `lp-container`, and the container
   * widens with the viewport instead of stopping at 1280px.
   */
  it('lays every landing section out on one shared, widening measure', () => {
    const landingDir = path.resolve(__dirname, '../src/components/landing');
    const sections = ['LandingHero.tsx', 'LandingServices.tsx', 'LandingStatsBand.tsx', 'LandingJourney.tsx',
      'LandingAppSection.tsx', 'LandingFaqCtaFooter.tsx', 'LandingTopNav.tsx'];
    for (const file of sections) {
      const source = fs.readFileSync(path.join(landingDir, file), 'utf8');
      expect(source, `${file} must not hard-cap a section at max-w-7xl`).not.toContain('max-w-7xl');
    }
    const hero = fs.readFileSync(path.join(landingDir, 'LandingHero.tsx'), 'utf8');
    const services = fs.readFileSync(path.join(landingDir, 'LandingServices.tsx'), 'utf8');
    const nav = fs.readFileSync(path.join(landingDir, 'LandingTopNav.tsx'), 'utf8');
    expect(hero).toContain('lp-container');
    expect(services).toContain('lp-container');
    expect(nav).toContain('lp-nav');
    // The marquee lives inside the shared measure instead of ignoring it.
    expect(services).toMatch(/lp-band[\s\S]*?lp-container/);

    expect(LANDING_STYLES).toContain('.landing-shell .lp-container');
    expect(LANDING_STYLES).toContain('max-width: var(--lp-container)');
    // …and it keeps growing instead of freezing at 1280px.
    for (const width of ['1280px', '1536px', '1800px', '2200px']) {
      expect(LANDING_STYLES, `container must widen at ${width}`).toMatch(new RegExp(`min-width: ${width}`));
    }
    // The ticker fades by a fixed inset so its first chip is not clipped by a
    // percentage mask once the band stops being the full viewport width.
    expect(LANDING_STYLES).toMatch(/\.landing-shell \.ticker-wrap \{[\s\S]*?2\.5rem/);
  });

  it('grows the service grid with the viewport instead of leaving three fat cards', async () => {
    const services = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingServices.tsx'), 'utf8');
    expect(services).toContain('useServiceColumns');
    expect(services).toMatch(/min: 1920, cols: 5/);
    expect(services).not.toContain('className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3"');
  });

  it('opens the floating auth modal from the landing header and closes on Escape', async () => {
    const { container } = renderAt('/', <HomePage />);
    await screen.findByRole('heading', { level: 1 });
    const loginTrigger = container.querySelector('header button[aria-label="ورود"]') as HTMLButtonElement;
    expect(loginTrigger).toBeTruthy();

    fireEvent.click(loginTrigger);
    const dialog = await screen.findByRole('dialog', { name: 'ورود و ثبت‌نام' });
    expect(dialog).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'ورود و ثبت‌نام' })).toBeNull());
  });

  it('uses real server service and category images and never renders emoji icons', async () => {
    const { container } = renderAt('/', <HomePage />);
    await waitFor(() => expect(container.querySelectorAll('.svc-card').length).toBeGreaterThan(0));
    const serviceImages = container.querySelectorAll('.svc-card img');
    expect(serviceImages.length).toBeGreaterThan(0);
    const svcTexts = Array.from(container.querySelectorAll('.svc-card')).map((el) => el.textContent ?? '');
    for (const text of svcTexts) {
      expect(text).not.toMatch(/[\p{Extended_Pictographic}]/u);
    }
  });

  it('keeps light/dark shell tokens, service badges, and hero overlay readable in both themes', () => {
    const styles = fs.readFileSync(path.resolve(__dirname, '../src/styles.css'), 'utf8');
    const svcTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingServices.tsx'), 'utf8');
    const heroTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/LandingHero.tsx'), 'utf8');
    const publicLayoutTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/public-layout.tsx'), 'utf8');
    const shellTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/shell.tsx'), 'utf8');

    expect(styles).toContain('--shell: #e3ecf8;');
    expect(styles).toContain('--color-indigo-50:');
    expect(styles).toContain('--color-orange-50:');
    expect(svcTsx).not.toContain('dark:text-slate-100');
    expect(svcTsx).not.toContain('dark:text-amber-200');
    expect(heroTsx).not.toContain('text-xs font-black text-white');
    expect(publicLayoutTsx).not.toContain('<BrandLockup tone="light"');
    expect(shellTsx).not.toContain('<BrandLockup tone="light"');
  });
});
