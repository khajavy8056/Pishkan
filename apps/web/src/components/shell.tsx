import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, ClipboardList, Wallet, MessageSquare, User, Bell, LogOut, Menu, X, Search, Activity,
  Building2, Users, CalendarClock, FileText, Receipt, BarChart3, Settings, Database, ShieldCheck,
  LifeBuoy, Shapes, Sparkles, Compass, ChevronDown, Plus, BadgeCheck, ServerCog, ClipboardCheck, ArrowLeft, Smartphone,
  Moon, Sun, Monitor, Headset, TicketPercent, ListChecks, BotMessageSquare, CirclePlus, Clock3, CalendarDays, Newspaper,
  RefreshCw, ShieldAlert,
} from 'lucide-react';
import clsx from 'clsx';
import { useAuth, homeFor } from '../lib/auth';
import { connectLiveBell, raiseSystemNotice, type LiveNotice } from '../lib/liveBell';
import { api } from '../lib/api';
import { relative, faNum } from '../lib/format';
import { ThemeToggle, ThemeSegmented, useTheme } from '../lib/theme';
import { BrandLockup, useBrand } from '../lib/brand';
import { useSite } from '../lib/site';
import { Button, Spinner, useToast } from './ui';
import { ChatWidget } from './ChatWidget';
import { NotificationGate } from './NotificationGate';
import { SmartTour } from './tour/SmartTour';
import { loadTours, replayTour, tourSnapshot } from '../lib/tours';

export interface NavItem {
  to: string;
  label: string;
  /** Compact label for the mobile bottom dock (falls back to `label`). */
  short?: string;
  icon: ReactNode;
  end?: boolean;
  permission?: string;
  badgeKey?: string;
  section?: string;
}

const SECTION_WORK = 'فضای کار';
const SECTION_ACCOUNT = 'حساب و ارتباط';
const SECTION_OPS = 'درخواست‌ها و عملیات';
const SECTION_MANAGE = 'مشتریان و نیروی انسانی';
const SECTION_CONTENT = 'خدمات و محتوا';
const SECTION_FINANCE = 'مالی و درآمد';
const SECTION_TEAM = 'برنامهٔ کاری';
const SECTION_SYSTEM = 'سامانه و امنیت';
const SECTION_SUPPORT = 'پیام و پشتیبانی';

const customerNav: NavItem[] = [
  { to: '/app', label: 'داشبورد', icon: <LayoutDashboard className="size-5" />, end: true, section: SECTION_WORK },
  { to: '/app/services', label: 'ثبت درخواست جدید', short: 'درخواست جدید', icon: <CirclePlus className="size-5" />, section: SECTION_WORK },
  { to: '/app/requests', label: 'پیگیری درخواست‌ها', short: 'پیگیری', icon: <Search className="size-5" />, section: SECTION_WORK },
  { to: '/app/wallet', label: 'کیف پول و پرداخت‌ها', short: 'کیف پول', icon: <Wallet className="size-5" />, section: SECTION_ACCOUNT },
  { to: '/app/invoices', label: 'فاکتورها', icon: <Receipt className="size-5" />, section: SECTION_ACCOUNT },
  { to: '/app/documents', label: 'مدارک من', short: 'مدارک', icon: <FileText className="size-5" />, section: SECTION_WORK },
  { to: '/app/offers', label: 'پیشنهادهای اختصاصی', short: 'پیشنهادها', icon: <Sparkles className="size-5" />, section: SECTION_ACCOUNT },
  { to: '/app/messages', label: 'پیام‌ها', icon: <MessageSquare className="size-5" />, section: SECTION_ACCOUNT },
  { to: '/app/support', label: 'پشتیبانی و تیکت‌ها', short: 'پشتیبانی', icon: <Headset className="size-5" />, section: SECTION_SUPPORT },
  { to: '/assistant', label: 'دستیار هوشمند', short: 'دستیار', icon: <LifeBuoy className="size-5" />, section: SECTION_SUPPORT },
  { to: '/app/referrals', label: 'دعوت دوستان', icon: <Users className="size-5" />, section: SECTION_ACCOUNT },
  { to: '/app/profile', label: 'پروفایل و تنظیمات', short: 'پروفایل', icon: <Settings className="size-5" />, section: SECTION_ACCOUNT },
];

const staffNav: NavItem[] = [
  { to: '/staff', label: 'میز کار من', short: 'میز کار', icon: <LayoutDashboard className="size-5" />, end: true, section: SECTION_OPS },
  { to: '/staff/automation', label: 'کارتابل و ارجاعات', short: 'کارتابل', icon: <ClipboardCheck className="size-5" />, permission: 'requests.view', section: SECTION_OPS },
  { to: '/staff/requests', label: 'درخواست‌ها', icon: <ClipboardList className="size-5" />, permission: 'requests.view', section: SECTION_OPS },
  { to: '/staff/documents', label: 'بررسی مدارک', short: 'مدارک', icon: <ClipboardCheck className="size-5" />, permission: 'documents.view', section: SECTION_OPS },
  { to: '/staff/customers', label: 'مشتریان', icon: <Users className="size-5" />, permission: 'customers.view', section: SECTION_OPS },
  { to: '/staff/custom-services', label: 'خدمت اختصاصی', short: 'سفارشی', icon: <Sparkles className="size-5" />, permission: 'services.create', section: SECTION_CONTENT },
  { to: '/staff/messages', label: 'پیام‌ها', icon: <MessageSquare className="size-5" />, permission: 'messages.view', section: SECTION_SUPPORT },
  { to: '/staff/support', label: 'تیکت‌های پشتیبانی', short: 'تیکت‌ها', icon: <Headset className="size-5" />, permission: 'support.view', section: SECTION_SUPPORT },
  { to: '/staff/shifts', label: 'شیفت و حضور', short: 'شیفت', icon: <CalendarClock className="size-5" />, section: SECTION_TEAM },
  { to: '/staff/finance', label: 'درآمد، عملکرد و تسویه', icon: <Receipt className="size-5" />, section: SECTION_FINANCE },
  { to: '/staff/performance', label: 'عملکرد من', short: 'عملکرد', icon: <BarChart3 className="size-5" />, section: SECTION_FINANCE },
  { to: '/staff/blog', label: 'بلاگ و تولید محتوا', short: 'بلاگ', icon: <Newspaper className="size-5" />, permission: 'blog.view', section: SECTION_CONTENT },
];

