import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { formatDuration, SiteContext, SiteProvider } from '../src/lib/site';
import { ToastProvider } from '../src/components/ui';
import { PublicLayout } from '../src/components/public-layout';
import { AppShell } from '../src/components/shell';

import { HomePage } from '../src/pages/public/Home';
import { ContactPage } from '../src/pages/public/Contact';
import { ServicesPage, ServiceDetailPage } from '../src/pages/public/Services';
import { LoginPage, StaffLoginPage, RegisterPage, LegalPage, AssistantPage } from '../src/pages/public/Auth';
import { NotFoundPage } from '../src/pages/public/Auth';
import { fetchMock, setAuthUser } from './setup';
import { InviteLanding } from '../src/pages/customer/Referrals';

function renderAt(path: string, element: React.ReactElement) {
  return render(
    <AuthProvider>
      <SiteProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>
        </ToastProvider>
      </SiteProvider>
    </AuthProvider>,
  );
}

describe('duration formatter', () => {
  it('formats minute-, hour-, and day-precision estimates through the shared site helper', () => {
    expect(formatDuration(30)).toBe('۳۰ دقیقه');
    expect(formatDuration(120)).toBe('۲ ساعت');
    expect(formatDuration(1440)).toBe('۱ روز');
    expect(formatDuration(240)).toBe('۴ ساعت');
    expect(formatDuration(undefined, 2)).toBe('۲ روز');
    expect(formatDuration(0, 2)).toBe('۲ روز');
  });
});

