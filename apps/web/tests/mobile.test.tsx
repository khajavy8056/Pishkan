import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { SiteProvider } from '../src/lib/site';
import { ToastProvider } from '../src/components/ui';
import { authUser, fetchMock, setAuthUser } from './setup';

import { PublicLayout } from '../src/components/public-layout';
import { AppShell } from '../src/components/shell';
import { MessageCenter } from '../src/pages/shared/MessageCenter';
import { StaffRequests } from '../src/pages/staff/StaffPages';

/**
 * Mobile experience guards: the public bottom dock, short panel-dock labels
 * with the active page always seated, and one-pane-at-a-time master/detail
 * behaviour in the conversation center. jsdom has no layout engine, so these
 * assert the structural hooks (classes/labels) the responsive CSS keys on.
 */

const adminUser = {
  id: 'usr_admin', kind: 'admin', fullName: 'مدیر سامانه', mobile: '09120000000', email: null,
  username: 'admin', nationalId: null, mobileVerified: true, status: 'active', mfaEnabled: false,
  mustChangePassword: false, roleCode: 'super_admin', roleName: 'مدیر کل', permissions: '*',
};

const contentUser = {
  ...adminUser, id: 'usr_content', kind: 'staff', fullName: 'مدیر محتوا', roleCode: 'content_manager',
  roleName: 'مدیر محتوا (بلاگ)',
  permissions: ['dashboard.view', 'blog.view', 'blog.create', 'blog.edit', 'blog.delete', 'blog.publish', 'blog.comments', 'blog.categories', 'blog.manage', 'messages.view'],
};

const bootstrap = {
  version: '1.0.0-test',
  settings: { 'site.name': 'تک پیشخوان', 'site.short_name': 'تک پیشخوان' },
  categories: [], popularServices: [], newestServices: [],
  authMethods: { staffOtp: false, otp: true, password: true, registrationOpen: true, passwordReset: true },
  maintenance: false,
  assistant: { enabled: false, name: '', welcome: '', disclaimer: '' },
};

const thread = {
  id: 'th_1', subject: 'پیگیری پرونده تعویض پلاک', customerName: 'مشتری نمونه',
  lastMessage: 'ممنون از راهنمایی', scope: 'general', status: 'open', queueState: 'new',
  channel: 'web', unread: 1,
};

function json(data: unknown, status = 200, meta?: unknown) {
  return {
    ok: status < 400, status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => (status < 400 ? { ok: true, data, ...(meta ? { meta } : {}) } : { ok: false, error: data }),
    blob: async () => new Blob(),
    text: async () => JSON.stringify(data),
  } as unknown as Response;
}

function installApi() {
  fetchMock.mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    if (path.startsWith('/api/auth/me')) return authUser ? json(authUser) : json({ code: 'unauthorized', message: 'وارد شوید' }, 401);
    if (path.startsWith('/api/public/bootstrap')) return json(bootstrap);
    if (path.startsWith('/api/customers/me/notifications')) return json([], 200, { unread: 0, total: 0 });
    if (path.startsWith('/api/requests/queue/eligible')) return json([]);
    if (method === 'GET' && path.startsWith('/api/requests')) return json([], 200, { total: 0, page: 1, pageSize: 15 });
    if (method === 'GET' && path.match(/^\/api\/messages\/threads\/[^/]+/)) return json({ thread: { ...thread }, messages: [] });
    if (path.startsWith('/api/messages/threads')) return json([thread], 200, { total: 1, page: 1, pageSize: 100 });
    return json({ code: 'not_found', message: 'یافت نشد' }, 404);
  });
}

function renderAt(element: React.ReactElement, route = '/') {
  return render(
    <AuthProvider>
      <SiteProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={[route]}>{element}</MemoryRouter>
        </ToastProvider>
      </SiteProvider>
    </AuthProvider>,
  );
}

const dockOf = () => screen.getByRole('navigation', { name: 'دسترسی سریع موبایل' });
/** Exact class-token check (`overflow-hidden` must not count as `hidden`). */
const hasHidden = (el: HTMLElement) => el.className.split(/\s+/).includes('hidden');

beforeEach(() => { setAuthUser(null); });
afterEach(() => { setAuthUser(null); fetchMock.mockReset(); });

