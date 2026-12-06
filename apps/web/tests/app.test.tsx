import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, homeFor } from '../src/lib/auth';
import { navFor } from '../src/components/shell';
import { SiteProvider } from '../src/lib/site';
import { ToastProvider } from '../src/components/ui';
import { setAuthUser, fetchMock } from './setup';

import { CustomerDashboard } from '../src/pages/customer/CustomerPages';
import { StaffWorkbench } from '../src/pages/staff/Workbench';
import { AdminDashboard } from '../src/pages/admin/AdminDashboard';
import { AdminServices } from '../src/pages/admin/CatalogAdmin';
import { SettingsCenter } from '../src/pages/admin/SettingsCenter';

const adminUser = {
  id: 'usr_admin', kind: 'admin', fullName: 'مدیر سامانه', mobile: '09120000000', email: null,
  username: 'admin', nationalId: null, mobileVerified: true, status: 'active', mfaEnabled: false,
  mustChangePassword: false, roleCode: 'super_admin', roleName: 'مدیر کل', permissions: '*',
};

const customerUser = {
  ...adminUser, id: 'usr_customer', kind: 'customer', fullName: 'مشتری نمونه', roleCode: null,
  roleName: null, permissions: [],
};

const summary = {
  kind: 'admin',
  stats: { counts: { new: 2, in_progress: 3 }, open: 5, total: 9, completed: 4, overdue: 1, outstandingAmount: 250000 },
  finance: { revenue: 1000000, receivable: 250000, operatingProfit: 600000, margin: 60, paymentsCount: 4, invoiced: 1250000 },
  cards: { unassigned: 2, pendingDocuments: 3, unreadMessages: 1, checkedInToday: 4 },
  charts: {
    daily: [{ day: '2026-01-01', count: 3 }, { day: '2026-01-02', count: 5 }],
    byStatus: [{ status: 'new', label: 'جدید', count: 2 }, { status: 'completed', label: 'تکمیل‌شده', count: 4 }],
  },
  recentRequests: [{
    id: 'req_1', trackingCode: 'PK-1001', status: 'new', statusLabel: 'جدید', priority: 'normal',
    serviceTitle: 'سابقه بیمه', customerName: 'مشتری نمونه', assigneeName: null, dueAt: null,
    createdAt: '2026-01-01T10:00:00.000Z',
  }],
  urgent: [],
  staffLoad: [{ id: 'usr_staff', fullName: 'کارشناس نمونه', active: 3 }],
  invoices: [],
  notifications: [],
  unreadNotifications: 0,
  popularServices: [],
};

const settingsView = {
  groups: [
    { code: 'general', title: 'تنظیمات عمومی سایت', description: 'نام و اطلاعات تماس', icon: 'store', order: 1 },
    { code: 'sms', title: 'پیامک', description: 'اتصال پیامک', icon: 'message', order: 4 },
  ],
  settings: [
    { key: 'site.name', group: 'general', type: 'text', label: 'نام سامانه', hint: 'در عنوان صفحه نمایش داده می‌شود.', value: 'دفتر پیشخوان', hasValue: true, isSecret: false },
    { key: 'sms.password', group: 'sms', type: 'password', label: 'رمز پنل پیامک', value: '', hasValue: true, isSecret: true, masked: '12***45' },
  ],
  lastUpdated: '2026-01-01T00:00:00.000Z',
  meta: { nodeEnv: 'test', version: '1.0.0-test', dbDriver: 'sqlite', encryptionConfigured: true },
};

function renderAs(user: any, element: React.ReactElement) {
  setAuthUser(user);
  return render(
    <AuthProvider>
      <SiteProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/']}>{element}</MemoryRouter>
        </ToastProvider>
      </SiteProvider>
    </AuthProvider>,
  );
}

afterEach(() => {
  setAuthUser(null);
  fetchMock.mockClear();
});