describe('public pages render', () => {
  it('renders the landing page with site name and service catalogue', async () => {
    renderAt('/', <HomePage />);
    await waitFor(() => expect(screen.getAllByText(/دفتر پیشخوان/).length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getAllByText('سابقه بیمه تأمین اجتماعی').length).toBeGreaterThan(0));
    // «ثبت درخواست خدمت» for a guest passes the login door first and returns to the panel afterwards.
    const cta = screen.getByRole('link', { name: /ثبت درخواست خدمت/ });
    expect(cta.getAttribute('href')).toBe('/login?next=%2Fapp%2Fservices');
    // Floating support button is present on public pages too.
    expect(screen.getByRole('button', { name: 'پیام‌ها و پشتیبانی' })).toBeTruthy();
  });

  it('renders contact details from the digital card with chat, ticket, map, and the explicit phone', async () => {
    renderAt('/contact', <ContactPage />);
    await screen.findByRole('heading', { level: 1, name: 'تماس با ما' });
    expect(screen.getAllByText('+98 56 9101 0250').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('باهنر غربی، پلاک ۵۶').length).toBeGreaterThan(0);
    expect(screen.getByText(/برای پرسش و پیگیری/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /ورود و ثبت تیکت/ }).getAttribute('href')).toBe('/login?next=%2Fapp%2Fsupport');
    const callLinks = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="tel:"]')];
    expect(callLinks.length).toBeGreaterThan(0);
    expect(callLinks.every((link) => link.getAttribute('href') === 'tel:+985691010250')).toBe(true);
    expect(callLinks.some((link) => link.getAttribute('href')?.includes('02100000000'))).toBe(false);
    const map = screen.getByTitle('موقعیت دفتر و مسیریابی') as HTMLIFrameElement;
    expect(map.getAttribute('src')).toContain('marker=32.862765%2C59.219895');

    fireEvent.click(screen.getByRole('button', { name: 'شروع گفت‌وگو' }));
    expect(await screen.findByLabelText('پنجرهٔ گفت‌وگو')).toBeTruthy();
  });

  it('uses a theme-aware foreground for the Legal page amber warning', async () => {
    renderAt('/legal', <LegalPage />);
    const warningText = await screen.findByText(/کد ورود، رمز پویا، CVV2/);
    const warning = warningText.closest('.bg-amber-50');

    expect(warning).toBeTruthy();
    expect(warning?.className).toContain('bg-amber-50');
    expect(warning?.className).toContain('text-amber-900');
  });

  it('uses configured contact details, coordinates, and guest-chat availability', async () => {
    const settings: Record<string, string | number | boolean> = {
      'site.name': 'دفتر پیشخوان', 'site.short_name': 'دفتر پیشخوان',
      'office.name': 'دفتر آمستردام', 'office.postal_code': '1012 AB',
      'contact.phone': '+31 20 123 4567', 'contact.address': 'Damrak 1',
      'contact.city': 'Amsterdam', 'contact.province': 'Noord-Holland',
      'contact.page_title': 'تماس دفتر', 'contact.intro': 'راه‌های تماس دفتر آمستردام.',
      'contact.map_enabled': true, 'contact.map_title': 'نقشه دفتر آمستردام',
      'contact.map_latitude': 52.37, 'contact.map_longitude': 4.89, 'contact.map_zoom': 14,
      'support.guest_chat_enabled': false,
    };
    const site = {
      settings, categories: [], popularServices: [], newestServices: [],
      authMethods: { staffOtp: false, otp: true, password: false, registrationOpen: true, passwordReset: false },
      maintenance: false, assistant: { enabled: false, name: '', welcome: '', disclaimer: '' },
    };
    const setting = (key: string) => settings[key] === undefined ? '' : String(settings[key]);

    render(
      <AuthProvider>
        <SiteContext.Provider value={{ site, loading: false, reload: async () => undefined, setting }}>
          <ToastProvider><MemoryRouter initialEntries={['/contact']}><ContactPage /></MemoryRouter></ToastProvider>
        </SiteContext.Provider>
      </AuthProvider>,
    );

    await screen.findByRole('heading', { level: 1, name: 'تماس دفتر' });
    expect(screen.getAllByText('+31 20 123 4567').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Damrak 1').length).toBeGreaterThan(0);
    expect(screen.getByText(/کد پستی:/).textContent).toContain('1012 AB');
    expect(screen.getByTitle('نقشه دفتر آمستردام').getAttribute('src')).toContain('marker=52.37%2C4.89');
    expect((screen.getByRole('button', { name: 'چت مهمان موقتاً غیرفعال است' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('link', { name: /مسیریابی/ }).getAttribute('href')).toContain('mlat=52.37&mlon=4.89');
  });

  it('lists services returned by the API', async () => {
    renderAt('/services', <ServicesPage />);
    await waitFor(() => expect(screen.getByText('سابقه بیمه تأمین اجتماعی')).toBeTruthy());
    expect(screen.getByRole('heading', { name: 'خدمات پیشخوان' })).toBeTruthy();
  });

  it('keeps the request form behind login for guests on the public service page', async () => {
    renderAt('/services/insurance-history', <ServiceDetailPage />);
    await waitFor(() => expect(screen.getByText('مراحل رسیدگی')).toBeTruthy());
    expect(screen.getAllByText('کارت ملی').length).toBeGreaterThan(0);
    const loginCta = screen.getByRole('link', { name: /ورود و ثبت درخواست/ });
    expect(decodeURIComponent(loginCta.getAttribute('href') ?? '')).toBe('/login?next=/app/services/insurance-history');
    expect(screen.queryByRole('link', { name: /حساب ندارم/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ثبت نهایی درخواست' })).toBeNull();
    expect(screen.queryByLabelText(/کد ملی/)).toBeNull();
  });

  it('renders the dynamic request form inside the customer panel', async () => {
    setAuthUser({ id: 'usr_form_test', kind: 'customer', roleCode: 'customer', fullName: 'مشتری آزمون', permissions: [] });
    try {
      renderAt('/app/services/insurance-history', <ServiceDetailPage variant="app" />);
      await waitFor(() => expect(screen.getByText('کد ملی')).toBeTruthy());
      expect(screen.getByRole('button', { name: /ثبت نهایی درخواست/ })).toBeTruthy();
    } finally {
      setAuthUser(null);
    }
  });

  it('shows actionable field errors returned when a request submission fails', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    let createCalls = 0;
    setAuthUser({ id: 'usr_submit_test', kind: 'customer', roleCode: 'customer', fullName: 'مشتری آزمون', permissions: [], profileState: { complete: true } });
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      if (url.includes('/api/files/upload')) {
        const data = { id: 'file_submit_test', name: 'card.png', mime: 'image/png', documentQuality: 'passed', processing: { status: 'ready' }, savingsPercent: 0 };
        return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: true, data }), blob: async () => new Blob(), text: async () => '' } as unknown as Response;
      }
      if (url === '/api/requests') {
        createCalls += 1;
        const body = { ok: false, error: { code: 'bad_request', message: 'اطلاعات فرم کامل یا معتبر نیست.', details: [{ field: 'national_id', message: 'کد ملی الزامی است.' }] } };
        return { ok: false, status: 400, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, blob: async () => new Blob(), text: async () => JSON.stringify(body) } as unknown as Response;
      }
      return originalFetch!(input);
    });

    try {
      const { container } = renderAt('/app/services/insurance-history', <ServiceDetailPage variant="app" />);
      await screen.findByText('کد ملی');
      // Inside the panel the shell header search is also a textbox; pick the
      // service form's national-id input (rendered LTR) instead of index 0.
      const nationalId = container.querySelector('form input[dir="ltr"]');
      if (!(nationalId instanceof HTMLInputElement)) throw new Error('national-id input was not rendered');
      const fileInput = container.querySelector('input[type="file"]');
      if (!(fileInput instanceof HTMLInputElement)) throw new Error('service-document input was not rendered');
      fireEvent.change(fileInput, { target: { files: [new File(['image'], 'card.png', { type: 'image/png' })] } });
      await screen.findByText('بررسی اولیه تصویر گذشت؛ در انتظار کارشناس: card.png');
      expect(screen.getByRole('dialog', { name: 'ذخیره در مدارک پروفایل؟' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'خیر، فقط در درخواست' }));
      expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/api/documents/mine') && init?.method === 'POST')).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'ثبت نهایی درخواست' }));
      expect((await screen.findAllByText('«کد ملی» الزامی است.')).length).toBeGreaterThan(0);
      expect(createCalls).toBe(0); // client validation should explain missing input before sending

      fireEvent.change(nationalId, { target: { value: '0012345678' } });
      fireEvent.click(screen.getByRole('button', { name: 'ثبت نهایی درخواست' }));
      expect((await screen.findAllByText('کد ملی الزامی است.')).length).toBeGreaterThan(0);
      expect(createCalls).toBe(1); // server field errors are normalized from `field` to `path`
    } finally {
      fetchMock.mockImplementation(originalFetch!);
      setAuthUser(null);
    }
  });

  it('saves an uploaded service document only after explicit type selection and consent', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    let archiveCalls = 0;
    let archiveBody = '';
    setAuthUser({ id: 'usr_archive_test', kind: 'customer', roleCode: 'customer', fullName: 'مشتری آزمون', permissions: [] });
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      const respond = (data: unknown) => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: true, data }), blob: async () => new Blob(), text: async () => '' } as unknown as Response);
      if (url.includes('/api/files/upload')) return respond({ id: 'file_archive_test', name: 'card.png', mime: 'image/png', documentQuality: 'passed', processing: { status: 'ready' } });
      if (url === '/api/documents/types') return respond([{ code: 'national_card', label: 'کارت ملی' }]);
      if (url === '/api/documents/mine' && init?.method === 'POST') { archiveCalls++; archiveBody = String(init.body); return respond({ id: 'profile_doc' }); }
      return originalFetch!(input, init);
    });
    try {
      const { container } = renderAt('/app/services/insurance-history', <ServiceDetailPage variant="app" />);
      await screen.findByText('کد ملی');
      const fileInput = container.querySelector('input[type="file"]');
      if (!(fileInput instanceof HTMLInputElement)) throw new Error('service-document input was not rendered');
      fireEvent.change(fileInput, { target: { files: [new File(['image'], 'card.png', { type: 'image/png' })] } });
      const dialog = await screen.findByRole('dialog', { name: 'ذخیره در مدارک پروفایل؟' });
      expect(archiveCalls).toBe(0);
      await waitFor(() => expect(dialog.querySelector('option[value="national_card"]')).toBeTruthy());
      const select = dialog.querySelector('select');
      if (!select) throw new Error('archive type selection was not rendered');
      fireEvent.change(select, { target: { value: 'national_card' } });
      fireEvent.click(screen.getByRole('button', { name: 'ذخیره در پروفایل' }));
      await waitFor(() => expect(archiveCalls).toBe(1));
      expect(JSON.parse(archiveBody)).toMatchObject({ fileId: 'file_archive_test', docType: 'national_card' });
    } finally {
      fetchMock.mockImplementation(originalFetch!);
      setAuthUser(null);
    }
  });

  it('shows red rejection inline and clears a previously accepted replacement', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    let uploads = 0;
    setAuthUser({ id: 'usr_screen_test', kind: 'customer', roleCode: 'customer', fullName: 'مشتری آزمون', permissions: [] });
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      if (url.includes('/api/files/upload')) {
        uploads++;
        const success = uploads === 1;
        return { ok: success, status: success ? 201 : 400, headers: new Headers({ 'content-type': 'application/json' }), json: async () => success ? ({ ok: true, data: { id: 'good', name: 'good.png', mime: 'image/png', documentQuality: 'passed' } }) : ({ ok: false, error: { code: 'BAD_REQUEST', message: 'تصویر مدرک تار است.' } }), blob: async () => new Blob(), text: async () => '' } as unknown as Response;
      }
      return originalFetch!(input, init);
    });
    try {
      const { container } = renderAt('/app/services/insurance-history', <ServiceDetailPage variant="app" />);
      await screen.findByText('کد ملی');
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
      fireEvent.change(fileInput, { target: { files: [new File(['good'], 'good.png', { type: 'image/png' })] } });
      const green = await screen.findByText(/بررسی اولیه تصویر گذشت/);
      expect(green.className).toContain('text-emerald-700');
      await screen.findByRole('dialog', { name: 'ذخیره در مدارک پروفایل؟' });
      fireEvent.click(screen.getByRole('button', { name: 'خیر، فقط در درخواست' }));
      fireEvent.change(fileInput, { target: { files: [new File(['bad'], 'bad.png', { type: 'image/png' })] } });
      const red = await screen.findByText('تصویر مدرک تار است.');
      expect(red.className).toContain('text-rose-700');
      expect(screen.queryByText(/بررسی اولیه تصویر گذشت/)).toBeNull();
    } finally { fetchMock.mockImplementation(originalFetch!); setAuthUser(null); }
  });

  it('shows the minute-based quote estimate for a signed-in customer', async () => {
    setAuthUser({ id: 'usr_quote_test', kind: 'customer', roleCode: 'customer', fullName: 'مشتری آزمون', permissions: [] });
    try {
      renderAt('/app/services/insurance-history', <ServiceDetailPage variant="app" />);
      await waitFor(() => expect(screen.getByText('زمان تخمینی خدمت')).toBeTruthy());
      expect(screen.getByText('۴ ساعت')).toBeTruthy();
    } finally {
      setAuthUser(null);
    }
  });

  it('starts at the phone entry screen without an extra continue step', async () => {
    renderAt('/login', <LoginPage />);
    await screen.findByRole('heading', { name: 'ورود یا ثبت‌نام' });
    expect(screen.getByLabelText(/شماره موبایل/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'دریافت کد با پیامک' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /ادامه با شماره موبایل/ })).toBeNull();
  });

  it('opens a responsive phone-first OTP dialog from the landing login action without navigating away', async () => {
    render(
      <AuthProvider><SiteProvider><ToastProvider><MemoryRouter initialEntries={['/']}><Routes>
        <Route path="/" element={<HomePage />} /><Route path="/login" element={<LoginPage />} />
      </Routes></MemoryRouter></ToastProvider></SiteProvider></AuthProvider>,
    );
    await waitFor(() => expect(document.querySelector('header button[aria-label="ورود"]')).not.toBeNull());
    fireEvent.click(document.querySelector('header button[aria-label="ورود"]')!);
    const dialog = await screen.findByRole('dialog', { name: 'ورود و ثبت‌نام' });
    expect(screen.getByLabelText(/شماره موبایل/)).toBeTruthy();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'ورود و ثبت‌نام' })).toBeNull());
    expect(document.body.style.overflow).toBe('');
    expect(dialog.isConnected).toBe(false);
  });

  it('opens the same OTP dialog from other public-page headers', async () => {
    renderAt('/services', <PublicLayout><p>فهرست خدمات</p></PublicLayout>);
    const headerLogin = document.querySelector('header button[aria-label="ورود"]');
    expect(headerLogin).not.toBeNull();
    fireEvent.click(headerLogin!);
    const dialog = await screen.findByRole('dialog', { name: 'ورود و ثبت‌نام' });
    expect(screen.getByLabelText(/شماره موبایل/)).toBeTruthy();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });

  it('keeps the account and notification menus aligned inside narrow viewports', async () => {
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    setAuthUser({
      id: 'usr_shell_mobile', kind: 'customer', fullName: 'مشتری آزمون', mobile: '09123456789', email: null,
      username: null, nationalId: null, mobileVerified: true, status: 'active', mfaEnabled: false,
      mustChangePassword: false, roleCode: 'customer', roleName: null, permissions: [],
    });
    try {
      renderAt('/app', <AppShell variant="customer"><p>پنل مشتری</p></AppShell>);
      fireEvent.click(await screen.findByRole('button', { name: 'حساب کاربری' }));
      const accountMenu = await screen.findByRole('dialog', { name: 'حساب کاربری' });
      expect(Number.parseFloat(accountMenu.style.left)).toBeGreaterThanOrEqual(0);
      expect(accountMenu.className).toContain('max-w-[calc(100vw-1.5rem)]');
      fireEvent.click(screen.getByRole('button', { name: 'اعلان‌ها' }));
      const notificationsMenu = await screen.findByRole('dialog', { name: 'اعلان‌ها' });
      expect(Number.parseFloat(notificationsMenu.style.left)).toBeGreaterThanOrEqual(0);
      expect(notificationsMenu.className).toContain('max-w-[calc(100vw-1.5rem)]');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
      setAuthUser(null);
    }
  });

  it('does not enter a protected panel if the browser session cookie cannot be verified', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    let authMeCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      if (url.includes('/api/auth/staff/login')) {
        const data = { user: { id: 'usr_admin', kind: 'admin', fullName: 'مدیر سامانه', roleCode: 'super_admin', permissions: '*' }, token: 'test-session-token' };
        return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: true, data }), blob: async () => new Blob(), text: async () => '' } as unknown as Response;
      }
      if (url.includes('/api/auth/me')) {
        authMeCalls += 1;
        return { ok: false, status: 401, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: false, error: { code: 'unauthorized', message: 'برای دسترسی باید وارد شوید.' } }), blob: async () => new Blob(), text: async () => '' } as unknown as Response;
      }
      return originalFetch!(input);
    });

    try {
      renderAt('/login-admin', <StaffLoginPage />);
      await screen.findByLabelText(/نام کاربری یا موبایل/);
      fireEvent.change(screen.getByLabelText(/نام کاربری یا موبایل/), { target: { value: 'preview-admin' } });
      fireEvent.change(screen.getByLabelText(/رمز عبور/), { target: { value: 'example-password' } });
      fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
      await waitFor(() => expect(screen.getByText(/نشست مرورگر تأیید نشد/)).toBeTruthy());
      expect(authMeCalls).toBe(3); // initial auth check plus two post-login checks
    } finally {
      fetchMock.mockImplementation(originalFetch!);
    }
  });

  it('rechecks an uncertain login without resending credentials', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    let meCalls = 0;
    let loginCalls = 0;
    let postLoginChecks = 0;
    const admin = { id: 'usr_admin', kind: 'admin', fullName: 'مدیر سامانه', roleCode: 'super_admin', permissions: '*' };
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      if (url.includes('/api/auth/staff/login')) { loginCalls++; return new Response(JSON.stringify({ ok: true, data: { user: admin } }), { status: 200, headers: { 'content-type': 'application/json' } }); }
      if (url.includes('/api/auth/me')) {
        meCalls++;
        if (loginCalls === 0) return new Response(JSON.stringify({ ok: false, error: { code: 'unauthorized', message: 'ورود لازم است' } }), { status: 401, headers: { 'content-type': 'application/json' } });
        postLoginChecks++;
        const body = postLoginChecks === 1
          ? { ok: false, error: { code: 'unauthorized', message: 'ورود لازم است' } }
          : postLoginChecks === 2
            ? { ok: false, error: { code: 'unavailable', message: 'ارتباط موقتاً قطع است' } }
            : { ok: true, data: admin };
        const status = postLoginChecks === 1 ? 401 : postLoginChecks === 2 ? 503 : 200;
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch!(input, init);
    });
    try {
      render(<AuthProvider><SiteProvider><ToastProvider><MemoryRouter initialEntries={['/login-admin']}><Routes>
        <Route path="/login-admin" element={<StaffLoginPage />} /><Route path="/admin" element={<p>پنل مدیر</p>} />
      </Routes></MemoryRouter></ToastProvider></SiteProvider></AuthProvider>);
      await screen.findByLabelText(/نام کاربری یا موبایل/);
      await waitFor(() => expect(meCalls).toBe(1));
      fireEvent.change(screen.getByLabelText(/نام کاربری یا موبایل/), { target: { value: 'preview-admin' } });
      fireEvent.change(screen.getByLabelText(/رمز عبور/), { target: { value: 'example-password' } });
      fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
      await screen.findByText(/ورود انجام شد اما تأیید نشست در مرورگر کامل نشد/);
      fireEvent.click(screen.getByRole('button', { name: /بررسی دوباره نشست/ }));
      await screen.findByText('پنل مدیر');
      expect(loginCalls).toBe(1);
    } finally { fetchMock.mockImplementation(originalFetch!); }
  });

  it('automatically verifies the complete SMS code and signs the customer in without a submit click', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    let verifyCalls = 0;
    let verifyPayload: any = null;
    let meCalls = 0;
    const customer = { id: 'usr_auto_otp', kind: 'customer', fullName: 'مشتری خودکار', roleCode: null, permissions: [], profileState: { complete: true } };
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url === '/api/auth/otp/request') return json({ ok: true, data: { sent: true, resendIn: 0, expiresIn: 120, codeLength: 6, channel: 'sms', flow: 'login' } });
      if (url === '/api/auth/otp/customer/verify') {
        verifyCalls++;
        verifyPayload = JSON.parse(String(init?.body));
        return json({ ok: true, data: { flow: 'login', requiresApproval: false } });
      }
      if (url.includes('/api/auth/me')) {
        meCalls++;
        return meCalls === 1
          ? json({ ok: false, error: { code: 'unauthorized', message: 'ابتدا وارد شوید.' } }, 401)
          : json({ ok: true, data: customer });
      }
      return originalFetch!(input, init);
    });

    try {
      render(<AuthProvider><SiteProvider><ToastProvider><MemoryRouter initialEntries={['/login']}><Routes>
        <Route path="/login" element={<LoginPage />} /><Route path="/app" element={<p>پنل مشتری</p>} />
      </Routes></MemoryRouter></ToastProvider></SiteProvider></AuthProvider>);
      await screen.findByRole('heading', { name: 'ورود یا ثبت‌نام' });
      fireEvent.change(screen.getByLabelText(/شماره موبایل/), { target: { value: '09123456789' } });
      fireEvent.click(screen.getByRole('button', { name: 'دریافت کد با پیامک' }));
      fireEvent.change(await screen.findByLabelText('کد تأیید'), { target: { value: '۱۲۳۴۵۶' } });
      await screen.findByText('پنل مشتری');
      expect(verifyCalls).toBe(1);
      expect(verifyPayload).toMatchObject({ mobile: '09123456789', code: '123456' });
    } finally {
      fetchMock.mockImplementation(originalFetch!);
    }
  });

  it('does not resubmit OTP registration when session verification needs a retry', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    let completions = 0;
    let checks = 0;
    let completionPayload: any = null;
    const customer = { id: 'usr_customer', kind: 'customer', fullName: 'مشتری آزمون', roleCode: null, permissions: [], profileState: { complete: false } };
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url === '/api/auth/otp/request') return json({ ok: true, data: { sent: true, debugCode: '123456', resendIn: 0, expiresIn: 120, codeLength: 6, channel: 'sms', flow: 'register' } });
      if (url === '/api/auth/otp/customer/verify') return json({ ok: true, data: { flow: 'register', registrationToken: 'registration-ticket-token-1234567890', expiresIn: 900 } });
      if (url === '/api/auth/otp/registration/complete') { completions++; completionPayload = JSON.parse(String(init?.body)); return json({ ok: true, data: { requiresApproval: false } }, 201); }
      if (url === '/api/public/cities') return json({ ok: true, data: [{ id: 'tehran', name: 'تهران', province: 'تهران' }] });
      if (url === '/api/auth/me') {
        checks++;
        if (checks <= 2) return json({ ok: false, error: { code: 'unauthorized', message: 'ورود لازم است' } }, 401);
        if (checks === 3) return json({ ok: false, error: { code: 'unavailable', message: 'خطای موقت' } }, 503);
        return json({ ok: true, data: customer });
      }
      return originalFetch!(input, init);
    });
    try {
      render(<AuthProvider><SiteProvider><ToastProvider><MemoryRouter initialEntries={['/register']}><Routes>
        <Route path="/register" element={<RegisterPage />} /><Route path="/app/profile" element={<p>پروفایل مشتری</p>} />
      </Routes></MemoryRouter></ToastProvider></SiteProvider></AuthProvider>);
      await screen.findByRole('heading', { name: 'ورود یا ثبت‌نام' });
      fireEvent.change(screen.getByLabelText(/شماره موبایل/), { target: { value: '09123456789' } });
      fireEvent.click(screen.getByRole('button', { name: 'دریافت کد با پیامک' }));
      await screen.findByLabelText('کد تأیید');
      expect(screen.getByRole('button', { name: 'تماس صوتی' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'ارسال مجدد پیامک' })).toBeTruthy();
      fireEvent.change(screen.getByLabelText('کد تأیید'), { target: { value: '123456' } });
      await screen.findByRole('heading', { name: 'تکمیل اطلاعات حساب' });
      await waitFor(() => expect((screen.getByLabelText(/استان محل سکونت/) as HTMLSelectElement).options.length).toBeGreaterThan(1));
      fireEvent.change(screen.getByLabelText(/نام و نام خانوادگی/), { target: { value: 'مشتری آزمون' } });
      fireEvent.change(screen.getByLabelText(/استان محل سکونت/), { target: { value: 'تهران' } });
      fireEvent.change(screen.getByLabelText(/شهر محل سکونت/), { target: { value: 'tehran' } });
      await waitFor(() => expect(checks).toBe(1));
      fireEvent.click(screen.getByRole('button', { name: 'ساخت حساب و ادامه' }));
      await screen.findByText(/نشست مرورگر تأیید نشد/);
      expect(completions).toBe(1);
      expect(completionPayload).toMatchObject({ fullName: 'مشتری آزمون', cityId: 'tehran' });
      fireEvent.click(screen.getByRole('button', { name: 'بررسی نشست و ادامه' }));
      await screen.findByText('پروفایل مشتری');
      expect(completions).toBe(1);
    } finally { fetchMock.mockImplementation(originalFetch!); }
  });

  it('routes legacy registration links into the same phone-first customer flow', async () => {
    renderAt('/register', <RegisterPage />);
    await screen.findByRole('heading', { name: 'ورود یا ثبت‌نام' });
    expect(screen.getByLabelText(/شماره موبایل/)).toBeTruthy();
    expect(screen.queryByLabelText(/رمز عبور/)).toBeNull();
  });

  it('carries the code from the invitation page into the registration form', async () => {
    const token = 'abcdefghijklmnopqrstuvwxyz123456';
    sessionStorage.removeItem('pishkan.referral');
    try {
      render(<AuthProvider><SiteProvider><ToastProvider><MemoryRouter initialEntries={[`/invite/${token}`]}><Routes>
        <Route path="/invite/:token" element={<InviteLanding />} />
        <Route path="/register" element={<RegisterPage />} />
      </Routes></MemoryRouter></ToastProvider></SiteProvider></AuthProvider>);
      const open = await screen.findByRole('link', {name:'باز کردن اپ اندروید'});
      expect(open.getAttribute('href')).toContain(`pishkan://invite?ref=${token}`);
      fireEvent.click(screen.getByRole('link',{name:'ثبت‌نام در وب'}));
      await screen.findByRole('heading', { name: 'ورود یا ثبت‌نام' });
      await waitFor(() => expect(sessionStorage.getItem('pishkan.referral')).toBe(token));
    } finally { sessionStorage.removeItem('pishkan.referral'); }
  });

  it('carries an invitation into OTP signup and clears it only after the server accepts it', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    const token = 'abcdefghijklmnopqrstuvwxyz123456';
    let payload: any = null;
    sessionStorage.setItem('pishkan.referral', token);
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url === '/api/auth/otp/request') return json({ ok: true, data: { sent: true, debugCode: '123456', resendIn: 0, expiresIn: 120, codeLength: 6, channel: 'sms', flow: 'register' } });
      if (url === '/api/auth/otp/customer/verify') return json({ ok: true, data: { flow: 'register', registrationToken: 'registration-ticket-token-1234567890', expiresIn: 900 } });
      if (url === '/api/auth/otp/registration/complete') {
        payload = JSON.parse(String(init?.body));
        return json({ ok: true, data: { requiresApproval: true } }, 201);
      }
      if (url === '/api/public/cities') return json({ ok: true, data: [{ id: 'tehran', name: 'تهران', province: 'تهران' }] });
      return originalFetch!(input, init);
    });
    try {
      renderAt('/register', <RegisterPage />);
      await screen.findByRole('heading', { name: 'ورود یا ثبت‌نام' });
      fireEvent.change(screen.getByLabelText(/شماره موبایل/), { target: { value: '09123456789' } });
      fireEvent.click(screen.getByRole('button', { name: 'دریافت کد با پیامک' }));
      fireEvent.change(await screen.findByLabelText('کد تأیید'), { target: { value: '123456' } });
      await screen.findByRole('heading', { name: 'تکمیل اطلاعات حساب' });
      await waitFor(() => expect((screen.getByLabelText(/استان محل سکونت/) as HTMLSelectElement).options.length).toBeGreaterThan(1));
      expect((screen.getByLabelText('کد دعوت (اختیاری)') as HTMLInputElement).value).toBe(token);
      fireEvent.change(screen.getByLabelText(/نام و نام خانوادگی/), { target: { value: 'کاربر آزمون' } });
      fireEvent.change(screen.getByLabelText(/استان محل سکونت/), { target: { value: 'تهران' } });
      fireEvent.change(screen.getByLabelText(/شهر محل سکونت/), { target: { value: 'tehran' } });
      fireEvent.click(screen.getByRole('button', { name: 'ساخت حساب و ادامه' }));
      await screen.findByRole('heading', { name: 'درخواست ثبت‌نام ارسال شد' });
      expect(payload).toMatchObject({ fullName: 'کاربر آزمون', cityId: 'tehran', referralCode: token });
      expect(sessionStorage.getItem('pishkan.referral')).toBeNull();
    } finally { sessionStorage.removeItem('pishkan.referral'); fetchMock.mockImplementation(originalFetch!); }
  });

  it('renders the assistant conversation shell', async () => {
    renderAt('/assistant', <AssistantPage />);
    await waitFor(() => expect(screen.getByPlaceholderText('سؤال خود را بنویسید…')).toBeTruthy());
  });

  it('shows the precise minute-based estimate on assistant suggestions', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      if (url.includes('/api/assistant/chat')) {
        const data = {
          reply: 'این خدمت برای شما مناسب است.',
          suggestions: [{ id: 'svc_duration', slug: 'duration', title: 'خدمت زمان‌دار', summary: 'آزمون زمان دقیق', estimatedMinutes: 240, estimatedDays: 1 }],
          followUpQuestions: [],
        };
        return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: true, data }), blob: async () => new Blob(), text: async () => '' } as unknown as Response;
      }
      return originalFetch!(input);
    });
    try {
      renderAt('/assistant', <AssistantPage />);
      fireEvent.change(await screen.findByLabelText('پیام'), { target: { value: 'خدمت زمان‌دار' } });
      fireEvent.click(screen.getByRole('button', { name: 'ارسال' }));
      await screen.findByText('زمان تخمینی: ۴ ساعت');
    } finally {
      fetchMock.mockImplementation(originalFetch!);
    }
  });

  it('renders the complete legal and privacy center with navigable sections', async () => {
    renderAt('/legal', <LegalPage />);
    await screen.findByRole('heading', { level: 1, name: 'شرایط استفاده و حریم خصوصی' });
    expect(screen.getByRole('heading', { level: 2, name: 'شرایط استفاده' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'سیاست حریم خصوصی' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'پرسش‌های متداول' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'فهرست این سند' })).toBeTruthy();
    expect(document.body.textContent).toContain('آخرین به‌روزرسانی: ۲۸ آذر ۱۴۰۵');
    expect(document.body.textContent).not.toContain('${brandName}');
    expect(screen.getByRole('heading', { level: 2, name: 'برای پیگیری، با دفتر در تماس باشید' })).toBeTruthy();
    expect(screen.getByText(/اطلاعات پرونده:/)).toBeTruthy();
    expect(screen.getAllByText(/کد ورود، رمز پویا، CVV2/).length).toBeGreaterThan(0);
    expect(screen.queryByText('متن شرایط استفاده در حال آماده‌سازی است.')).toBeNull();
  });

  it('uses administrator-provided full legal text and revision date instead of the built-in copy', async () => {
    const originalFetch = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
      if (url === '/api/settings/legal') {
        const data = {
          terms: 'شرایط ویرایش‌شدهٔ دفتر\n\nاین بند به‌صورت کامل از مدیریت آمده است.',
          privacy: 'سیاست حریم خصوصی ویرایش‌شده',
          officeName: 'دفتر آزمون',
          supportPhone: '+98 56 9101 0250',
          lastUpdated: '۱۴۰۵/۰۹/۲۸',
        };
        return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: true, data }), blob: async () => new Blob(), text: async () => '' } as unknown as Response;
      }
      return originalFetch!(input, init);
    });
    try {
      renderAt('/legal', <LegalPage />);
      expect(await screen.findByText('شرایط ویرایش‌شدهٔ دفتر')).toBeTruthy();
      expect(screen.getByText('این بند به‌صورت کامل از مدیریت آمده است.')).toBeTruthy();
      expect(screen.getByText('سیاست حریم خصوصی ویرایش‌شده')).toBeTruthy();
      expect(document.body.textContent).toContain('آخرین به‌روزرسانی: ۱۴۰۵/۰۹/۲۸');
      expect(screen.queryByText('۱. دامنه و پذیرش شرایط')).toBeNull();
    } finally {
      fetchMock.mockImplementation(originalFetch!);
    }
  });

  it('renders a 404 page for unknown routes', async () => {
    renderAt('/nope', <NotFoundPage />);
    await waitFor(() => expect(screen.getByText('صفحه مورد نظر یافت نشد')).toBeTruthy());
  });
});
