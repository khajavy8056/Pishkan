/**
 * Hero slider tests.
 *
 * These deliberately assert *behaviour that would break if the implementation
 * regressed*, not incidental markup: the disabled-until-linked store buttons,
 * the autoplay pause rules, the reduced-motion opt-out, the "no slides → old
 * hero" fallback, and the shared parse/resolve contract that the admin editor
 * and the public hero both depend on.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { SiteProvider } from '../src/lib/site';
import { ToastProvider } from '../src/components/ui';
import { HomePage } from '../src/pages/public/Home';
import { HeroSlider } from '../src/components/landing-hero-slider';
import {
  newSlideId, parseSlides, resolveButtonLink, resolveSlides, sliderInterval, visibleSlides,
} from '../src/lib/hero-slides';
import { fetchMock, json } from './setup';

/* --------------------------------- fixtures -------------------------------- */

const slide = (overrides: Record<string, unknown> = {}) => ({
  id: 'a',
  enabled: true,
  image: '/uploads/public/a.jpg',
  title: 'عنوان اسلاید',
  text: 'توضیح',
  imageAlt: 'تصویر',
  phone: false,
  buttons: [],
  ...overrides,
});

/** Bootstrap settings with the slider configured exactly as the API ships it. */
function settings(extra: Record<string, string | number | boolean> = {}) {
  return {
    'site.name': 'دفتر پیشخوان دولت',
    'site.tagline': 'خدمات دولتی، سریع و شفاف',
    'landing.hero_title': '',
    'landing.slider_enabled': true,
    'landing.slider_interval': 6,
    'landing.hero_image_url': '/images/hero-building.jpg',
    ...extra,
  };
}

function installBootstrap(overrides: Record<string, string | number | boolean> = {}) {
  fetchMock.mockImplementation(async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input?.url ?? input);
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    if (path.startsWith('/api/auth/me')) return json(null, 401);
    if (path.startsWith('/api/public/bootstrap')) {
      return json({
        version: 'test',
        settings: settings(overrides),
        categories: [],
        popularServices: [],
        newestServices: [],
        authMethods: { otp: true, password: true, registrationOpen: true, passwordReset: true },
        maintenance: false,
        assistant: { enabled: false, name: '', welcome: '', disclaimer: '' },
      });
    }
    if (path.startsWith('/api/public/services/search')) return json([]);
    return json(null, 200);
  });
}

function renderHome() {
  return render(
    <AuthProvider>
      <SiteProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/']}>
            <HomePage />
          </MemoryRouter>
        </ToastProvider>
      </SiteProvider>
    </AuthProvider>,
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  installBootstrap();
});
afterEach(() => { vi.useRealTimers(); });

/* ------------------------------ config parsing ----------------------------- */

describe('slide configuration', () => {
  it('parses the shipped default JSON into two usable slides', () => {
    const raw = JSON.stringify([
      slide({ id: 'welcome', image: '', text: 'متن' }),
      slide({ id: 'android-app', phone: true, image: '' }),
    ]);
    const parsed = parseSlides(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[1].phone).toBe(true);
    expect(visibleSlides(parsed)).toHaveLength(2);
  });

  it('drops broken entries instead of blanking the whole hero', () => {
    const raw = JSON.stringify([slide(), null, 'nonsense', { image: '' }]);
    const parsed = parseSlides(raw);
    expect(parsed).toHaveLength(2);
  });

  it('survives malformed JSON without throwing', () => {
    expect(parseSlides('{not json')).toEqual([]);
    expect(parseSlides('')).toEqual([]);
  });

  it('hides disabled slides but keeps them in the configuration', () => {
    const parsed = parseSlides(JSON.stringify([slide(), slide({ id: 'b', enabled: false })]));
    expect(parsed).toHaveLength(2);
    expect(visibleSlides(parsed)).toHaveLength(1);
  });

  it('treats a slide with an image but no text as visible', () => {
    const parsed = parseSlides(JSON.stringify([slide({ title: '', text: '' })]));
    expect(visibleSlides(parsed)).toHaveLength(1);
  });

  it('clamps the interval into the supported range', () => {
    expect(sliderInterval('6')).toBe(6);
    expect(sliderInterval('1')).toBe(3);
    expect(sliderInterval('999')).toBe(30);
    expect(sliderInterval('')).toBe(6);
  });

  it('resolves a button link from its settings source, falling back to the literal link', () => {
    const setting = (key: string) => (key === 'landing.app_bazaar_url' ? 'https://cafebazaar.ir/app/x' : '');
    expect(resolveButtonLink({ label: 'بازار', link: '', source: 'app_bazaar_url' }, setting))
      .toBe('https://cafebazaar.ir/app/x');
    // Empty setting → literal link is the fallback.
    expect(resolveButtonLink({ label: 'مایکت', link: 'https://myket.ir/x', source: 'app_myket_url' }, setting))
      .toBe('https://myket.ir/x');
    // Neither → empty, so the hero renders it disabled.
    expect(resolveButtonLink({ label: 'مایکت', link: '', source: 'app_myket_url' }, setting)).toBe('');
  });

  it('produces unique ids for new slides', () => {
    expect(newSlideId()).not.toBe(newSlideId());
  });
});