describe('public mobile navigation', () => {
  it('gives guests a bottom dock with the five key destinations', async () => {
    installApi();
    renderAt(<PublicLayout><p>محتوا</p></PublicLayout>, '/');

    const dock = await waitFor(() => dockOf());
    const hrefs = within(dock).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/', '/services', '/blog', '/assistant']);
    expect(within(dock).getByText('خانه')).toBeTruthy();
    const login = within(dock).getByRole('button', { name: 'ورود' });
    fireEvent.click(login);
    expect(await screen.findByRole('dialog', { name: 'ورود و ثبت‌نام' })).toBeTruthy();
    const chat=screen.getByRole('button',{name:'پیام‌ها و پشتیبانی'});
    expect(chat.className).toContain('bottom-[calc(5rem+env(safe-area-inset-bottom))]');
    expect(chat.className).toContain('lg:bottom-6');
  });

  it('keeps Android install links compact in the public footer without changing the fixed APK URL', async () => {
    installApi();
    const { container } = renderAt(<PublicLayout><p>محتوا</p></PublicLayout>, '/');

    const buttons = await waitFor(() => {
      const items = container.querySelectorAll<HTMLElement>('footer .app-store-btn--compact');
      expect(items).toHaveLength(3);
      return items;
    });
    expect(buttons[0]?.tagName).toBe('A');
    expect(buttons[0]?.getAttribute('href')).toBe('/downloads/pishkan-android-latest.apk');
    expect(buttons[0]?.hasAttribute('download')).toBe(true);
    expect(buttons[0]?.getAttribute('target')).toBeNull();
    expect(buttons[0]?.getAttribute('aria-label')).toBe('دانلود مستقیم — فایل APK');
    expect(buttons[0]?.className).toContain('min-h-9');
    expect(buttons[0]?.textContent).toContain('APK');
  });

  it('swaps the dock login cell for «پنل من» once signed in', async () => {
    setAuthUser({ ...contentUser, kind: 'customer', roleCode: null, roleName: null, permissions: [] });
    installApi();
    renderAt(<PublicLayout><p>محتوا</p></PublicLayout>, '/blog');

    const dock = await waitFor(() => dockOf());
    await waitFor(() => expect(within(dock).getByText('پنل من')).toBeTruthy());
  });
});