const accountantNav: NavItem[] = [
  { to: '/staff/accounting', label: 'حسابداری دفتر', short: 'حسابداری', icon: <Wallet className="size-5" />, permission: 'invoices.view', section: SECTION_FINANCE },
  { to: '/staff/reports', label: 'گزارش‌های مالی', short: 'گزارش‌ها', icon: <BarChart3 className="size-5" />, permission: 'reports.view', section: SECTION_FINANCE },
  { to: '/staff/payroll', label: 'حقوق و تسویه کارکنان', short: 'حقوق', icon: <Receipt className="size-5" />, permission: 'payroll.view', section: SECTION_FINANCE },
  { to: '/staff/referrals', label: 'کمپین‌های دعوت', icon: <Users className="size-5" />, permission: 'discounts.view', section: SECTION_FINANCE },
  { to: '/staff/discounts', label: 'کدهای تخفیف', short: 'تخفیف', icon: <TicketPercent className="size-5" />, permission: 'discounts.view', section: SECTION_FINANCE },
];

const adminNav: NavItem[] = [
  { to: '/admin/automation', label: 'کارتابل تأیید و ارجاع', short: 'کارتابل', icon: <ClipboardCheck className="size-5" />, permission: 'requests.view', section: SECTION_OPS },
  { to: '/admin', label: 'داشبورد مدیریت', short: 'داشبورد', icon: <LayoutDashboard className="size-5" />, end: true, section: SECTION_OPS },
  { to: '/admin/requests', label: 'درخواست‌ها', icon: <ClipboardList className="size-5" />, permission: 'requests.view', section: SECTION_OPS },
  { to: '/admin/services', label: 'خدمات و دسته‌ها', short: 'خدمات', icon: <Shapes className="size-5" />, permission: 'services.view', section: SECTION_CONTENT },
  { to: '/admin/blog', label: 'بلاگ و تولید محتوا', short: 'بلاگ', icon: <Newspaper className="size-5" />, permission: 'blog.view', section: SECTION_CONTENT },
  { to: '/admin/customers', label: 'مشتریان', icon: <Users className="size-5" />, permission: 'customers.view', section: SECTION_MANAGE },
  { to: '/admin/staff', label: 'کارکنان و نقش‌ها', short: 'کارکنان', icon: <BadgeCheck className="size-5" />, permission: 'staff.view', section: SECTION_MANAGE },
  { to: '/admin/shifts', label: 'شیفت و حضور', short: 'شیفت', icon: <CalendarClock className="size-5" />, permission: 'shifts.view', section: SECTION_TEAM },
  { to: '/admin/messages', label: 'گفت‌وگوها', icon: <MessageSquare className="size-5" />, permission: 'messages.view', section: SECTION_SUPPORT },
  { to: '/admin/support', label: 'پشتیبانی و تیکت‌ها', short: 'پشتیبانی', icon: <Headset className="size-5" />, permission: 'support.view', section: SECTION_SUPPORT },
  { to: '/admin/finance', label: 'حسابداری', icon: <Wallet className="size-5" />, permission: 'invoices.view', section: SECTION_FINANCE },
  { to: '/admin/wallet', label: 'کیف پول مشتریان', short: 'کیف پول', icon: <Wallet className="size-5" />, permission: 'wallet.view', section: SECTION_FINANCE },
  { to: '/admin/referrals', label: 'کمپین‌های دعوت', icon: <Users className="size-5" />, permission: 'discounts.view', section: SECTION_FINANCE },
  { to: '/admin/discounts', label: 'کدهای تخفیف', short: 'تخفیف', icon: <TicketPercent className="size-5" />, permission: 'discounts.view', section: SECTION_FINANCE },
  { to: '/admin/monitoring', label: 'مرکز پایش', short: 'پایش', icon: <Activity className="size-5" />, permission: 'monitoring.view', section: SECTION_SYSTEM },
  { to: '/admin/guard', label: 'گارد تک پیشخوان', short: 'گارد', icon: <ShieldAlert className="size-5" />, permission: 'guard.view', section: SECTION_SYSTEM },
  { to: '/admin/update', label: 'به‌روزرسانی سامانه', short: 'به‌روزرسانی', icon: <RefreshCw className="size-5" />, permission: 'system.view', section: SECTION_SYSTEM },
  { to: '/admin/payroll', label: 'حقوق و تسویه کارکنان', short: 'حقوق', icon: <Users className="size-5" />, permission: 'payroll.view', section: SECTION_FINANCE },
  { to: '/admin/reports', label: 'گزارش‌ها', icon: <BarChart3 className="size-5" />, permission: 'reports.view', section: SECTION_FINANCE },
  { to: '/admin/android-app', label: 'اپ اندروید', short: 'اپ', icon: <Smartphone className="size-5" />, permission: 'app.manage', section: SECTION_SYSTEM },
  { to: '/admin/settings', label: 'تنظیمات سامانه', short: 'تنظیمات', icon: <Settings className="size-5" />, permission: 'settings.view', section: SECTION_SYSTEM },
  { to: '/admin/system', label: 'زیرساخت', icon: <ServerCog className="size-5" />, permission: 'system.view', section: SECTION_SYSTEM },
  { to: '/admin/audit', label: 'تاریخچه عملیات', short: 'تاریخچه', icon: <ShieldCheck className="size-5" />, permission: 'audit.view', section: SECTION_SYSTEM },
];