/* -------------------------------- rendering -------------------------------- */

describe('hero slider', () => {
  it('renders the fallback photograph when the slider is switched off', async () => {
    installBootstrap({ 'landing.slider_enabled': false });
    renderHome();
    await waitFor(() => expect(screen.getByAltText(/ساختمان/)).toBeTruthy());
    expect(screen.queryByRole('region', { name: 'معرفی سامانه' })).toBeNull();
  });

  it('renders the fallback photograph when no usable slide is configured', async () => {
    installBootstrap({ 'landing.slider_slides': '[]' });
    renderHome();
    await waitFor(() => expect(screen.getByAltText(/ساختمان/)).toBeTruthy());
    expect(screen.queryByRole('region', { name: 'معرفی سامانه' })).toBeNull();
  });

  it('renders the configured slides with dots and announces the active one', () => {
    render(
      <AuthProvider>
        <SiteProvider>
          <MemoryRouter>
            <HeroSlider
              slides={[
                { id: 'a', image: '/a.jpg', imageAlt: 'اول', title: 'اولین' },
                { id: 'b', image: '/b.jpg', imageAlt: 'دوم', title: 'دومین' },
              ]}
              fallbackImage="/hero.jpg"
              fallbackAlt="پیش‌فرض"
              intervalSeconds={6}
              reducedMotion
            />
          </MemoryRouter>
        </SiteProvider>
      </AuthProvider>,
    );
    expect(screen.getByRole('region', { name: 'معرفی سامانه' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /رفتن به اسلاید/ })).toHaveLength(2);
    expect(screen.getByText('اسلاید ۱ از ۲')).toBeTruthy();
  });

  it('moves to the next slide when its dot is clicked', () => {
    render(
      <AuthProvider>
        <SiteProvider>
          <MemoryRouter>
            <HeroSlider
              slides={[
                { id: 'a', image: '/a.jpg', title: 'اولین' },
                { id: 'b', image: '/b.jpg', title: 'دومین' },
              ]}
              fallbackImage="/hero.jpg"
              fallbackAlt="پیش‌فرض"
              intervalSeconds={6}
              reducedMotion
            />
          </MemoryRouter>
        </SiteProvider>
      </AuthProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'رفتن به اسلاید ۲' }));
    expect(screen.getByText('اسلاید ۲ از ۲')).toBeTruthy();
  });

  it('renders a link-less button as disabled rather than as a dead anchor', () => {
    render(
      <AuthProvider>
        <SiteProvider>
          <MemoryRouter>
            <HeroSlider
              slides={[{
                id: 'app', phone: true, title: 'اپلیکیشن',
                buttons: [{ label: 'کافه‌بازار', link: '', style: 'ghost' }],
              }]}
              fallbackImage="/hero.jpg"
              fallbackAlt="پیش‌فرض"
              intervalSeconds={6}
              reducedMotion
            />
          </MemoryRouter>
        </SiteProvider>
      </AuthProvider>,
    );
    const button = screen.getByText('کافه‌بازار');
    expect(button.tagName).toBe('SPAN');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('link', { name: 'کافه‌بازار' })).toBeNull();
  });

  it('renders a resolved external link as a real anchor', () => {
    render(
      <AuthProvider>
        <SiteProvider>
          <MemoryRouter>
            <HeroSlider
              slides={[{
                id: 'app', phone: true, title: 'اپلیکیشن',
                buttons: [{ label: 'کافه‌بازار', link: 'https://cafebazaar.ir/app/x' }],
              }]}
              fallbackImage="/hero.jpg"
              fallbackAlt="پیش‌فرض"
              intervalSeconds={6}
              reducedMotion
            />
          </MemoryRouter>
        </SiteProvider>
      </AuthProvider>,
    );
    const link = screen.getByRole('link', { name: 'کافه‌بازار' });
    expect(link.getAttribute('href')).toBe('https://cafebazaar.ir/app/x');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('sends guests through the login door for panel links, keeping the destination', () => {
    render(
      <AuthProvider>
        <SiteProvider>
          <MemoryRouter>
            <HeroSlider
              slides={[{ id: 'a', image: '/a.jpg', buttons: [{ label: 'ثبت درخواست', link: '/app/services' }] }]}
              fallbackImage="/hero.jpg"
              fallbackAlt="پیش‌فرض"
              intervalSeconds={6}
              reducedMotion
            />
          </MemoryRouter>
        </SiteProvider>
      </AuthProvider>,
    );
    const link = screen.getByRole('link', { name: 'ثبت درخواست' });
    expect(link.getAttribute('href')).toBe(`/login?next=${encodeURIComponent('/app/services')}`);
  });
});

/* --------------------------------- autoplay -------------------------------- */