describe('panel mobile dock', () => {
  it('lets app content and nested grid/flex cards shrink to the phone viewport', async () => {
    setAuthUser(adminUser);
    installApi();
    renderAt(<AppShell variant="admin"><div className="grid"><section>محتوا</section></div></AppShell>, '/admin');

    const main = await waitFor(() => document.querySelector<HTMLElement>('.app-content'));
    expect(main?.className.split(/\s+/)).toContain('min-w-0');
    const shellSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/shell.tsx'), 'utf8');
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8');
    expect(shellSource).toContain('app-shell min-h-dvh min-w-0 w-full max-w-full');
    expect(css).toContain('.app-content :where(.grid, .flex) > * { min-width: 0; }');
    expect(css).toContain('.app-content .card { min-width: 0;');
  });

  it('combines free-queue access into the requests workspace as a large-touch tab', async () => {
    setAuthUser(adminUser);
    installApi();
    renderAt(<StaffRequests variant="admin" />, '/admin/requests');

    const workTab = await screen.findByRole('tab', { name: 'همهٔ درخواست‌ها' });
    const freeTab = screen.getByRole('tab', { name: 'درخواست‌های آزاد' });
    expect(workTab.getAttribute('aria-selected')).toBe('true');
    expect(freeTab.className).toContain('min-h-11');
    fireEvent.click(freeTab);
    await waitFor(() => expect(freeTab.getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByText('درخواست آزاد در صف')).toBeTruthy();
  });

  it('mounts notification diagnostics once at the router level, not once per page shell', () => {
    const shell = fs.readFileSync(path.resolve(process.cwd(), 'src/components/shell.tsx'), 'utf8');
    const router = fs.readFileSync(path.resolve(process.cwd(), 'src/main.tsx'), 'utf8');
    expect(shell).not.toContain('<NotificationGate');
    expect(router).toContain('<PanelNotificationGate />');
  });

  it('keeps the side rail and full desktop header only when the remaining panel width is ample', () => {
    const shellSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/shell.tsx'), 'utf8');
    expect(shellSource).toContain('app-shell min-h-dvh min-w-0 w-full max-w-full xl:flex');
    expect(shellSource).toContain('xl:sticky xl:top-0 xl:h-dvh xl:translate-x-0');
    expect(shellSource).toContain('xl:hidden');
    expect(shellSource).toContain("variant === 'customer' ? 'order-3 min-w-0 flex-1 px-1 md:block' : 'xl:block'");
    expect(shellSource).toContain("variant === 'customer' ? 'order-3 md:hidden' : 'xl:hidden'");
    expect(shellSource).toContain('2xl:flex" aria-label="ساعت و تاریخ امروز"');
    expect(shellSource).toContain('<ThemeToggle className="hidden sm:flex" />');
    expect(shellSource).toContain('xl:hidden">');
  });

  it('mirrors the approved phone mock for the admin (داشبورد، درخواست‌ها، خدمات، کیف پول، منو)', async () => {
    setAuthUser(adminUser);
    installApi();
    renderAt(<AppShell variant="admin"><p>محتوا</p></AppShell>, '/admin');

    const dock = await waitFor(() => dockOf());
    const hrefs = within(dock).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/admin', '/admin/requests', '/admin/services', '/admin/wallet']);
    expect(within(dock).getByText('داشبورد')).toBeTruthy();
    expect(within(dock).getByText('خدمات')).toBeTruthy();
    expect(within(dock).getByText('کیف پول')).toBeTruthy();
    expect(within(dock).queryByText('خدمات و دسته‌ها')).toBeNull();
    expect(within(dock).getByRole('button', { name: /منو/ })).toBeTruthy();
    const sideMenu = screen.getByRole('complementary', { name: 'منوی اصلی' });
    expect(within(sideMenu).queryByRole('img', { name: 'ربات پشتیبانی هوشمند' })).toBeNull();
    expect(within(sideMenu).queryByRole('link', { name: /دستیار هوشمند/ })).toBeNull();
  });

  it('orders the admin groups and keeps dashboard and requests in the dock on other pages', async () => {
    setAuthUser(adminUser);
    installApi();
    renderAt(<AppShell variant="admin"><p>محتوا</p></AppShell>, '/admin/settings');
    const sideMenu = await screen.findByRole('complementary', { name: 'منوی اصلی' });
    await waitFor(() => expect(within(sideMenu).getByRole('link', {name:'درخواست‌ها'})).toBeTruthy());
    const nav = sideMenu.querySelector('nav')!;
    const links = within(nav).getAllByRole('link').map(a => a.getAttribute('href'));
    expect(links.slice(0, 3)).toEqual(['/admin','/admin/requests','/admin/automation']);
    expect(links).not.toContain('/admin/office');
    const groups = [...nav.querySelectorAll('.nav-group-label')].map(x => x.textContent);
    expect(groups).toEqual(['درخواست‌ها و عملیات','مشتریان و نیروی انسانی','پیام و پشتیبانی','مالی و درآمد','خدمات و محتوا','سامانه و امنیت']);
    const dockLinks = within(dockOf()).getAllByRole('link').map(a=>a.getAttribute('href'));
    expect(dockLinks.slice(0,2)).toEqual(['/admin','/admin/requests']);
    expect(dockLinks).toContain('/admin/settings');
  });

  it('starts the accountant menu with dashboard and requests, not finance', async () => {
    setAuthUser({...contentUser, roleCode:'accountant', roleName:'حسابدار', permissions:['dashboard.view','requests.view','invoices.view','reports.view']});
    installApi();
    renderAt(<AppShell variant="staff"><p>محتوا</p></AppShell>, '/staff/accounting');
    const sideMenu = await screen.findByRole('complementary', {name:'منوی اصلی'});
    await waitFor(()=>expect(within(sideMenu).getByRole('link',{name:'حسابداری دفتر'})).toBeTruthy());
    const links=within(sideMenu.querySelector('nav')!).getAllByRole('link').map(a=>a.getAttribute('href'));
    expect(links.slice(0,3)).toEqual(['/staff','/staff/requests','/staff/automation']);
    expect(within(dockOf()).getAllByRole('link').map(a=>a.getAttribute('href')).slice(0,2)).toEqual(['/staff','/staff/requests']);
  });

  it('keeps the chat above the mobile dock and respects safe areas at panel breakpoints', async () => {
    setAuthUser(adminUser); installApi();
    renderAt(<AppShell variant="admin"><p>محتوا</p></AppShell>, '/admin');
    const chat = await screen.findByRole('button', {name:'پیام‌ها و پشتیبانی'});
    expect(chat.className).toContain('bottom-[calc(5rem+env(safe-area-inset-bottom))]');
    expect(chat.className).toContain('xl:bottom-6');
    expect(chat.className).not.toContain('lg:bottom-6');
    fireEvent.click(chat);
    const panel=screen.getByRole('region',{name:'پنجرهٔ گفت‌وگو'});
    expect(panel.className).toContain('bottom-[calc(9rem+env(safe-area-inset-bottom))]');
    expect(panel.className).toContain('100dvh-10rem-env(safe-area-inset-bottom)');
  });

  it('mirrors the approved phone mock for the customer', async () => {
    setAuthUser({ ...contentUser, kind: 'customer', roleCode: null, roleName: null, permissions: [] });
    installApi();
    renderAt(<AppShell variant="customer"><p>محتوا</p></AppShell>, '/app');

    const dock = await waitFor(() => dockOf());
    const hrefs = within(dock).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/app', '/app/requests', '/app/services', '/app/wallet']);
    expect(within(dock).getByText('پیگیری')).toBeTruthy();
    expect(within(dock).getByText('کیف پول')).toBeTruthy();
    const sideMenu = screen.getByRole('complementary', { name: 'منوی اصلی' });
    expect(within(sideMenu).getByRole('link', { name: /دستیار هوشمند/ }).getAttribute('href')).toBe('/assistant');
    expect(within(sideMenu).queryByRole('img', { name: 'ربات پشتیبانی هوشمند' })).toBeNull();
  });

  it('seats the active page in the dock even when it is far down the nav (content manager → blog)', async () => {
    setAuthUser(contentUser);
    installApi();
    renderAt(<AppShell variant="staff"><p>محتوا</p></AppShell>, '/staff/blog');

    const dock = await waitFor(() => dockOf());
    const blogCell = within(dock).getByRole('link', { name: /بلاگ/ });
    expect(blogCell.getAttribute('href')).toBe('/staff/blog');
    expect(within(dock).getByText('بلاگ')).toBeTruthy();
  });
});

describe('conversation center on a phone', () => {
  it('shows one pane at a time with a working back button', async () => {
    setAuthUser(contentUser);
    installApi();
    renderAt(<MessageCenter variant="staff" />, '/staff/messages');

    const row = await screen.findByRole('button', { name: /ممنون از راهنمایی/ });
    const listCard = screen.getByPlaceholderText('جست‌وجو: نام، پیام، شماره…').closest('.card') as HTMLElement;
    const threadCard = screen.getByText('یک گفت‌وگو را انتخاب کنید.').closest('.card') as HTMLElement;

    // nothing selected: list visible, thread pane parked for lg only
    expect(hasHidden(listCard)).toBe(false);
    expect(hasHidden(threadCard)).toBe(true);
    expect(threadCard.className).toContain('lg:flex');

    fireEvent.click(row);

    await waitFor(() => expect(screen.getByRole('button', { name: 'بازگشت به فهرست گفت‌وگوها' })).toBeTruthy());
    expect(hasHidden(listCard)).toBe(true);
    expect(listCard.className).toContain('lg:block');
    expect(hasHidden(threadCard)).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست گفت‌وگوها' }));
    await waitFor(() => expect(hasHidden(listCard)).toBe(false));
  });
});

describe('customer and admin panel mobile & theme guards', () => {
  it('defines btn-gradient, btn-md, chip-soft, and table-compact in styles.css', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/styles.css'), 'utf8');
    expect(css).toContain('.btn-gradient');
    expect(css).toContain('.btn-md');
    expect(css).toContain('.chip-soft');
    expect(css).toContain('.table-compact');
  });

  it('gives customer wallet, invoices, and dashboard dedicated mobile layouts and dark-safe hero overlays', () => {
    const customerPages = fs.readFileSync(path.resolve(__dirname, '../src/pages/customer/CustomerPages.tsx'), 'utf8');
    const walletPage = fs.readFileSync(path.resolve(__dirname, '../src/pages/customer/Wallet.tsx'), 'utf8');
    const panel = fs.readFileSync(path.resolve(__dirname, '../src/components/panel.tsx'), 'utf8');

    expect(customerPages).toContain('grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-6');
    expect(customerPages).toContain('divide-y divide-line md:hidden');
    expect(customerPages).toContain('table table-compact');
    expect(customerPages).not.toContain('emerald-950');
    expect(customerPages).not.toContain('sky-950');
    expect(walletPage).toContain('divide-y divide-line md:hidden');
    expect(panel).toContain('from-surface/95');
    expect(panel).not.toContain('from-white/85');
  });

  it('gives admin discounts, customers, and blog mobile card lists alongside desktop tables', () => {
    const discounts = fs.readFileSync(path.resolve(__dirname, '../src/pages/admin/Discounts.tsx'), 'utf8');
    const people = fs.readFileSync(path.resolve(__dirname, '../src/pages/admin/PeopleAdmin.tsx'), 'utf8');
    const blogAdmin = fs.readFileSync(path.resolve(__dirname, '../src/pages/admin/BlogAdmin.tsx'), 'utf8');

    expect(discounts).toContain('divide-y divide-line md:hidden');
    expect(discounts).toContain('hidden overflow-x-auto md:block');
    expect(people).toContain('divide-y divide-line md:hidden');
    expect(people).toContain('hidden table-wrap md:block');
    expect(blogAdmin).toContain('divide-y divide-line md:hidden');
    expect(blogAdmin).toContain('hidden table-wrap md:block');
  });
});

it('keeps modal content and actions scrollable within short mobile viewports', async () => {
  const { Modal } = await import('../src/components/ui');
  render(<Modal open onClose={() => {}} title="آزمون" footer={<button>ثبت</button>}><p>محتوا</p></Modal>);
  const dialog = screen.getByRole('dialog', { name: 'آزمون' });
  expect(dialog.className).toContain('flex-col');
  expect(screen.getByText('محتوا').parentElement?.className).toContain('min-h-0');
  expect(screen.getByText('ثبت').parentElement?.className).toContain('overflow-y-auto');
});
