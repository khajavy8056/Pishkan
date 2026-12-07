/**
 * Admin slider editor tests.
 *
 * The editor is the difference between "there is a slider" and "the office can
 * manage the slider". These tests drive it the way an admin would — click add,
 * reorder, delete, edit a button — and assert the JSON that ends up in the
 * settings draft. That JSON is the single contract between this panel and the
 * public hero, so asserting it directly is stronger than asserting on markup.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { SiteProvider } from '../src/lib/site';
import { ToastProvider } from '../src/components/ui';
import { LandingSliderPanel } from '../src/pages/admin/LandingSliderPanel';
import { fetchMock, json } from './setup';

/* --------------------------------- harness -------------------------------- */

/**
 * Controlled wrapper: the panel is a *controlled* component (it never keeps its
 * own copy of the slides), so the test supplies the state exactly like
 * `SettingsCenter` does, and exposes the latest JSON through a ref-like spy.
 */
function Harness({ initial, onEach }: { initial: string; onEach: (raw: string) => void }) {
  const [raw, setRaw] = useState(initial);
  return (
    <AuthProvider>
      <SiteProvider>
        <MemoryRouter>
          <LandingSliderPanel
            raw={raw}
            notify={() => undefined}
            onChange={(next) => { setRaw(next); onEach(next); }}
          />
        </MemoryRouter>
      </SiteProvider>
    </AuthProvider>
  );
}

const twoSlides = JSON.stringify([
  { id: 'welcome', enabled: true, image: '', title: 'خوش آمدید', text: '', imageAlt: '', phone: false, buttons: [] },
  {
    id: 'android-app', enabled: true, image: '', title: 'اپلیکیشن', text: '', imageAlt: '', phone: true,
    buttons: [
      { label: 'دانلود مستقیم', link: '', style: 'primary', source: 'app_android_url' },
      { label: 'کافه‌بازار', link: '', style: 'ghost', source: 'app_bazaar_url' },
    ],
  },
]);

function mount(initial = twoSlides, onEach: (raw: string) => void = () => undefined) {
  return render(
    <ToastProvider>
      <Harness initial={initial} onEach={onEach} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: any) => {
    const url = String(typeof input === 'string' ? input : input?.url ?? input);
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    if (path.startsWith('/api/auth/me')) return json(null, 401);
    if (path.startsWith('/api/public/bootstrap')) {
      return json({
        version: 'test',
        settings: { 'site.name': 'دفتر', 'landing.app_android_url': 'https://example.ir/app.apk' },
        categories: [], popularServices: [], newestServices: [],
        authMethods: { otp: true, password: true, registrationOpen: true, passwordReset: true },
        maintenance: false,
        assistant: { enabled: false, name: '', welcome: '', disclaimer: '' },
      });
    }
    return json(null, 200);
  });
  // The delete path asks for confirmation; jsdom has no dialog.
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); });

/* ---------------------------------- tests --------------------------------- */

describe('slider editor', () => {
  it('lists the configured slides with their enabled state', () => {
    mount();
    expect(screen.getByText('خوش آمدید')).toBeTruthy();
    expect(screen.getByText('اپلیکیشن')).toBeTruthy();
  });

  it('adds a slide and appends it to the configuration', () => {
    let latest = '';
    mount(twoSlides, (raw) => { latest = raw; });
    fireEvent.click(screen.getByRole('button', { name: /افزودن اسلاید/ }));
    const parsed = JSON.parse(latest);
    expect(parsed).toHaveLength(3);
    expect(parsed[2].title).toBe('اسلاید جدید');
    expect(parsed[2].enabled).toBe(true);
  });

  it('deletes a slide, leaving the others untouched', () => {
    let latest = '';
    mount(twoSlides, (raw) => { latest = raw; });
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'حذف اسلاید' }));
    const parsed = JSON.parse(latest);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe('android-app');
  });

  it('does not delete when the confirmation is dismissed', () => {
    (window.confirm as any).mockReturnValue(false);
    let latest = '';
    mount(twoSlides, (raw) => { latest = raw; });
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'حذف اسلاید' }));
    expect(latest).toBe('');
  });

  it('reorders slides, because list order is display order', () => {
    let latest = '';
    mount(twoSlides, (raw) => { latest = raw; });
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'جابه‌جایی به بالا' }));
    const parsed = JSON.parse(latest);
    expect(parsed.map((slide: any) => slide.id)).toEqual(['android-app', 'welcome']);
  });

  it('disables the first slide without removing it', () => {
    let latest = '';
    mount(twoSlides, (raw) => { latest = raw; });
    const rows = screen.getAllByRole('listitem');
    // The switch is `role="switch"`, not a plain button — asserting the actual
    // role keeps the test honest about what an admin can operate.
    fireEvent.click(within(rows[0]).getByRole('switch', { name: /نمایش این اسلاید/ }));
    const parsed = JSON.parse(latest);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].enabled).toBe(false);
  });

  it('flags a button whose store link is still empty', () => {
    mount();
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[1]).getByRole('button', { expanded: false }));
    // The Bazaar button has no settings value in this fixture, so the panel
    // must say so rather than showing a button that silently goes nowhere.
    // Both buttons are unwired in this slide, hence getAllByText.
    expect(screen.getAllByText(/این دکمه در سایت غیرفعال/).length).toBe(2);
  });

  it('shows the resolved link for a button wired to a filled setting', async () => {
    mount();
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[1]).getByRole('button', { expanded: false }));
    // Settings arrive from /api/public/bootstrap, so the resolved URL only
    // appears once that settles — waiting is the real behaviour, not a
    // test artefact: the panel previews exactly what the hero will render.
    await waitFor(() => expect(screen.getByText('https://example.ir/app.apk')).toBeTruthy());
  });

  it('edits a button label', () => {
    let latest = '';
    mount(twoSlides, (raw) => { latest = raw; });
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[1]).getByRole('button', { expanded: false }));
    const labelInputs = screen.getAllByLabelText('متن دکمه');
    fireEvent.change(labelInputs[0], { target: { value: 'دریافت APK' } });
    expect(JSON.parse(latest)[1].buttons[0].label).toBe('دریافت APK');
  });

  it('renders an empty state when no slide exists', () => {
    mount('[]');
    expect(screen.getByText(/اسلایدی تعریف نشده است/)).toBeTruthy();
  });
});