export function navFor(kind: string) {
  return kind === 'customer' ? customerNav : kind === 'admin' ? adminNav : staffNav;
}

function groupNav(items: NavItem[]): { section: string; items: NavItem[] }[] {
  const groups: { section: string; items: NavItem[] }[] = [];
  for (const item of items) {
    const section = item.section ?? SECTION_SYSTEM;
    const group = groups.find((entry) => entry.section === section);
    if (group) group.items.push(item);
    else groups.push({ section, items: [item] });
  }
  return groups;
}

/** Live clock + Jalali date pill in the staff/admin topbar (design mock). */
function NowPill() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const time = new Intl.DateTimeFormat('fa-IR', { hour: '2-digit', minute: '2-digit' }).format(now);
  const date = new Intl.DateTimeFormat('fa-IR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now);
  return (
    <div className="hidden shrink-0 items-center gap-3 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs text-navy-600 shadow-xs 2xl:flex" aria-label="ساعت و تاریخ امروز">
      <span className="flex items-center gap-1.5 font-bold text-navy-800"><Clock3 className="size-4 text-accent" /> {time}</span>
      <span className="h-4 w-px bg-line" aria-hidden="true" />
      <span className="flex items-center gap-1.5"><CalendarDays className="size-4 text-accent" /> {date}</span>
    </div>
  );
}

