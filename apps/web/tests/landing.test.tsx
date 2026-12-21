/**
 * Landing page contract.
 *
 * Verifies the structural anchors, backend/context wiring, accessibility
 * attributes, fail-open scroll reveals, mobile/reduced-motion CSS guards, and
 * Android install route behavior of the redesigned landing page.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { SiteContext, SiteProvider } from '../src/lib/site';
import { ThemeProvider } from '../src/lib/theme';
import { ToastProvider } from '../src/components/ui';
import { HomePage } from '../src/pages/public/Home';
import { LoginPage } from '../src/pages/public/Auth';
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
  it('uses a desktop-width viewport when a touch phone explicitly requests Desktop site', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    const bootstrap = fs.readFileSync(path.resolve(__dirname, '../public/desktop-mode-bootstrap.js'), 'utf8');
    expect(html.indexOf('name="viewport"')).toBeLessThan(html.indexOf('/desktop-mode-bootstrap.js'));

    let mobileViewport = 'width=device-width, initial-scale=1, viewport-fit=cover';
    let desktopRequested = '';
    const mobileContext = {
      document: {
        querySelector: () => ({ setAttribute: (_name: string, value: string) => { mobileViewport = value; } }),
        documentElement: { setAttribute: (_name: string, value: string) => { desktopRequested = value; } },
      },
      navigator: { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (Linux; Android 15) Mobile', userAgentData: { mobile: false } },
      window: { screen: { width: 412 }, innerWidth: 412 },
    };
    vm.runInNewContext(bootstrap, mobileContext);
    expect(mobileViewport).toContain('width=1024');
    expect(desktopRequested).toBe('true');

    mobileViewport = 'width=device-width, initial-scale=1, viewport-fit=cover';
    desktopRequested = '';
    mobileContext.navigator.userAgentData.mobile = true;
    vm.runInNewContext(bootstrap, mobileContext);
    expect(mobileViewport).toBe('width=device-width, initial-scale=1, viewport-fit=cover');
    expect(desktopRequested).toBe('');
  });

  it('keeps the timed-service illustrations relevant and synchronized across web and app delivery', () => {
    const subjects = ['car-call', 'kalabargah', 'recruitment', 'sejam', 'teacher-appeal'];
    for (const subject of subjects) {
      const webArt = fs.readFileSync(path.resolve(__dirname, `../public/images/timed-services/${subject}.webp`));
      const appArt = fs.readFileSync(path.resolve(__dirname, `../../api/public/timed-services/${subject}.webp`));
      expect(webArt.byteLength, `${subject} illustration should be a full-quality image`).toBeGreaterThan(15_000);
      expect(appArt.equals(webArt), `${subject} app and web art should match`).toBe(true);
    }
  });

  it('shows the branded home loader instead of an alarming pre-app network warning', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    const splashCss = fs.readFileSync(path.resolve(__dirname, '../public/boot-splash.css'), 'utf8');
    expect(html).toContain('id="boot-splash"');
    expect(html).toContain('href="/boot-splash.css"');
    expect(html).toContain('در حال آماده‌سازی صفحه…');
    expect(html).not.toContain('اگر صفحه باز نشد');
    expect(splashCss).toContain('prefers-reduced-motion');
  });

  it('renders the hero, aurora shell, 5-layer journey stack and app section', async () => {
    const { container } = renderAt('/', <HomePage />);

    expect(container.querySelector('.landing-shell')).toBeTruthy();
    expect(container.querySelector('.aurora')).toBeTruthy();
    expect(container.querySelector('h1.hero-title')).toBeTruthy();
    expect(container.querySelector('.hero-media-frame img')).toBeTruthy();
    expect(container.querySelector('.journey-track')).toBeTruthy();
    expect(container.querySelector('.phone')).toBeTruthy();
  });

  it('assembles the request journey out of five paper layers and steps', async () => {
    const { container } = renderAt('/', <HomePage />);
    const papers = container.querySelectorAll('.paper-layer');
    expect(papers.length).toBe(5);
    const steps = container.querySelectorAll('.step-item');
    expect(steps.length).toBe(5);
    expect(container.querySelector('.journey-mobile-rail')).toBeTruthy();
    for (const title of [
      'خدمت را انتخاب و درخواست را ثبت کنید',
      'پرونده‌تان تشکیل می‌شود',
      'مدارک شما بررسی می‌شود',
      'کارشناس درخواست را پیگیری می‌کند',
      'نتیجه را آنلاین دریافت کنید',
    ]) {
      expect(container.textContent).toContain(title);
    }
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
    const categoryImages = container.querySelectorAll('.cat-card img');
    const serviceImages = container.querySelectorAll('.svc-card img');
    expect(categoryImages.length + serviceImages.length).toBeGreaterThan(0);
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
    expect(topNav).toContain('scaleX(${progress.toFixed(4)})');
    expect(topNav).not.toContain('useScrollState');
    expect(fs.readFileSync(path.resolve(__dirname, '../src/components/landing-motion.ts'), 'utf8')).not.toContain('export function useScrollState');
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

  it('always offers the direct APK from the fixed server path', async () => {
    const { container } = renderAt('/', <HomePage />);
    const cards = container.querySelectorAll('.install-card');
    expect(cards.length).toBe(3);
    const direct = container.querySelector('a.install-card[href="/downloads/pishkan-android-latest.apk"]');
    expect(direct).toBeTruthy();
    expect(direct?.hasAttribute('download')).toBe(true);
    expect(direct?.getAttribute('target')).toBeNull();
    expect(direct?.textContent).toContain('دانلود مستقیم');
    const storeSoon = container.querySelectorAll('span.install-card');
    expect(storeSoon.length).toBe(2);
    expect(Array.from(storeSoon).some((el) => el.textContent?.includes('کافه‌بازار'))).toBe(true);
    expect(Array.from(storeSoon).some((el) => el.textContent?.includes('مایکت'))).toBe(true);
  });

  it('ignores legacy external APK settings but keeps configured app-store links', async () => {
    const { container } = renderWithSettings({
      'landing.app_android_url': 'https://github.com/example/app.apk',
      'landing.app_bazaar_url': 'https://cafebazaar.ir/app/pishkan',
      'landing.app_myket_url': '',
    });
    const anchors = container.querySelectorAll('a.install-card');
    expect(anchors.length).toBe(2);
    expect(anchors[0].getAttribute('href')).toBe('/downloads/pishkan-android-latest.apk');
    expect(anchors[1].getAttribute('href')).toBe('https://cafebazaar.ir/app/pishkan');
    expect(container.querySelector('a.install-card[href*="github"]')).toBeNull();
    const soon = container.querySelectorAll('span.install-card');
    expect(soon.length).toBe(1);
    expect(soon[0].textContent).toContain('مایکت');
  });

  it('keeps shared AppStoreButtons working across direct, Bazaar and Myket routes', async () => {
    const { container, rerender } = render(
      <AppStoreButtons
        links={{ direct: '/downloads/pishkan-android-latest.apk', bazaar: 'https://cafebazaar.ir/app/x', myket: '' }}
      />,
    );
    const anchors = container.querySelectorAll('a.app-store-btn');
    expect(anchors.length).toBe(2);
    expect(anchors[0].getAttribute('href')).toBe('/downloads/pishkan-android-latest.apk');
    expect(anchors[0].hasAttribute('download')).toBe(true);
    expect(anchors[0].getAttribute('target')).toBeNull();
    expect(anchors[1].getAttribute('href')).toBe('https://cafebazaar.ir/app/x');
    expect(anchors[1].getAttribute('target')).toBe('_blank');
    const soon = container.querySelectorAll('span.app-store-btn');
    expect(soon.length).toBe(1);
    expect(soon[0].textContent).toContain('مایکت');

    rerender(<AppStoreButtons links={{ direct: '/downloads/pishkan-android-latest.apk', showComingSoon: false }} />);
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

  it('keeps the sticky 3D journey off the mobile layout and enables the mobile rail', () => {
    expect(LANDING_STYLES).toMatch(/@media \(max-width: 1023px\)[\s\S]*?\.landing-shell \.journey-mobile-rail \{ display: block; \}/);
    expect(LANDING_STYLES).toMatch(/@media \(max-width: 1023px\)[\s\S]*?\.landing-shell \.journey-track \{ height: auto; \}/);
    expect(LANDING_STYLES).toContain('overflow-x: clip');
    expect(LANDING_STYLES).toContain('.landing-shell .landing-bg-stage');
    expect(LANDING_STYLES).toContain('--svc-tint');
  });

  it('places the timed-services section between the hero and category rail instead of the homepage ticker', () => {
    const home = fs.readFileSync(path.resolve(__dirname, '../src/pages/public/Home.tsx'), 'utf8');
    expect(home.indexOf('<LandingHero />')).toBeLessThan(home.indexOf('<TimedServicesSection />'));
    expect(home.indexOf('<TimedServicesSection />')).toBeLessThan(home.indexOf('<LandingCategoryRail />'));
    expect(home).not.toContain('<LandingTicker />');
    const section = fs.readFileSync(path.resolve(__dirname, '../src/components/landing/TimedServicesSection.tsx'), 'utf8');
    expect(section).toContain('/api/public/timed-services');
    expect(section).toContain('<h2 className="timed-section-title">مهلت‌های مهم</h2>');
    expect(section).toContain('function CountdownDial');
    expect(section).toContain('now < start ? \'scheduled\' : now >= end ? \'ended\' : \'active\'');
    expect(section).toContain('timed-dial-kicker');
    expect(section).toContain('timed-dial-image');
    expect(section).toContain('روز و ${hm} ${scheduled ? \'تا شروع\' : \'مانده\'}');
    expect(section).toContain('timeZone: \'Asia/Tehran\'');
    expect(section).toContain('card.isTestData');
    const timedStyles = fs.readFileSync(path.resolve(__dirname, '../src/styles/timed-services.css'), 'utf8');
    // The responsive grid fills the available measure and wraps below the
    // minimum readable card width instead of clipping a horizontal rail.
    expect(timedStyles).toContain('.timed-services-grid');
    expect(timedStyles).toContain('display: grid;');
    expect(timedStyles).toContain('grid-template-columns: repeat(auto-fit, minmax(');
    expect(timedStyles).toContain('calc((100% - 4 * var(--timed-gap)) / 5)');
    expect(timedStyles).not.toContain('flex-flow: row nowrap');
    expect(timedStyles).not.toContain('scroll-snap-type: inline mandatory');
    expect(timedStyles).toContain('conic-gradient(from -90deg, var(--timed-accent)');
    expect(timedStyles).toContain('.timed-dial-kicker');
    expect(timedStyles).toContain('font-size: .62rem; font-weight: 800;');
    expect(timedStyles).not.toContain('.timed-card-backdrop');
    expect(timedStyles).toContain('[data-theme=\"dark\"] .timed-service-card');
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

  it('opens the landing login action in a phone-first OTP dialog', async () => {
    const { container } = render(
      <ThemeProvider><AuthProvider><SiteProvider><ToastProvider><MemoryRouter initialEntries={['/']}><Routes>
        <Route path="/" element={<HomePage />} /><Route path="/login" element={<LoginPage />} />
      </Routes></MemoryRouter></ToastProvider></SiteProvider></AuthProvider></ThemeProvider>,
    );
    await screen.findByRole('heading', { level: 1 });
    const loginTrigger = container.querySelector('header button[aria-label="ورود"]') as HTMLButtonElement;
    expect(loginTrigger).toBeTruthy();

    fireEvent.click(loginTrigger);
    const dialog = await screen.findByRole('dialog', { name: 'ورود و ثبت‌نام' });
    expect(screen.getByLabelText(/شماره موبایل/)).toBeTruthy();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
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