describe('authenticated panels render', () => {
  it('renders the customer dashboard like the approved design', async () => {
    renderAs(customerUser, <CustomerDashboard />);
    await waitFor(() => expect(screen.getByText('سلام مشتری نمونه عزیز!')).toBeTruthy());
    // sidebar, hero banner and mobile dock all expose the new-request entry
    expect(screen.getAllByRole('link', { name: /ثبت درخواست جدید/ }).length).toBeGreaterThan(1);
    expect(screen.getByText('دسترسی سریع به خدمات')).toBeTruthy();
    expect(screen.getByText('کیف پول شما')).toBeTruthy();
    expect(screen.getByText('آخرین درخواست‌های شما')).toBeTruthy();
    expect(screen.getByText('آخرین اطلاعیه‌ها')).toBeTruthy();
  });

  it('renders the fixed-salary staff workbench in the approved design', async () => {
    renderAs({ ...adminUser, kind: 'staff', roleCode: 'service_expert', permissions: ['requests.view', 'requests.edit'] }, <StaffWorkbench />);
    await waitFor(() => expect(screen.getAllByText(/میز کار/).length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByText(/سلام .* عزیز، خوش آمدید!/)).toBeTruthy());
    expect(screen.getByText('آخرین درخواست‌ها')).toBeTruthy();
    expect(screen.getByText('حقوق ماه جاری')).toBeTruthy();
    expect(screen.getByText('وضعیت حضور و غیاب')).toBeTruthy();
    // a fixed-salary panel never carries percentage-income wording
    expect(screen.queryByText('داشبورد درآمد و کمیسیون')).toBeNull();
    expect(screen.queryByText(/سهم درآمد شما/)).toBeNull();
  });

  it('renders the super-admin dashboard in the approved design', async () => {
    renderAs(adminUser, <AdminDashboard />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /خوش آمدید/ })).toBeTruthy());
    expect(screen.getByText('درآمد کل سیستم')).toBeTruthy();
    expect(screen.getByText('کل کاربران سیستم')).toBeTruthy();
    expect(screen.getByText('درخواست‌های فعال')).toBeTruthy();
    expect(screen.getByText('عملکرد سیستم')).toBeTruthy();
    expect(screen.getByText('وضعیت کارکنان')).toBeTruthy();
    expect(screen.getByText('وضعیت سیستم')).toBeTruthy();
  });

  it('renders the services catalogue admin with both acceptance flags', async () => {
    renderAs(adminUser, <AdminServices />);
    await waitFor(() => expect(screen.getByText('خدمات و دسته‌ها')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('سابقه بیمه تأمین اجتماعی')).toBeTruthy());
  });

  it('keeps SMS transport, notification diagnostics and email settings in separate categories', async () => {
    renderAs(adminUser, <SettingsCenter />);
    await screen.findByText('نام سامانه');
    fireEvent.click(screen.getByText('پیامک').closest('button')!);
    expect(screen.getByText('ارائه‌دهنده پیامک')).toBeTruthy();
    expect(screen.getByText('آزمون سرویس پیامک')).toBeTruthy();
    expect(screen.queryByText('ارسال Firebase')).toBeNull();
    expect(screen.queryByText('اعلان لحظه‌ای گوشی (Firebase)')).toBeNull();
    expect(screen.queryByText('رمز پنل پیامک')).toBeNull();
    fireEvent.change(screen.getByDisplayValue('پیام‌رسان'), { target: { value: 'melipayamak' } });
    expect(screen.getByText('رمز پنل پیامک')).toBeTruthy();
    fireEvent.click(screen.getByText('اعلان‌ها').closest('button')!);
    expect(screen.getByText('اعلان مرورگر کارکنان')).toBeTruthy();
    expect(screen.getByText('ارسال Firebase')).toBeTruthy();
    expect(screen.getByText('ایمیل اعلان پرداخت')).toBeTruthy();
    expect(screen.getByText('اعلان لحظه‌ای گوشی (Firebase)')).toBeTruthy();
    expect(screen.queryByText('آزمون سرویس پیامک')).toBeNull();
    expect(screen.getByText(/تغییر ذخیره‌نشده/)).toBeTruthy();
    fireEvent.click(screen.getByText('ایمیل').closest('button')!);
    expect(screen.getByText('هاست SMTP')).toBeTruthy();
    expect(screen.queryByText('ارسال Firebase')).toBeNull();
  });

  it('renders the settings centre from the server-defined catalogue', async () => {
    renderAs(adminUser, <SettingsCenter />);
    await waitFor(() => expect(screen.getAllByText('تنظیمات سامانه').length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByText('نام سامانه')).toBeTruthy());
    expect(screen.getByText('نام سامانه')).toBeTruthy();
  });
});


describe('panel routing and role navigation', () => {
  it('selects the correct entry route for each account kind and role', () => {
    expect(homeFor(customerUser as any)).toBe('/app');
    expect(homeFor({ ...customerUser, profileState: { complete: false, missing: ['نام', 'شهر'], profile: {} } } as any)).toBe('/app/profile');
    expect(homeFor({ ...adminUser, roleCode: 'super_admin' } as any)).toBe('/admin');
    expect(homeFor({ ...adminUser, roleCode: 'manager' } as any)).toBe('/admin');
    expect(homeFor({ ...adminUser, kind: 'staff', roleCode: 'accountant' } as any)).toBe('/staff/accounting');
    expect(homeFor({ ...adminUser, kind: 'staff', roleCode: 'service_expert' } as any)).toBe('/staff');
  });

  it('provides role-specific navigation targets for customers, staff and admins', () => {
    expect(navFor('customer').map(item => item.to)).toContain('/app/requests');
    expect(navFor('staff').map(item => item.to)).toContain('/staff/requests');
    expect(navFor('admin').map(item => item.to)).toContain('/admin/requests');
  });
});