describe('autoplay', () => {
  // Three slides, not two, on purpose. With two slides any *even* number of
  // advances lands back on slide 1, so a test that advances 20000ms and then
  // asserts "still slide 1" passes even when autoplay is running wild. That is
  // a test that cannot fail, and these cover pause rules — exactly the place
  // where a silent regression is expensive.
  const slides = [
    { id: 'a', image: '/a.jpg', title: 'اولین' },
    { id: 'b', image: '/b.jpg', title: 'دومین' },
    { id: 'c', image: '/c.jpg', title: 'سومین' },
  ];

  const mount = (reducedMotion: boolean) => render(
    <AuthProvider>
      <SiteProvider>
        <MemoryRouter>
          <HeroSlider
            slides={slides}
            fallbackImage="/hero.jpg"
            fallbackAlt="پیش‌فرض"
            intervalSeconds={3}
            reducedMotion={reducedMotion}
          />
        </MemoryRouter>
      </SiteProvider>
    </AuthProvider>,
  );

  it('advances on the configured interval', () => {
    vi.useFakeTimers();
    mount(false);
    expect(screen.getByText('اسلاید ۱ از ۳')).toBeTruthy();
    // The advance is a React state update fired by a timer, so it has to be
    // flushed through act() before the DOM reflects it.
    act(() => { vi.advanceTimersByTime(3100); });
    expect(screen.getByText('اسلاید ۲ از ۳')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(3100); });
    expect(screen.getByText('اسلاید ۳ از ۳')).toBeTruthy();
  });

  it('never autoplays for a visitor who prefers reduced motion', () => {
    vi.useFakeTimers();
    mount(true);
    // Advance by exactly ONE interval. Any longer window risks aliasing: at a
    // 3-second interval, 20s is six advances and six mod three is zero, so the
    // assertion would hold even with autoplay running.
    act(() => { vi.advanceTimersByTime(3100); });
    expect(screen.getByText('اسلاید ۱ از ۳')).toBeTruthy();
  });

  it('stops for good once the visitor takes control', () => {
    vi.useFakeTimers();
    mount(false);
    fireEvent.click(screen.getByRole('button', { name: 'رفتن به اسلاید ۲' }));
    // Three advances would land on slide 2 of 3 again; assert the neighbour
    // step instead so a resumed autoplay cannot hide behind parity.
    act(() => { vi.advanceTimersByTime(3100); });
    // Manual interaction disables autoplay for good rather than resuming a
    // moment later and yanking the slide out from under the visitor.
    expect(screen.getByText('اسلاید ۲ از ۳')).toBeTruthy();
  });

  it('pauses while the pointer is over the slider and resumes after', () => {
    vi.useFakeTimers();
    mount(false);
    const region = screen.getByRole('region', { name: 'معرفی سامانه' });
    fireEvent.mouseEnter(region);
    // One interval, not three: three advances on three slides is a full lap and
    // would look identical to a paused slider.
    act(() => { vi.advanceTimersByTime(3100); });
    expect(screen.getByText('اسلاید ۱ از ۳')).toBeTruthy();
    fireEvent.mouseLeave(region);
    act(() => { vi.advanceTimersByTime(3100); });
    expect(screen.getByText('اسلاید ۲ از ۳')).toBeTruthy();
  });
});

/* -------------------------------- home wiring ------------------------------- */

describe('landing page hero', () => {
  it('renders the slider for the shipped default configuration', async () => {
    const raw = JSON.stringify([
      slide({ id: 'welcome', image: '', title: '', text: 'متن معرفی' }),
      slide({ id: 'android-app', image: '', phone: true, title: 'اپلیکیشن اندروید' }),
    ]);
    installBootstrap({ 'landing.slider_slides': raw });
    renderHome();
    await waitFor(() => expect(screen.getByRole('region', { name: 'معرفی سامانه' })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'رفتن به اسلاید ۲' })).toBeTruthy();
  });

  it('resolves the app slide buttons from the app settings', async () => {
    const raw = JSON.stringify([{
      id: 'app', phone: true, image: '', title: 'اپلیکیشن', enabled: true,
      buttons: [
        { label: 'دانلود مستقیم', link: '', style: 'primary', source: 'app_android_url' },
        { label: 'کافه‌بازار', link: '', style: 'ghost', source: 'app_bazaar_url' },
      ],
    }]);
    installBootstrap({
      'landing.slider_slides': raw,
      'landing.app_android_url': 'https://example.ir/app.apk',
      'landing.app_bazaar_url': 'https://cafebazaar.ir/app/x',
    });
    renderHome();
    await waitFor(() => expect(screen.getByRole('link', { name: 'دانلود مستقیم' })).toBeTruthy());
    expect(screen.getByRole('link', { name: 'دانلود مستقیم' }).getAttribute('href')).toBe('https://example.ir/app.apk');
    expect(screen.getByRole('link', { name: 'کافه‌بازار' }).getAttribute('href')).toBe('https://cafebazaar.ir/app/x');
  });

  it('keeps the copy column intact — the slider is only the visual', async () => {
    installBootstrap({
      'landing.slider_slides': JSON.stringify([slide({ image: '/a.jpg' })]),
      'landing.hero_subtitle': 'زیرعنوان آزمون',
    });
    renderHome();
    await waitFor(() => expect(screen.getByRole('region', { name: 'معرفی سامانه' })).toBeTruthy());
    expect(screen.getByText('زیرعنوان آزمون')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });
});