export function AppShell({ children, variant }: { children: ReactNode; variant: 'customer' | 'staff' | 'admin' }) {
  const { user, logout, can } = useAuth();
  const brand = useBrand();
  const { site } = useSite();
  const [headerQuery, setHeaderQuery] = useState('');
  const { notify } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [notificationsFlip, setNotificationsFlip] = useState(false);
  const [accountFlip, setAccountFlip] = useState(false);
  const notificationsRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unread, setUnread] = useState(0);
  // The tour catalogue is per person and tiny; loading it with the shell (rather
  // than on the first page that wants it) is what lets a step point at the
  // shell's own navigation and lets auto-start decide before the first paint.
  useEffect(() => { void loadTours(); }, []);
  // Header popovers must never be clipped by, or painted under, page content.
  // Decide flip (open upward) once per open based on the measured popover and
  // the space left below the trigger; re-check on resize.
  useLayoutEffect(() => {
    const decide = (wrap: HTMLDivElement | null, setFlip: (value: boolean) => void) => {
      if (!wrap) return;
      const popover = wrap.querySelector<HTMLElement>('[data-popover]');
      if (!popover) return;
      const trigger = wrap.getBoundingClientRect();
      const spaceBelow = window.innerHeight - trigger.bottom;
      const spaceAbove = trigger.top;
      const height = popover.offsetHeight || 320;
      setFlip(spaceBelow < height + 12 && spaceAbove > spaceBelow);
    };
    const compute = () => {
      if (notificationsOpen) decide(notificationsRef.current, setNotificationsFlip);
      else setNotificationsFlip(false);
      if (accountOpen) decide(accountRef.current, setAccountFlip);
      else setAccountFlip(false);
    };
    compute();
    window.addEventListener('resize', compute);
    return () => window.removeEventListener('resize', compute);
  }, [accountOpen, notificationsOpen]);
  // Close popovers on outside pointer-down, Escape and route changes — an
  // open dropdown must never linger over the «اطلاعات حساب» cards.
  useEffect(() => {
    if (!accountOpen && !notificationsOpen) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (notificationsRef.current?.contains(target) || accountRef.current?.contains(target))) return;
      setAccountOpen(false);
      setNotificationsOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAccountOpen(false);
        setNotificationsOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [accountOpen, notificationsOpen]);
  useEffect(() => {
    setAccountOpen(false);
    setNotificationsOpen(false);
  }, [location.pathname]);
  // Panels are private surfaces: search engines must never index them. The
  // server robots.txt also disallows these paths; this meta tag is the second
  // layer for crawlers that reach the URL anyway (e.g. via an external link).
  useEffect(() => {
    let el = document.head.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
    const previous = el?.getAttribute('content') ?? null;
    if (!el) { el = document.createElement('meta'); el.name = 'robots'; el.dataset.panelNoindex = '1'; document.head.appendChild(el); }
    el.content = 'noindex, nofollow';
    return () => {
      const current = document.head.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
      if (!current) return;
      if (previous === null && current.dataset.panelNoindex) current.remove();
      else if (previous !== null) current.content = previous;
    };
  }, []);
  const knownNotificationIds = useRef<Set<string> | null>(null);
  /** The first load seeds the set instead of announcing — history is not news. */
  const bellSeeded = useRef(false);

  const nav = useMemo(() => {
    const list = navFor(user?.kind === 'admin' ? 'admin' : variant === 'customer' ? 'customer' : 'staff');
    const base = user?.roleCode === 'accountant'
      ? [...accountantNav, ...staffNav.filter((n) => n.to !== '/staff/custom-services')]
      : list;
    // The money page is named by the server-decided contract: percentage
    // employees get income wording, fixed-salary employees get salary wording.
    return base.map((item) => item.to === '/staff/finance'
      ? { ...item, label: user?.cooperationType === 'commission' ? 'درآمد و کمیسیون من' : 'اطلاعات مالی و حقوق', short: user?.cooperationType === 'commission' ? 'درآمد من' : 'حقوق من' }
      : item);
  }, [variant, user?.kind, user?.roleCode, user?.cooperationType]);
  const visibleNav = nav.filter((item) => !item.permission || can(item.permission));
  const groups = useMemo(() => groupNav(visibleNav), [visibleNav]);
  const activeItem = useMemo(() => {
    const matches = visibleNav
      .filter((item) => (item.end ? location.pathname === item.to : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)))
      .sort((a, b) => b.to.length - a.to.length);
    return matches[0];
  }, [visibleNav, location.pathname]);

  useEffect(() => {
    setOpen(false);
    setNotificationsOpen(false);
    setAccountOpen(false);
    setSearchOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        // Read the envelope directly rather than through `api.list`: the unread
        // count rides in `meta`, which `api.list` throws away — and a bell whose
        // badge never moves is indistinguishable from "no notifications arrived".
        const res = await api.get<{ data: any[]; meta?: { unread?: number } }>(
          '/api/customers/me/notifications?limit=30',
        );
        if (!active) return;
        const rows = res.data ?? [];
        setNotifications(rows);
        setUnread(Number(res.meta?.unread ?? 0));
        // Toast anything that arrived since the last poll so the user hears
        // about it even without opening the bell. First load only seeds.
        const known = knownSet();
        const fresh = bellSeeded.current ? rows.filter((n: any) => !n.readAt && !known.has(n.id)) : [];
        for (const item of fresh) announce(item);
        rows.forEach((n: any) => known.add(n.id));
        bellSeeded.current = true;
      } catch {
        /* notifications are non-critical */
      }
    };
    void load();
    const timer = setInterval(load, 25_000);
    return () => { active = false; clearInterval(timer); };
  }, [location.pathname, notify]);

  /**
   * One announcement per notice, whichever path it came in on.
   *
   * The poll and the live stream both call this, and the shared `known` set is
   * what makes "delivered twice, shown once" impossible: the first caller adds
   * the id, the second finds it there and stays quiet.
   */
  const knownSet = () => (knownNotificationIds.current ??= new Set<string>());

  const announce = (item: any) => {
    const id = String(item.id ?? '');
    if (!id) return;
    knownSet().add(id);
    const text = `${item.title ?? ''}${item.body ? ` — ${item.body}` : ''}`.slice(0, 140);
    const kind = item.kind === 'error' ? 'error' : item.kind === 'success' ? 'success' : 'info';
    if (document.hidden) {
      // The tab is in the background: a toast nobody will read is worse than a
      // tray notification, and the tray is exactly where this notice belongs.
      void raiseSystemNotice(item as LiveNotice, { tag: id });
    } else {
      notify(text, kind);
    }
    // "Seen by this browser" is an answer the server needs: it is what stops the
    // retries and keeps the other channels from also buzzing.
    void api.post('/api/notifications/ack', { ids: [id], channel: 'web' }).catch(() => undefined);
  };

  // The live channel: instant delivery while the tab is open at all, and it
  // works on http, without VAPID keys, without a push service — which is what
  // makes it usable on the office LAN install, and unfilterable in Iran.
  useEffect(() => {
    const close = connectLiveBell({
      seen: knownSet,
      onNotice: (notice) => {
        // A replay after a reconnect can carry notices that are already in the
        // open bell; before the first poll has seeded, they are recorded, not
        // announced. An unread stack of toasts on page load is not "instant".
        if (!bellSeeded.current) {
          knownSet().add(notice.id);
          return;
        }
        setNotifications((prev) => (prev.some((n) => n.id === notice.id) ? prev : [notice as any, ...prev]));
        setUnread((value) => value + 1);
        announce(notice as any);
      },
    });
    return close;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Clicking a notice marks exactly that one read (badge follows at once)
      and routes chat pointers into the floating chat instead of a page. */
  const openNotification = (n: any, event: React.MouseEvent) => {
    if (!n.readAt) {
      void api.post('/api/customers/me/notifications/read', { id: n.id }).catch(() => undefined);
      setUnread((value) => Math.max(0, value - 1));
      setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, readAt: new Date().toISOString() } : item)));
    }
    if (typeof n.link === 'string' && n.link.startsWith('chat:')) {
      event.preventDefault();
      setNotificationsOpen(false);
      window.dispatchEvent(new CustomEvent('pishkan:open-chat', { detail: { ticketId: n.link.slice(5) } }));
    } else {
      setNotificationsOpen(false);
    }
  };

  const markAllRead = async () => {
    await api.post('/api/customers/me/notifications/read', {});
    setUnread(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, readAt: new Date().toISOString() })));
  };

  const brandHome = homeFor(user);
  const roleLabel = user?.roleName ?? (variant === 'customer' ? 'پنل مشتریان' : 'پنل کارکنان');
  // Mobile dock: first four destinations, but the page you are on always
  // earns a seat (e.g. the blog for a content manager, whose nav is long).
  const dockBase = visibleNav.filter((n) => !n.to.includes('/assistant'));
  // The phone dock mirrors the approved mock: home, requests, services (or
  // the work queue), money — then fills any gap from the sidebar order.
  // Whatever page is open always keeps a seat.
  const dockPreferred = variant === 'customer'
    ? ['/app', '/app/requests', '/app/services', '/app/wallet']
    : variant === 'admin'
      ? ['/admin', '/admin/requests', '/admin/services', '/admin/wallet']
      : ['/staff', '/staff/requests', '/staff/automation', '/staff/finance', '/staff/blog'];
  const dockPicked = dockPreferred
    .map((to) => dockBase.find((n) => n.to === to))
    .filter((n): n is NavItem => Boolean(n));
  for (const item of dockBase) {
    if (dockPicked.length >= 4) break;
    if (!dockPicked.some((n) => n.to === item.to)) dockPicked.push(item);
  }
  const dockItems = activeItem && !activeItem.to.includes('/assistant') && !dockPicked.slice(0, 4).some((n) => n.to === activeItem.to)
    ? [...dockPicked.slice(0, 3), activeItem]
    : dockPicked.slice(0, 4);

  const submitHeaderSearch = (event: React.FormEvent) => {
    event.preventDefault();
    const target = user?.kind === 'customer' ? '/app/services' : '/services';
    setSearchOpen(false);
    navigate(headerQuery.trim() ? `${target}?q=${encodeURIComponent(headerQuery.trim())}` : target);
  };

  return (
    <div className="app-shell min-h-dvh min-w-0 w-full max-w-full xl:flex">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[70] focus:rounded-xl focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:text-primary-fg"
      >
        پرش به محتوای اصلی
      </a>

      {/* Sidebar */}
      <aside
        className={clsx(
          'app-sidebar fixed inset-y-0 right-0 z-40 flex w-[min(17.5rem,86vw)] shrink-0 flex-col border-l border-shell-line text-shell-fg shadow-2xl transition-transform duration-300 xl:sticky xl:top-0 xl:h-dvh xl:translate-x-0 xl:shadow-none',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
        aria-label="منوی اصلی"
      >
        <div aria-hidden="true" className="pointer-events-none absolute -top-20 -right-16 size-56 rounded-full bg-brand-500/15 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 -left-20 size-72 rounded-full border-[16px] border-brand-400/10" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-16 -left-10 size-48 rounded-full border-[10px] border-sky-400/10" />
        <div className="relative flex items-center justify-between gap-3 px-4 py-5">
          <Link to={brandHome} className="group flex min-w-0 items-center gap-3 rounded-2xl p-1 transition hover:bg-navy-900/5 dark:hover:bg-white/5">
            <BrandLockup subtitle={variant === 'customer' ? undefined : roleLabel} />
          </Link>
          <button className="icon-btn text-shell-muted hover:bg-navy-900/8 hover:text-shell-fg dark:hover:bg-white/10 xl:hidden" onClick={() => setOpen(false)} aria-label="بستن منو">
            <X className="size-5" />
          </button>
        </div>

        <nav className="relative flex-1 space-y-0.5 overflow-y-auto px-3 pb-4 scrollbar-thin">
          {groups.map((group, index) => (
            <div key={group.section} className={index === 0 ? '' : 'pt-1'}>
              {variant !== 'customer' && <p className="nav-group-label">{group.section}</p>}
              <div className="space-y-1">
                {group.items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => clsx('nav-link group relative', isActive && 'nav-link-active')}
                  >
                    {({ isActive }) => (
                      <>
                        <span
                          aria-hidden="true"
                          className={clsx(
                            'absolute inset-y-2 right-0 w-1 rounded-full bg-white/90 transition-opacity',
                            isActive ? 'opacity-100' : 'opacity-0',
                          )}
                        />
                        <span className={clsx('shrink-0 transition-transform group-hover:scale-110', isActive && 'text-white')}>{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                      </>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        {(
          <div className="relative px-3 pb-3">
            <div className="group relative overflow-hidden rounded-3xl border border-shell-line bg-surface/80 shadow-soft dark:border-white/10 dark:bg-white/5 dark:shadow-none">
              <div className="perspective-1200">
                <img
                  src={brand.mascot}
                  alt="ربات پشتیبانی هوشمند"
                  loading="lazy"
                  className="h-40 w-full object-cover object-[50%_18%] transition duration-700 ease-out group-hover:scale-[1.06] group-hover:-rotate-1"
                />
              </div>
              <div aria-hidden="true" className="absolute inset-x-0 top-14 bottom-0 bg-gradient-to-t from-shell via-shell/90 to-transparent" />
              <div className="relative -mt-12 p-3.5">
                <p className="text-sm font-black text-shell-fg">
                  {variant === 'customer' ? 'ربات پشتیبانی هوشمند' : variant === 'admin' ? brand.name : 'پشتیبانی آنلاین'}
                </p>
                <p className="mt-0.5 text-[11px] text-shell-muted">
                  {variant === 'customer'
                    ? 'همیشه در کنار شما؛ سؤال دارید؟ همین حالا بپرسید.'
                    : variant === 'admin'
                      ? `سامانهٔ مدیریت یکپارچهٔ دفتر${site?.version ? ` • نسخهٔ ${faNum(site.version)}` : ''}`
                      : 'پاسخگوی شما هستیم؛ برای راهنمایی همین حالا گفت‌وگو کنید.'}
                </p>
                {variant === 'admin' ? (
                  <Link to="/admin/settings" className="btn-primary btn-sm mt-3 w-full">
                    <Settings className="size-4" /> تنظیمات سامانه
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="btn-primary btn-sm mt-3 w-full"
                    onClick={() => {
                      setOpen(false);
                      window.setTimeout(() => window.dispatchEvent(new CustomEvent('pishkan:open-chat', { detail: {} })), 60);
                    }}
                  >
                    <BotMessageSquare className="size-4" /> شروع گفت‌وگو
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="border-t border-shell-line p-3">
          <div className="rounded-2xl border border-shell-line bg-surface/80 p-3 dark:bg-white/5">
            <div className="flex items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-navy-900/8 text-sm font-bold text-shell-fg dark:bg-white/10">
                {user?.fullName?.slice(0, 1) ?? '؟'}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{user?.fullName || 'کاربر'}</p>
                <p className="mt-0.5 truncate text-[11px] text-shell-muted">
                  {user?.roleName ?? (user?.kind === 'customer' ? 'مشتری' : 'کارمند')}
                  {user?.mobile ? ` • ${user.mobile}` : ''}
                </p>
              </div>
              <ThemeToggle />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Link to={variant === 'customer' ? '/app/profile' : '/staff/shifts'} className="btn-ghost btn-sm justify-center border-shell-line bg-surface/90 text-shell-fg hover:bg-surface dark:border-white/15 dark:bg-white/5 dark:hover:border-white/30 dark:hover:bg-white/10">
                <User className="size-3.5" /> حساب
              </Link>
              <button
                type="button"
                onClick={async () => { await logout(); navigate('/'); }}
                className="btn-ghost btn-sm justify-center border-transparent bg-surface/90 text-shell-fg hover:bg-rose-600 hover:text-white dark:bg-white/5 dark:hover:bg-rose-500/80"
              >
                <LogOut className="size-3.5" /> خروج
              </button>
            </div>
          </div>
        </div>
      </aside>

      {open && <div className="fixed inset-0 z-[35] bg-scrim backdrop-blur-sm xl:hidden" onClick={() => setOpen(false)} aria-hidden="true" />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass sticky top-0 z-30">
          <div className="flex min-w-0 max-w-full items-center gap-2 px-4 py-3 sm:gap-3 sm:px-6">
            <button className="icon-btn xl:hidden" onClick={() => setOpen(true)} aria-label="باز کردن منو">
              <Menu className="size-5" />
            </button>

            {variant !== 'customer' && (
              <div className="hidden min-w-0 items-center gap-2 text-xs text-navy-500 xl:flex">
                <Link to="/" className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 transition hover:bg-surface-3 hover:text-navy-800">
                  <Building2 className="size-4" /> صفحه اصلی
                </Link>
                {activeItem && (
                  <>
                    <span className="text-navy-500">/</span>
                    <span className="truncate font-medium text-navy-700">{activeItem.label}</span>
                  </>
                )}
              </div>
            )}

            {variant !== 'customer' && <><NowPill /><div className="flex-1" /></>}

            <form
              className={clsx(
                'hidden',
                variant === 'customer' ? 'order-3 min-w-0 flex-1 px-1 md:block' : 'xl:block',
              )}
              onSubmit={submitHeaderSearch}
              role="search"
            >
              <label className={clsx(
                'flex items-center gap-2 rounded-full border border-line bg-surface-2 px-3.5 py-2 transition focus-within:border-primary/50 focus-within:bg-surface focus-within:ring-4 focus-within:ring-primary/10',
                variant === 'customer' ? 'mx-auto w-full max-w-xl' : 'w-56 focus-within:w-72 xl:w-64',
              )}>
                <Search className="size-4 shrink-0 text-navy-400" />
                <input
                  value={headerQuery}
                  onChange={(event) => setHeaderQuery(event.target.value)}
                  placeholder="جست‌جو در خدمات و پرونده‌ها…"
                  aria-label="جست‌وجوی خدمات"
                  className="min-w-0 flex-1 bg-transparent text-xs text-navy-900 outline-none placeholder:text-navy-400"
                />
              </label>
            </form>

            <button
              type="button"
              className={clsx(
                'icon-btn shrink-0',
                variant === 'customer' ? 'order-3 md:hidden' : 'xl:hidden',
              )}
              onClick={() => setSearchOpen((v) => !v)}
              aria-label="جست‌وجو"
              aria-expanded={searchOpen}
            >
              <Search className="size-5" />
            </button>

            {variant === 'customer'
              ? <ThemeSegmented className="order-4 hidden shrink-0 sm:flex" />
              : <ThemeToggle className="hidden sm:flex" />}

            <div className={clsx('relative', variant === 'customer' && 'order-2 shrink-0')} ref={notificationsRef}>
              <button
                type="button"
                onClick={() => { setNotificationsOpen((v) => !v); setAccountOpen(false); }}
                className="icon-btn relative"
                aria-label="اعلان‌ها"
                aria-expanded={notificationsOpen}
              >
                <Bell className="size-5" />
                {unread > 0 && (
                  <span className="absolute -top-0.5 -left-0.5 grid min-w-5 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white ring-2 ring-surface">
                    {faNum(unread)}
                  </span>
                )}
              </button>

              {notificationsOpen && (
                <div data-popover role="dialog" aria-label="اعلان‌ها" className={clsx('animate-pop absolute left-0 z-50 w-[min(21rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl', notificationsFlip ? 'bottom-full mb-2' : 'top-12')}>
                  <div className="flex items-center justify-between border-b border-line px-4 py-3">
                    <span className="text-sm font-semibold text-navy-900">اعلان‌ها</span>
                    {unread > 0 && <button className="text-xs font-medium text-accent hover:underline" onClick={markAllRead}>خواندن همه</button>}
                  </div>
                  <div className="max-h-80 overflow-y-auto scrollbar-thin">
                    {notifications.length === 0 && <p className="px-4 py-8 text-center text-sm text-navy-400">اعلانی ندارید.</p>}
                    {notifications.map((n) => (
                      <Link
                        key={n.id}
                        to={n.link && !String(n.link).startsWith('chat:') ? n.link : '#'}
                        onClick={(event) => openNotification(n, event)}
                        className={clsx('block border-b border-line px-4 py-3 transition last:border-0 hover:bg-surface-3', !n.readAt && 'bg-brand-50/70')}
                      >
                        <p className="text-sm font-medium text-navy-900">{n.title}</p>
                        {n.body && <p className="mt-0.5 line-clamp-2 text-xs text-navy-500">{n.body}</p>}
                        <p className="mt-1 text-[10px] text-navy-400">{relative(n.createdAt)}</p>
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className={clsx('relative', variant === 'customer' && 'order-1 shrink-0')} ref={accountRef}>
              <button
                type="button"
                onClick={() => { setAccountOpen((v) => !v); setNotificationsOpen(false); }}
                className="flex min-w-0 max-w-[min(12rem,42vw)] shrink items-center gap-2 rounded-full border border-line bg-surface py-1.5 pr-1.5 pl-2.5 text-right shadow-xs transition hover:bg-surface-3"
                aria-label="حساب کاربری"
                aria-expanded={accountOpen}
              >
                <span className="grid size-8 place-items-center rounded-full bg-gradient-to-br from-brand-500 via-brand-700 to-[#0b2b4a] text-xs font-bold text-white shadow-md shadow-brand-600/25">
                  {user?.fullName?.slice(0, 1) ?? '؟'}
                </span>
                <span className="min-w-0 leading-tight">
                  <span className="block max-w-20 truncate text-xs font-bold text-navy-900 sm:max-w-32">{user?.fullName}</span>
                  <span className="block text-[10px] text-navy-400">{variant === 'customer' ? 'مشتری گرامی' : (user?.roleName ?? 'کارمند دفتر')}</span>
                </span>
                <ChevronDown className="size-3.5 text-navy-400" />
              </button>

              {accountOpen && (
                <div data-popover role="dialog" aria-label="حساب کاربری" className={clsx('animate-pop absolute left-0 z-50 w-[min(16rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-line bg-surface p-2 shadow-2xl', accountFlip ? 'bottom-full mb-2' : 'top-14')}>
                  <div className="rounded-xl bg-surface-2 px-3 py-2">
                    <p className="truncate text-sm font-semibold text-navy-900">{user?.fullName}</p>
                    <p className="mt-0.5 truncate text-[11px] text-navy-500">{roleLabel}</p>
                  </div>
                  <p className="px-2 pt-3 pb-1 text-[10px] font-semibold tracking-wide text-navy-400">حالت نمایش</p>
                  <ThemeMenu />
                  <div className="mt-2 border-t border-line pt-2">
                    <Link to={variant === 'customer' ? '/app/profile' : '/staff/account'} className="block rounded-lg px-3 py-2 text-sm text-navy-700 hover:bg-surface-3">
                      حساب کاربری
                    </Link>
                    <TourMenuItem variant={variant} />
                    <button
                      type="button"
                      onClick={async () => { await logout(); navigate('/'); }}
                      className="mt-0.5 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-rose-700 hover:bg-rose-50"
                    >
                      <LogOut className="size-4" /> خروج از حساب
                    </button>
                  </div>
                </div>
              )}
            </div>

            {variant === 'customer' && (
              <button
                type="button"
                onClick={async () => { await logout(); navigate('/'); }}
                className="btn-ghost btn-sm order-5 hidden shrink-0 md:inline-flex"
              >
                <LogOut className="size-4 -scale-x-100" /> خروج
              </button>
            )}
          </div>

          {searchOpen && (
            <form className="animate-pop border-t border-line px-4 py-2.5 md:hidden" onSubmit={submitHeaderSearch} role="search">
              <label className="flex items-center gap-2 rounded-full border border-line bg-surface-2 px-3.5 py-2 transition focus-within:border-primary/50 focus-within:bg-surface focus-within:ring-4 focus-within:ring-primary/10">
                <Search className="size-4 shrink-0 text-navy-400" />
                <input
                  autoFocus
                  value={headerQuery}
                  onChange={(event) => setHeaderQuery(event.target.value)}
                  placeholder="جست‌جو در خدمات و پرونده‌ها…"
                  aria-label="جست‌وجوی خدمات"
                  className="min-w-0 flex-1 bg-transparent text-sm text-navy-900 outline-none placeholder:text-navy-400"
                />
              </label>
            </form>
          )}
        </header>

        <main id="main-content" className="app-content mx-auto min-w-0 w-full max-w-7xl flex-1 px-4 py-6 pb-28 sm:px-6 xl:py-8 xl:pb-10">{children}</main>

        <nav aria-label="دسترسی سریع موبایل" className="mobile-dock fixed inset-x-0 bottom-0 z-20 flex justify-around border-t border-line px-2 pt-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md xl:hidden">
          {dockItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => clsx(
                'relative flex min-h-14 min-w-14 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 text-[10px] transition',
                isActive ? 'bg-primary-soft font-bold text-accent shadow-inner' : 'text-navy-500 hover:text-navy-800',
              )}
            >
              {({ isActive }) => (
                <>
                  <span aria-hidden="true" className={clsx('absolute top-0 h-0.5 w-6 rounded-full bg-brand-700 transition-opacity', isActive ? 'opacity-100' : 'opacity-0')} />
                  {item.icon}
                  <span className="max-w-[4.4rem] truncate">{item.short ?? item.label}</span>
                </>
              )}
            </NavLink>
          ))}
          <button onClick={() => setOpen(true)} className="flex min-w-14 flex-col items-center justify-center gap-1 rounded-xl px-2 text-[10px] text-navy-500 transition hover:text-navy-800">
            <Menu className="size-5" /> منو
          </button>
        </nav>

        <footer className="border-t border-line px-6 pt-4 pb-24 text-center text-xs text-navy-400 xl:pb-4">
          {brand.name} — نسخه {import.meta.env.VITE_APP_VERSION ?? '1.0.1226'}
        </footer>

        <NotificationGate kind={variant} />
        <ChatWidget />
        {/* Guided tour: mounted once for every signed-in screen so a step can
            point at anything on the page, including the shell's own navigation. */}
        <SmartTour />
      </div>
    </div>
  );
}

/**
 * «راهنمای این صفحه» in the account menu.
 *
 * The tour must be restartable by design, not by clearing storage: someone who
 * skipped it once and later got lost needs the same door back that they walked
 * out of. It is hidden when there is nothing left to show on this screen, so a
 * dead entry never appears.
 */
export function TourMenuItem({ variant }: { variant: 'customer' | 'staff' | 'admin' }) {
  const state = tourSnapshot();
  const { pathname } = useLocation();
  const audience = variant === 'customer' ? 'customer' : 'office';
  const tour = state.tours.find((item) => item.audience === audience
    && item.steps.some((step) => !step.route || pathname.startsWith(step.route)));
  if (!state.enabled || !tour) return null;
  return (
    <button type="button" onClick={() => { void replayTour(tour.code); }}
      className="mt-0.5 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-navy-700 hover:bg-surface-3">
      <Compass className="size-4" /> راهنمای {tour.label}
    </button>
  );
}

/** Compact light/dark/system picker used inside the account popover. */
function ThemeMenu() {
  const { mode, setMode } = useTheme();
  const options = [
    { value: 'light' as const, label: 'روشن', icon: Sun },
    { value: 'dark' as const, label: 'تیره', icon: Moon },
    { value: 'system' as const, label: 'سیستم', icon: Monitor },
  ];
  return (
    <div role="group" aria-label="حالت نمایش" className="grid grid-cols-3 gap-1">
      {options.map((option) => {
        const Icon = option.icon;
        const active = mode === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => setMode(option.value)}
            className={clsx(
              'flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-[11px] transition',
              active
                ? 'border-primary/40 bg-primary-soft font-semibold text-accent'
                : 'border-line bg-surface text-navy-600 hover:bg-surface-3',
            )}
          >
            <Icon className="size-4" />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ----------------------------- reusable headers ---------------------------- */

export function PageHeader({ title, description, actions, backTo, eyebrow }: {
  title: string; description?: string; actions?: ReactNode; backTo?: string; eyebrow?: string;
}) {
  return (
    <div className="relative mb-6 overflow-hidden rounded-[1.4rem] border border-navy-900/5 bg-gradient-to-l from-brand-50 via-surface to-surface p-5 shadow-soft sm:p-6">
      <div aria-hidden="true" className="pointer-events-none absolute -left-14 -top-16 size-44 rounded-full bg-brand-200/25 blur-3xl" />
      <div className="relative flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          {backTo && (
            <Link to={backTo} className="mb-2 inline-flex items-center gap-1 text-xs text-navy-500 transition hover:text-navy-800">
              <ArrowLeft className="size-3.5 rotate-180" /> بازگشت
            </Link>
          )}
          {eyebrow && <p className="mb-1 text-[11px] font-semibold tracking-wide text-accent">{eyebrow}</p>}
          <h1 className="text-2xl font-black tracking-tight text-navy-900">{title}</h1>
          {description && <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-navy-500">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

/** Guard used by protected routes. */
export function RequireRole({ kinds, children, permission, office = false }: { kinds: string[]; children: ReactNode; permission?: string; office?: boolean }) {
  const { user, loading, can } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      const door = kinds.includes('customer') ? '/login' : '/login-admin';
      navigate(`${door}?next=${encodeURIComponent(location.pathname)}`, { replace: true });
    }
    else if (!kinds.includes(user.kind)) navigate(homeFor(user), { replace: true });
    else if (user.kind === 'customer' && user.profileState?.complete === false && location.pathname !== '/app/profile') navigate('/app/profile', { replace: true });
  }, [user, loading, kinds, navigate, location.pathname]);

  if (loading) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <div className="flex items-center gap-2 text-sm text-navy-500"><Spinner /> در حال بررسی دسترسی…</div>
      </div>
    );
  }
  if (!user || !kinds.includes(user.kind)) return null;
  if ((permission && !can(permission)) || (office && !(['super_admin', 'manager', 'accountant'].includes(user.roleCode ?? '')))) {
    return (
      <div className="mx-auto max-w-lg p-8 text-center">
        <span className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-primary-soft text-accent">
          <ShieldCheck className="size-7" />
        </span>
        <h1 className="text-xl font-bold text-navy-900">دسترسی به این بخش مجاز نیست</h1>
        <p className="my-4 text-sm leading-relaxed text-navy-500">امکانات پنل بر اساس نقش و مجوزهای حساب شما نمایش داده می‌شوند.</p>
        <Link className="btn-primary" to={homeFor(user)}>بازگشت به پنل من</Link>
      </div>
    );
  }
  return <>{children}</>;
}

export function QuickActions({ items }: { items: { to: string; label: string; icon?: ReactNode }[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => (
        <Link key={item.to} to={item.to} className="btn-ghost btn-sm">
          {item.icon ?? <Plus className="size-4" />} {item.label}
        </Link>
      ))}
    </div>
  );
}

export { FileText, Database, ChevronDown };
