import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  Save, RotateCcw, TestTube2, ShieldAlert, CheckCircle2, XCircle, AlertTriangle, KeyRound,
  MessageSquare, Globe, Loader2, Info, Eye, EyeOff, Search, BellRing, Send,
  Bot, ShieldCheck, ClipboardCheck, UserCheck, LockKeyhole, Sparkles,
} from 'lucide-react';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import {
  Badge, Button, Card, EmptyState, ErrorState, Field, Input, Loading, Modal, Select, Switch,
  Textarea, useToast,
} from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { parseHeroSlides } from '../../lib/hero-slider';
import { useSite } from '../../lib/site';
import { HeroSlidesEditor } from '../../components/HeroSlidesEditor';
import { MailboxesCard } from '../../components/MailboxesCard';
import { SmsCampaigns } from '../../components/SmsCampaigns';
import { BroadcastPush } from '../../components/BroadcastPush';
import { BroadcastQueue } from '../../components/BroadcastQueue';
import { NotificationCenter } from '../../components/NotificationCenter';
import { BackupStorageGuide, type BackupStorageGuideHandle, type BackupDrillTarget } from '../../components/BackupStorageGuide';
import { useAuth } from '../../lib/auth';
import { faDateTime, faNum } from '../../lib/format';
import { Link } from 'react-router-dom';

interface SettingItem {
  key: string; group: string; type: string; label: string; hint?: string;
  value: any; hasValue?: boolean; isSecret?: boolean; masked?: string;
  options?: { value: string; label: string }[]; min?: number; max?: number;
  placeholder?: string; critical?: boolean; immutable?: boolean; defaultValue?: any;
}

const GROUP_ICONS: Record<string, string> = {
  general: '🏢', contact: '📍', legal: '📜', landing: '🎨', domain: '🌐', auth: '🔑', captcha: '🧩', sms: '📩', notifications: '🔔', email: '✉️', security: '🛡️', services: '🧾',
  accounting: '💳', payments: '🏦', wallet: '👛', workforce: '🗓️', payroll: '💰', assistant: '🤖', files: '📁', backup: '💾',
  maintenance: '📊', monitoring: '📈', multibranch: '🏬', support: '🎧', android_app: '📱',
  guard: '🛡️', seo: '🔎', broadcasts: '📣', messaging: '💬',
};

export function SettingsCenter() {
  const { notify } = useToast();
  const { user } = useAuth();
  const { reload: reloadSite } = useSite();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeGroup, setActiveGroup] = useState('general');
  const [draft, setDraft] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [criticalModal, setCriticalModal] = useState(false);
  const [smsTestMobile, setSmsTestMobile] = useState('');
  const [smsState, setSmsState] = useState<any>(null);
  const [smsLogs, setSmsLogs] = useState<any[]>([]);
  const [emailLogs, setEmailLogs] = useState<any[]>([]);
  const [emailTestTo, setEmailTestTo] = useState('');
  const [emailTesting, setEmailTesting] = useState<'connection' | 'send' | null>(null);
  const [testing, setTesting] = useState<'connection' | 'send' | 'voice' | null>(null);
  const [domainCheck, setDomainCheck] = useState<any>(null);
  const [domainMigration, setDomainMigration] = useState<any>(null);
  const [domainMigrationBusy, setDomainMigrationBusy] = useState<'preview' | 'apply' | 'download' | null>(null);
  const [domainMigrationForm, setDomainMigrationForm] = useState({
    newDomain: '',
    serverIp: '',
    mailHost: 'mail',
    includeWww: true,
    includeApiSubdomain: false,
    apiSubdomain: 'api',
    dkimTxt: '',
  });
  const [captchaDiag, setCaptchaDiag] = useState<any>(null);
  const [captchaGuide, setCaptchaGuide] = useState<any>(null);
  const [captchaBusy, setCaptchaBusy] = useState(false);
  // Native push (FCM). Kept separate from the SMS test above because they fail
  // for completely different reasons, and telling an operator "the message
  // failed" when the phone simply never registered is the kind of ambiguity
  // that turns a five-minute setup into a support thread.
  const [pushState, setPushState] = useState<any>(null);
  const [pushBusy, setPushBusy] = useState(false);
  // Per-messenger evidence: enabled/configured alone hides a bot whose webhook
  // was never registered or whose outbox is silently failing.
  const [messengerStatus, setMessengerStatus] = useState<any[]>([]);
  const [messengerBusy, setMessengerBusy] = useState<string | null>(null);
  const [messengerResults, setMessengerResults] = useState<Record<string, any>>({});
  const [profileSetup, setProfileSetup] = useState<Record<string, any>>({});
  const backupGuide = useRef<BackupStorageGuideHandle>(null);

  const load = () => {
    setLoading(true);
    api.get<{ data: any }>('/api/settings/admin')
      .then((res) => {
        setData(res.data);
        const initial: Record<string, any> = {};
        for (const item of res.data.settings as SettingItem[]) {
          initial[item.key] = item.isSecret ? '' : item.value;
        }
        setDraft(initial);
      })
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت تنظیمات'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    api.get<{ data: any }>('/api/settings/sms/credentials').then((res) => setSmsState(res.data)).catch(() => undefined);
    api.list<any>('/api/settings/sms/logs', { limit: 10 }).then((res) => setSmsLogs(res.data)).catch(() => undefined);
    api.list<any>('/api/settings/email/logs', { limit: 10 }).then((res) => setEmailLogs(res.data)).catch(() => undefined);
    // Push diagnostics are in Notifications; loading them here means the card has
    // an answer the moment the operator opens it, instead of a "press to load".
    api.get<{ data: any }>('/api/push/diagnostics?limit=8').then((res) => setPushState(res.data)).catch(() => undefined);
  }, []);

  const settings: SettingItem[] = data?.settings ?? [];
  const groups = useMemo(() => (data?.groups ?? []).slice().sort((a: any, b: any) => a.order - b.order), [data]);

  const dirtyKeys = useMemo(
    () => settings.filter((item) => !item.isSecret && draft[item.key] !== item.value).map((item) => item.key)
      .concat(settings.filter((item) => item.isSecret && (draft[item.key] ?? '') !== '').map((item) => item.key)),
    [settings, draft],
  );

  const meliOnly = new Set(['sms.auth_mode', 'sms.username', 'sms.password', 'sms.api_key', 'sms.sender_line', 'sms.base_url', 'sms.otp_template_id', 'sms.otp_template_body', 'sms.otp_param_name', 'sms.notify_template_id', 'push.sms_fallback_template_id']);
  const groupSettings = settings.filter((item) => item.group === activeGroup && (!meliOnly.has(item.key) || draft['sms.provider'] === 'melipayamak') && (!item.key.startsWith('sms.payam_resan_') || draft['sms.provider'] === 'payam_resan'));
  const smsUnsaved = dirtyKeys.some((key) => key.startsWith('sms.') || key === 'site.name');
  const criticalDirty = settings.some((item) => item.critical && dirtyKeys.includes(item.key));

  const save = async (confirmed = false) => {
    if (dirtyKeys.length === 0) {
      notify('تغییری برای ذخیره وجود ندارد.', 'info');
      return;
    }
    if (criticalDirty && !confirmed) {
      setCriticalModal(true);
      return;
    }
    const values: Record<string, any> = {};
    for (const key of dirtyKeys) values[key] = draft[key];
    setSaving(true);
    try {
      const res = await api.put<{ data: any }>('/api/settings/admin', { values, confirmCritical: confirmed });
      notify(res.data.message ?? 'تنظیمات ذخیره شد.', 'success');
      setCriticalModal(false);
      if (dirtyKeys.some((key) => key.startsWith('landing.') || key.startsWith('broadcast.') || key === 'site.support_notice')) void reloadSite(true);
      load();
      api.get<{ data: any }>('/api/settings/sms/credentials').then((r) => setSmsState(r.data)).catch(() => undefined);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ذخیره تنظیمات', 'error');
    } finally {
      setSaving(false);
    }
  };

  const reset = async (item: SettingItem) => {
    if (!window.confirm(`مقدار «${item.label}» به پیش‌فرض بازگردانده شود؟`)) return;
    try {
      await api.post('/api/settings/admin/reset', { key: item.key });
      notify('مقدار پیش‌فرض بازگردانده شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const loadPush = async () => {
    try {
      const res = await api.get<{ data: any }>('/api/push/diagnostics?limit=8');
      setPushState(res.data);
    } catch {
      // Push may be unconfigured or the module absent on an older build; the
      // card then simply reports nothing rather than an error banner.
      setPushState(null);
    }
  };

  const sendTestPush = async () => {
    setPushBusy(true);
    try {
      const res = await api.post<{ data: any }>('/api/push/test', {});
      notify(res.data.message ?? 'درخواست ارسال شد.', res.data.sent > 0 ? 'success' : 'error');
      await loadPush();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ارسال آزمایشی ناموفق بود', 'error');
    } finally { setPushBusy(false); }
  };

  const testConnection = async () => {
    setTesting('connection');
    try {
      const res = await api.post<{ data: any }>('/api/settings/sms/test-connection');
      notify(res.data.message ?? (res.data.ok ? 'اتصال برقرار است.' : 'اتصال برقرار نشد.'), res.data.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بررسی اتصال', 'error');
    } finally { setTesting(null); }
  };

  const sendTest = async () => {
    if (!smsTestMobile) {
      notify('شماره مقصد را وارد کنید. پیامک بدون شماره مشخص ارسال نمی‌شود.', 'error');
      return;
    }
    if (!window.confirm(`پیامک آزمایشی به ${smsTestMobile} ارسال شود؟ در صورت رد قطعی ممکن است تماس صوتی جایگزین شود. این آزمون می‌تواند هزینه داشته باشد.`)) return;
    setTesting('send');
    try {
      const res = await api.post<{ data: any }>('/api/settings/sms/test-send', { mobile: smsTestMobile });
      notify(res.data.message ?? (res.data.ok ? 'پیامک ارسال شد.' : 'ارسال ناموفق بود.'), res.data.ok ? 'success' : 'error');
      api.list<any>('/api/settings/sms/logs', { limit: 10 }).then((r) => setSmsLogs(r.data)).catch(() => undefined);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ارسال پیامک', 'error');
    } finally { setTesting(null); }
  };

  const sendVoiceTest = async () => {
    if (!smsTestMobile) { notify('شماره مقصد را وارد کنید.', 'error'); return; }
    if (!window.confirm(`تماس صوتی آزمایشی به ${smsTestMobile} برقرار شود؟ این آزمون می‌تواند هزینه داشته باشد.`)) return;
    setTesting('voice');
    try {
      const res = await api.post<{ data: any }>('/api/settings/sms/test-voice', { mobile: smsTestMobile, confirm: true });
      notify(res.data.message ?? (res.data.ok ? 'درخواست تماس پذیرفته شد.' : 'تماس ناموفق بود.'), res.data.ok ? 'success' : 'error');
      api.list<any>('/api/settings/sms/logs', { limit: 10 }).then((r) => setSmsLogs(r.data)).catch(() => undefined);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در تماس آزمایشی', 'error');
    } finally { setTesting(null); }
  };

  const loadMessengerStatus = async () => {
    try {
      const res = await api.get<{ data: any }>('/api/messages/messengers/status');
      setMessengerStatus(Array.isArray(res.data?.providers) ? res.data.providers : []);
    } catch {
      // The card is evidence, not a gate: failing to read it must not break settings.
    }
  };

  const setupMessengerProfile = async (provider: 'telegram' | 'bale' | 'rubika') => {
    if (dirtyKeys.some((key) => key.startsWith('messaging.'))) {
      notify('ابتدا تنظیمات پیام‌رسان را ذخیره کنید، سپس پروفایل ربات را تنظیم کنید.', 'error');
      return;
    }
    setMessengerBusy(`profile:${provider}`);
    try {
      const res = await api.post<{ data: any }>(`/api/messages/messengers/${provider}/profile`, {});
      setProfileSetup((prev) => ({ ...prev, [provider]: res.data }));
      notify(res.data.message ?? (res.data.ok ? 'دستورها و پروفایل ثبت شد.' : 'تنظیم پروفایل کامل نشد.'), res.data.ok ? 'success' : 'error');
    } catch (err) {
      const message = err instanceof ApiFailure ? err.message : 'خطا در تنظیم پروفایل ربات';
      setProfileSetup((prev) => ({ ...prev, [provider]: { ok: false, message, steps: [], manual: [] } }));
      notify(message, 'error');
    } finally { setMessengerBusy(null); }
  };

  const testMessengerConnection = async (provider: 'telegram' | 'bale' | 'rubika') => {
    if (dirtyKeys.some((key) => key.startsWith('messaging.'))) {
      notify('ابتدا تنظیمات پیام‌رسان را ذخیره کنید، سپس اتصال و وب‌هوک را آزمایش کنید.', 'error');
      return;
    }
    setMessengerBusy(provider);
    setMessengerResults((prev) => ({ ...prev, [provider]: null }));
    try {
      const res = await api.post<{ data: any }>(`/api/messages/messengers/${provider}/test`, {});
      setMessengerResults((prev) => ({ ...prev, [provider]: res.data }));
      notify(res.data.message ?? (res.data.ok ? 'اتصال برقرار و وب‌هوک تأیید شد.' : 'اتصال یا وب‌هوک تأیید نشد.'), res.data.ok ? 'success' : 'error');
      void loadMessengerStatus();
    } catch (err) {
      const message = err instanceof ApiFailure ? err.message : 'خطا در بررسی اتصال پیام‌رسان';
      setMessengerResults((prev) => ({ ...prev, [provider]: { ok: false, message } }));
      notify(message, 'error');
    } finally { setMessengerBusy(null); }
  };

  const testEmailConnection = async () => {
    setEmailTesting('connection');
    try {
      const res = await api.post<{ data: any }>('/api/settings/email/test-connection');
      notify(res.data.message ?? (res.data.ok ? 'اتصال SMTP برقرار است.' : 'اتصال برقرار نشد.'), res.data.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بررسی اتصال', 'error');
    } finally { setEmailTesting(null); }
  };

  const sendEmailTest = async () => {
    if (!emailTestTo) {
      notify('ایمیل مقصد را وارد کنید (یا «ایمیل مقصد آزمایشی» را در تنظیمات ذخیره کنید).', 'error');
      return;
    }
    if (!window.confirm(`ایمیل آزمایشی به ${emailTestTo} ارسال شود؟`)) return;
    setEmailTesting('send');
    try {
      const res = await api.post<{ data: any }>('/api/settings/email/test-send', { to: emailTestTo });
      notify(res.data.message ?? (res.data.ok ? 'ایمیل ارسال شد.' : 'ارسال ناموفق بود.'), res.data.ok ? 'success' : 'error');
      api.list<any>('/api/settings/email/logs', { limit: 10 }).then((r) => setEmailLogs(r.data)).catch(() => undefined);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ارسال ایمیل', 'error');
    } finally { setEmailTesting(null); }
  };

  const checkDomain = async () => {
    try {
      const res = await api.get<{ data: any }>('/api/settings/domain-check');
      setDomainCheck(res.data);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بررسی دامنه', 'error');
    }
  };

  const previewDomainMigration = async () => {
    if (!domainMigrationForm.newDomain.trim()) { notify('دامنه جدید را وارد کنید.', 'error'); return; }
    setDomainMigrationBusy('preview');
    try {
      const res = await api.post<{ data: any }>('/api/settings/domain-migration/preview', domainMigrationForm);
      setDomainMigration(res.data);
      notify('پیش‌نمایش مهاجرت آماده شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ساخت پیش‌نمایش مهاجرت', 'error');
    } finally { setDomainMigrationBusy(null); }
  };

  const downloadDomainZone = async () => {
    if (!domainMigration?.zoneFile || !domainMigration?.newDomain) { notify('ابتدا پیش‌نمایش را بسازید.', 'error'); return; }
    const blob = new Blob([domainMigration.zoneFile], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${domainMigration.newDomain}.zone.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const applyDomainMigrationAction = async () => {
    if (!domainMigration) { notify('ابتدا پیش‌نمایش را بسازید.', 'error'); return; }
    if (domainMigration.userEmailConflicts?.length) { notify('ابتدا تعارض ایمیل کاربران را حل کنید.', 'error'); return; }
    const msg = `مهاجرت دامنه از «${domainMigration.oldDomain || '—'}» به «${domainMigration.newDomain}» اعمال شود؟\n\nاین کار تنظیمات دامنه/ایمیل و ایمیل کاربران را در دیتابیس سامانه بازنویسی می‌کند. DNS/SSL/Nginx/سرور ایمیل واقعی را خودکار تغییر نمی‌دهد.`;
    if (!window.confirm(msg)) return;
    const typed = window.prompt('برای تایید، عبارت APPLY_DOMAIN_MIGRATION را وارد کنید:');
    if (typed !== 'APPLY_DOMAIN_MIGRATION') { notify('اجرای مهاجرت تایید نشد.', 'error'); return; }
    setDomainMigrationBusy('apply');
    try {
      const res = await api.post<{ data: any }>('/api/settings/domain-migration/apply', {
        ...domainMigrationForm,
        confirm: 'APPLY_DOMAIN_MIGRATION',
        rewriteUserEmails: true,
        rewriteMailboxRecords: true,
      });
      notify(`مهاجرت دامنه اعمال شد. تنظیمات: ${res.data.appliedSettingKeys?.length ?? 0}، کاربران: ${res.data.rewrittenUsers ?? 0}`, 'success');
      await load();
      await previewDomainMigration();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در اعمال مهاجرت دامنه', 'error');
    } finally { setDomainMigrationBusy(null); }
  };

  const loadCaptcha = async () => {
    try {
      const res = await api.get<{ data: any }>('/api/captcha/admin/diagnostics');
      setCaptchaDiag(res.data);
      const provider = res.data?.activeProvider ?? 'basic_slider';
      const guide = await api.get<{ data: any }>(`/api/captcha/admin/guide/${provider}`).catch(() => null);
      setCaptchaGuide((guide as any)?.data?.guide ?? null);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در دریافت وضعیت کپچا', 'error');
    }
  };

  const testCaptcha = async () => {
    setCaptchaBusy(true);
    try {
      const res = await api.post<{ data: any }>('/api/captcha/admin/test', { provider: draft['captcha.provider'] || captchaDiag?.activeProvider });
      notify(res.data?.message ?? 'تست انجام شد.', res.data?.ok ? 'success' : 'error');
      await loadCaptcha();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'تست کپچا ناموفق بود', 'error');
    } finally {
      setCaptchaBusy(false);
    }
  };

  useEffect(() => { if (activeGroup === 'captcha') void loadCaptcha(); }, [activeGroup]);
  useEffect(() => { if (activeGroup === 'messaging') void loadMessengerStatus(); }, [activeGroup]);

  if (loading) return <AppShell variant="admin"><Loading rows={6} /></AppShell>;
  if (error) return <AppShell variant="admin"><ErrorState message={error} onRetry={load} /></AppShell>;

  const filteredGroups = search.trim()
    ? groups.filter((group: any) => settings.some((item) => item.group === group.code && (
      item.label.includes(search) || item.key.includes(search) || (item.hint ?? '').includes(search)
    )))
    : groups;

  return (
    <AppShell variant="admin">
      <PageHeader
        title="تنظیمات سامانه"
        description="هر گزینه توضیح، اعتبارسنجی و اثر مشخص دارد. مقادیر رمزنگاری‌شده هرگز به مرورگر ارسال نمی‌شوند."
        actions={
          <div className="flex gap-2">
            {dirtyKeys.length > 0 && <Badge tone="warning">{faNum(dirtyKeys.length)} تغییر ذخیره‌نشده</Badge>}
            <Button size="sm" loading={saving} onClick={() => save(false)} disabled={dirtyKeys.length === 0}>
              <Save className="size-4" /> ذخیره تنظیمات
            </Button>
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-[11px] text-navy-500">
        <span>آخرین تغییر: {data?.lastUpdated ? faDateTime(data.lastUpdated) : '—'}</span>
        <span>•</span>
        <span>محیط: {data?.meta?.nodeEnv}</span>
        <span>•</span>
        <span>نسخه: {data?.meta?.version}</span>
        <span>•</span>
        <span>کلید رمزنگاری: {data?.meta?.encryptionConfigured ? <CheckCircle2 className="inline size-3 text-emerald-700" /> : <XCircle className="inline size-3 text-rose-700" />}</span>
      </div>

      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <div>
          <div className="card mb-3 flex items-center gap-2 p-2">
            <Search className="size-4 text-navy-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="جست‌وجوی گزینه…" className="w-full bg-transparent py-1 text-xs outline-none" />
          </div>
          <nav className="card overflow-hidden p-1">
            {filteredGroups.map((group: any) => (
              <button key={group.code} onClick={() => setActiveGroup(group.code)}
                className={clsx('mb-0.5 flex w-full items-start gap-2 rounded-lg px-3 py-2 text-right transition',
                  activeGroup === group.code ? 'bg-brand-50 text-brand-900' : 'text-navy-600 hover:bg-surface-3')}>
                <span className="text-base leading-5">{GROUP_ICONS[group.code] ?? '⚙️'}</span>
                <span className="min-w-0">
                  <span className="block text-xs font-medium">{group.title}</span>
                  <span className="block text-[10px] leading-4 text-navy-400">{group.description}</span>
                </span>
              </button>
            ))}
            {filteredGroups.length === 0 && <p className="p-3 text-xs text-navy-400">گزینه‌ای یافت نشد.</p>}
          </nav>
        </div>

        <div className="space-y-4">
          <Card>
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-navy-900">{groups.find((g: any) => g.code === activeGroup)?.title}</h2>
                <p className="mt-0.5 text-[11px] text-navy-500">{groups.find((g: any) => g.code === activeGroup)?.description}</p>
              </div>
              <RotateCcw className="size-4 text-navy-500" />
            </div>

            {activeGroup === 'backup' && <BackupStorageGuide ref={backupGuide} unsaved={dirtyKeys.some((key) => key.startsWith('backup.'))} />}
            <div className="space-y-5">
              {activeGroup === 'landing' && <HeroSlidesEditor value={String(draft['landing.hero_slides'] ?? 'null')} onChange={(value) => setDraft((prev) => ({ ...prev, 'landing.hero_slides': value }))} onImageUploaded={(id, url, layerId) => setDraft((prev) => ({ ...prev, 'landing.hero_slides': JSON.stringify(parseHeroSlides(String(prev['landing.hero_slides'] ?? 'null')).map((slide) => slide.id !== id ? slide : layerId ? { ...slide, layers: (slide.layers ?? []).map((layer) => layer.id === layerId ? { ...layer, imageUrl: url } : layer) } : { ...slide, imageUrl: url })) }))} />}
              {groupSettings.filter((item) => !item.key.startsWith('push.sms_fallback_event_') && !item.key.startsWith('sms.payam_event_') && item.key !== 'push.sms_fallback_kinds' && item.key !== 'landing.hero_slides' && item.key !== 'sms.urgent_recipients' && item.key !== 'backup.destination' && item.key !== 'backup.remote_config' && item.key !== 'backup.verify_after_backup').map((item) => (
                <Fragment key={item.key}>
                <SettingRow
                  item={item}
                  value={draft[item.key]}
                  revealed={Boolean(revealed[item.key])}
                  onToggleReveal={() => setRevealed((prev) => ({ ...prev, [item.key]: !prev[item.key] }))}
                  onChange={(value) => setDraft((prev) => ({ ...prev, [item.key]: value }))}
                  onReset={() => reset(item)}
                  dirty={dirtyKeys.includes(item.key)}
                />
                {activeGroup === 'backup' && ({ 'backup.sftp_passphrase': 'sftp', 'backup.ftp_secure': 'ftp', 'backup.gdrive_folder_id': 'gdrive' } as Record<string, BackupDrillTarget>)[item.key] && (() => {
                  const target = ({ 'backup.sftp_passphrase': 'sftp', 'backup.ftp_secure': 'ftp', 'backup.gdrive_folder_id': 'gdrive' } as Record<string, Exclude<BackupDrillTarget, 'local'>>)[item.key]!;
                  const disabled = dirtyKeys.some(key => key.startsWith('backup.'));
                  const label = target === 'gdrive' ? 'Google Drive' : target === 'sftp' ? 'SFTP' : 'FTPS';
                  const showResult = () => document.getElementById('backup-test-results')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  return <div className="flex flex-wrap gap-2 rounded-xl bg-brand-50 p-3">
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => { backupGuide.current?.test(target); showResult(); }}>آزمایش اتصال {label}</Button>
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => { backupGuide.current?.runDrill(target); showResult(); }}>تست کامل {label}</Button>
                  </div>;
                })()}
                </Fragment>
              ))}
              {groupSettings.length === 0 && <EmptyState title="گزینه‌ای در این بخش نیست" />}
            </div>
          </Card>

          {activeGroup === 'messaging' && <div className="space-y-4">
            {(['telegram', 'bale', 'rubika'] as const).map((provider) => {
              const info = messengerStatus.find((item) => item.provider === provider) ?? null;
              const result = messengerResults[provider] ?? null;
              const label = provider === 'telegram' ? 'تلگرام' : provider === 'bale' ? 'بله' : 'روبیکا';
              const blocked = dirtyKeys.some((key) => key.startsWith('messaging.'));
              return <Card key={provider}>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="max-w-2xl space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-bold text-navy-900">ربات {label}</h2>
                      {info ? <>
                        <Badge tone={info.enabled ? 'success' : 'default'}>{info.enabled ? 'فعال' : 'خاموش در تنظیمات'}</Badge>
                        <Badge tone={info.configured ? 'success' : 'danger'}>{info.configured ? 'توکن ذخیره شده' : 'توکن ندارد'}</Badge>
                        {info.username && <span className="text-xs text-navy-500" dir="ltr">@{info.username}</span>}
                      </> : <span className="text-xs text-navy-500">وضعیت در دسترس نیست</span>}
                    </div>
                    {info && <div className="grid gap-2 text-xs leading-6 text-navy-700 sm:grid-cols-2">
                      <p>آخرین پیام دریافتی: <span className="font-semibold">{info.lastInboundAt ? faDateTime(info.lastInboundAt) : 'هنوز پیامی نرسیده'}</span></p>
                      <p>آخرین ارسال موفق: <span className="font-semibold">{info.lastSentAt ? faDateTime(info.lastSentAt) : 'هنوز ارسالی ثبت نشده'}</span></p>
                      <p>در صف ارسال: <span className="font-semibold">{faNum(info.queued ?? 0)}</span> — ناموفق: <span className="font-semibold">{faNum(info.failed ?? 0)}</span></p>
                      <p>آخرین خطا: <span className={clsx('font-semibold', info.lastError ? 'text-rose-700' : 'text-navy-700')}>{info.lastError ? `${faDateTime(info.lastError.at)} — ${info.lastError.message}` : 'خطای ثبت‌شده‌ای نیست'}</span></p>
                    </div>}
                    <p className="text-xs leading-6 text-navy-500">این آزمون توکن را بررسی می‌کند، نشانی وب‌هوک را ثبت یا تأیید می‌کند و صف/خطای تحویل را نشان می‌دهد. «فعال» بودن تنظیمات به‌تنهایی یعنی ربات پیام می‌گیرد نیست.</p>
                    {(info?.limitations ?? []).map((line: string) => <p key={line} className="rounded-xl bg-amber-50 p-2 text-xs leading-6 text-amber-900">محدودیت واقعی این پیام‌رسان: {line}</p>)}
                    {result && <div className={clsx('rounded-xl p-3 text-xs leading-6', result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800')}>
                      <p className="font-semibold">{result.message}</p>
                      {result.webhookUrl && <p className="mt-1 break-all font-mono text-[11px]">وب‌هوک: {result.webhookUrl}</p>}
                    </div>}
                    {profileSetup[provider] && <div className="rounded-xl bg-surface-3 p-3 text-xs leading-6 text-navy-800">
                      <p className="font-semibold">{profileSetup[provider].message}</p>
                      {(profileSetup[provider].steps ?? []).map((step: any) => <p key={step.step} className={step.ok ? 'text-emerald-700' : 'text-rose-700'}>{step.ok ? '✓' : '✗'} {step.step}{step.error ? ` — ${step.error}` : ''}</p>)}
                      {(profileSetup[provider].manual ?? []).map((line: string) => <p key={line} className="mt-1 text-amber-900">• {line}</p>)}
                    </div>}
                  </div>
                  <div className="flex flex-col gap-2">
                    <Button size="sm" loading={messengerBusy === provider} disabled={blocked} onClick={() => void testMessengerConnection(provider)}>
                      <TestTube2 className="size-4" /> بررسی توکن و ثبت وب‌هوک
                    </Button>
                    <Button size="sm" variant="ghost" loading={messengerBusy === `profile:${provider}`} disabled={blocked} onClick={() => void setupMessengerProfile(provider)}>
                      <Bot className="size-4" /> تنظیم پروفایل، دستورها و منو
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void loadMessengerStatus()}>به‌روزرسانی وضعیت</Button>
                  </div>
                </div>
              </Card>;
            })}
          </div>}

          {activeGroup === 'notifications' && <Card>
            <h2 className="mb-2 font-bold text-navy-900">رویدادهای پیامک پشتیبان اعلان</h2>
            <p className="mb-4 text-xs text-navy-500">مستقل از پیامک مستقیم؛ فقط پس از گذشت مهلت و ثبت‌نشدن رسید اعلان. برای پیام‌رسان فعلاً غیرفعال است. در ملی‌پیامک متن اعلان به الگوی پشتیبان فرستاده می‌شود؛ از نبود اطلاعات محرمانه اطمینان حاصل کنید. فعال‌سازی ممکن است هزینه داشته باشد. انتخاب‌ها را با دکمه ذخیره تنظیمات ذخیره کنید.</p>
            <div className="space-y-4">{groupSettings.filter((item) => item.key.startsWith('push.sms_fallback_event_')).map((item) => <SettingRow key={item.key} item={item} value={draft[item.key]} revealed={false} onToggleReveal={() => undefined} onChange={(value) => setDraft((prev) => ({ ...prev, [item.key]: value }))} onReset={() => reset(item)} dirty={dirtyKeys.includes(item.key)} />)}</div>
          </Card>}

          {activeGroup === 'assistant' && (
            <AssistantPolicyPanel
              values={draft}
              settings={settings as SettingItem[]}
            />
          )}

          {activeGroup === 'broadcasts' && user?.roleCode === 'super_admin' && <><BroadcastPush values={draft} unsaved={dirtyKeys.some((key) => key.startsWith('broadcast.') || key === 'app.announcement' || key === 'site.support_notice')} /><BroadcastQueue /><SmsCampaigns /></>}
          {activeGroup === 'sms' && (draft['sms.provider'] === 'melipayamak' || draft['sms.provider'] === 'payam_resan') && <SmsTemplatesPanel key={String(draft['sms.provider'])} provider={draft['sms.provider'] as 'melipayamak' | 'payam_resan'} notify={notify} />}

          {activeGroup === 'notifications' && <NotificationCenter />}

          {activeGroup === 'notifications' && (
            <Card>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 font-bold text-navy-900">
                  <BellRing className="size-4 text-accent" /> اعلان لحظه‌ای گوشی (Firebase)
                </h2>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={loadPush}>به‌روزرسانی وضعیت</Button>
                  <Button size="sm" loading={pushBusy} onClick={sendTestPush}>ارسال آزمایشی</Button>
                </div>
              </div>
              <p className="mb-3 text-[11px] leading-5 text-navy-500">
                این ارسال از سمت سرور انجام می‌شود، پس اگر گوشی مشتری برنامه را بسته باشد هم باید اعلان برسد.
                اگر رسید، مسیر «اعلان وقتی برنامه بسته است» سالم است؛ اگر نرسید، علت در همین کارت نوشته می‌شود.
                «اعلان لحظه‌ای» گوشی‌هایی است که توکن Firebase دارند؛ «دریافت از داخل برنامه» گوشی‌هایی که
                سرویس گوگل روی‌شان در دسترس نیست و اعلان را با چند دقیقه تأخیر، از خود برنامه می‌گیرند —
                این گوشی‌ها هم ثبت‌شده‌اند و اعلان‌ها را می‌بینند.
              </p>
              {!pushState && (
                <p className="text-sm text-navy-400">
                  برای دیدن وضعیت، «به‌روزرسانی وضعیت» را بزنید. اگر خالی ماند، سرور نسخهٔ قدیمی است.
                </p>
              )}
              {pushState && (
                <>
                  <div className="mb-3 flex flex-wrap gap-2 text-[11px]">
                    <Badge tone={pushState.enabled ? 'success' : 'warning'}>
                      ارسال: {pushState.enabled ? 'فعال' : 'غیرفعال'}
                    </Badge>
                    <Badge tone={pushState.credentialsOk ? 'success' : 'danger'}>
                      کلید حساب سرویس: {pushState.credentialsOk ? 'معتبر' : 'نامعتبر یا خالی'}
                    </Badge>
                    <Badge tone="info">پروژه: {pushState.project || '—'}</Badge>
                    <Badge tone={pushState.devices > 0 ? 'info' : 'default'}>
                      گوشی ثبت‌شده: {faNum(pushState.devices ?? 0)}
                    </Badge>
                    {/* "Registered" is not one fact. A phone with a Firebase
                        token can be pushed to instantly; a phone whose Firebase
                        token never arrived (no Play services, filtered network)
                        still receives every notice from the feed a few minutes
                        later. Showing only the total is what let this card say
                        «گوشی ثبت‌شده: ۱» while every send reported NO_DEVICE. */}
                    <Badge tone={(pushState.fcmDevices ?? 0) > 0 ? 'success' : 'default'}>
                      اعلان لحظه‌ای (Firebase): {faNum(pushState.fcmDevices ?? 0)}
                    </Badge>
                    <Badge tone={(pushState.feedDevices ?? 0) > 0 ? 'warning' : 'default'}>
                      دریافت از داخل برنامه: {faNum(pushState.feedDevices ?? 0)}
                    </Badge>
                    {pushState.endpointOverride && <Badge tone="warning">نشانی واسط فعال</Badge>}
                  </div>
                  {pushState.problem && (
                    <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
                      {pushState.problem}
                    </p>
                  )}
                  {pushState.credentialsError && (
                    <p className="mb-3 rounded-xl bg-rose-50 px-3 py-2 text-[11px] leading-5 text-rose-900" dir="ltr">
                      {pushState.credentialsError}
                    </p>
                  )}
                  {(pushState.recent ?? []).length === 0 ? (
                    <p className="text-[11px] text-navy-400">هنوز ارسالی ثبت نشده است.</p>
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead><tr><th>زمان</th><th>نتیجه</th><th>کد خطا</th><th>توکن</th></tr></thead>
                        <tbody>
                          {(pushState.recent ?? []).map((row: any) => (
                            <tr key={row.id}>
                              <td className="text-[11px]">{faDateTime(row.at)}</td>
                              <td className="text-[11px]">
                                {row.ok ? <span className="text-emerald-700">تحویل شد</span>
                                  : <span className="text-rose-700">ناموفق</span>}
                              </td>
                              <td className="text-[11px]" dir="ltr">{row.errorCode || '—'}</td>
                              <td className="text-[11px]" dir="ltr">…{row.tokenTail || ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          {activeGroup === 'sms' && (
            <Card>
              <h2 className="mb-1 flex items-center gap-2 font-bold text-navy-900"><MessageSquare className="size-4 text-accent" /> آزمون سرویس پیامک</h2>
              <p className="mb-3 text-[11px] leading-5 text-navy-500">
                ارسال فقط با شماره مقصد مشخص و با هزینه احتمالی انجام می‌شود. کد آزمایشی قابل استفاده برای ورود نیست. اعتبارنامه‌ها در سرور ذخیره و رمزنگاری می‌شوند.
              </p>

              <div className="mb-3 flex flex-wrap gap-2 text-[11px]">
                <Badge tone={smsState?.enabled ? 'success' : 'default'}>ارسال: {smsState?.enabled ? 'فعال' : 'غیرفعال'}</Badge>
                <Badge tone="info">ارائه‌دهنده: {SMS_PROVIDER_LABELS[smsState?.provider] ?? smsState?.provider ?? '—'}</Badge>
                {smsState?.provider === 'melipayamak' && <Badge tone="info">روش احراز: {smsState?.authMode ?? '—'}</Badge>}
                <Badge tone={smsState?.hasPassword || smsState?.hasApiKey ? 'success' : 'warning'}>
                  اعتبارنامه: {smsState?.hasPassword || smsState?.hasApiKey ? 'ثبت شده' : 'ثبت نشده'}
                </Badge>
                <Badge tone="default">خط ارسال: {smsState?.senderLine ?? '—'}</Badge>
                {smsState?.provider === 'melipayamak' && <Badge tone="default">کد الگو: {smsState?.otpTemplate || '—'}</Badge>}
              </div>

              {smsUnsaved && <p className="mb-2 text-xs text-amber-700">ابتدا تغییرات تنظیمات مؤثر را ذخیره کنید؛ آزمون از تنظیمات ذخیره‌شده استفاده می‌کند.</p>}
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button size="sm" variant="ghost" loading={testing === 'connection'} disabled={smsUnsaved || Boolean(testing)} onClick={testConnection}>
                  <TestTube2 className="size-4" /> بررسی اتصال
                </Button>
                <Input value={smsTestMobile} onChange={(e) => setSmsTestMobile(e.target.value)} placeholder="09123456789" dir="ltr" className="text-left sm:w-44" />
                <Button size="sm" loading={testing === 'send'} onClick={sendTest} disabled={!smsTestMobile || smsUnsaved || Boolean(testing)}>آزمایش پیامک کد ورود</Button>
                {draft['sms.provider'] === 'payam_resan' && <Button size="sm" variant="ghost" loading={testing === 'voice'} onClick={sendVoiceTest} disabled={!smsTestMobile || smsUnsaved || Boolean(testing)}>آزمایش تماس صوتی</Button>}
              </div>

              {smsLogs.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1 text-xs font-semibold text-navy-800">آخرین ارسال‌ها</p>
                  <div className="table-wrap">
                    <table className="table">
                      <thead><tr><th>زمان</th><th>مقصد</th><th>نوع</th><th>وضعیت</th></tr></thead>
                      <tbody>
                        {/* Columns come from `GET /api/settings/sms/logs`: `mobile` is already
                            server-masked and `purpose` is the OTP kind or event the row was written for. */}
                        {smsLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="text-[11px]">{faDateTime(log.createdAt ?? log.created_at)}</td>
                            <td dir="ltr" className="text-left text-[11px]">{log.mobile || '—'}</td>
                            <td className="text-[11px]">{SMS_PURPOSE_LABELS[log.purpose] ?? log.purpose ?? '—'}</td>
                            <td className="text-[11px]">
                              {log.status === 'sent' || log.success
                                ? <span className="text-emerald-700">پذیرفته شد</span>
                                : log.status === 'skipped'
                                  ? <span className="text-amber-700">بدون ارسال — {log.error ?? 'رد شد'}</span>
                                  : <span className="text-rose-700">{log.error ?? 'ناموفق'}</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </Card>
          )}

          {activeGroup === 'email' && (
            <Card>
              <h2 className="mb-1 flex items-center gap-2 font-bold text-navy-900"><TestTube2 className="size-4 text-accent" /> آزمون سرویس ایمیل</h2>
              <p className="mb-3 text-[11px] leading-5 text-navy-500">
                ارسال فقط با مقصد مشخص انجام می‌شود. رمز SMTP در سرور رمزنگاری می‌شود. بدون هاست SMTP، حالت شبیه‌ساز توسعه فعال است و ارسال واقعی انجام نمی‌شود.
                برای Gmail از «App Password» استفاده کنید، نه رمز اصلی حساب.
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button size="sm" variant="ghost" loading={emailTesting === 'connection'} onClick={testEmailConnection}>
                  <TestTube2 className="size-4" /> بررسی اتصال SMTP
                </Button>
                <Input value={emailTestTo} onChange={(e) => setEmailTestTo(e.target.value)} placeholder="inbox@example.com" dir="ltr" className="text-left sm:w-56" />
                <Button size="sm" loading={emailTesting === 'send'} onClick={sendEmailTest}>ارسال ایمیل آزمایشی</Button>
              </div>
              {emailLogs.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1 text-xs font-semibold text-navy-800">آخرین ارسال‌ها</p>
                  <div className="table-wrap">
                    <table className="table">
                      <thead><tr><th>زمان</th><th>مقصد</th><th>نوع</th><th>وضعیت</th></tr></thead>
                      <tbody>
                        {emailLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="text-[11px]">{faDateTime(log.createdAt)}</td>
                            <td dir="ltr" className="text-left text-[11px]">{log.to}</td>
                            <td className="text-[11px]">{log.purpose}</td>
                            <td className="text-[11px]">
                              {log.status === 'sent' ? <span className="text-emerald-700">پذیرفته شد</span>
                                : log.status === 'skipped' ? <span className="text-amber-700">{log.error ?? 'رد شد'}</span>
                                : <span className="text-rose-700">{log.error ?? 'ناموفق'}</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </Card>
          )}

          {activeGroup === 'email' && <MailboxesCard />}

          {activeGroup === 'domain' && (
            <>
            <Card>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-bold text-navy-900"><Globe className="size-4 text-accent" /> بررسی اتصال دامنه</h2>
                <Button size="sm" variant="ghost" onClick={checkDomain}>اجرای بررسی</Button>
              </div>
              <p className="mb-3 text-[11px] leading-5 text-navy-500">
                این بررسی دامنه نمی‌خرد و DNS را تغییر نمی‌دهد؛ فقط سازگاری تنظیمات و دسترسی HTTPS را می‌سنجد.
              </p>
              {!domainCheck && <p className="text-sm text-navy-400">برای مشاهده نتیجه، دکمه «اجرای بررسی» را بزنید.</p>}
              {domainCheck && (
                <div className="space-y-2">
                  {domainCheck.checks.map((check: any) => (
                    <div key={check.key} className="flex items-start gap-2 rounded-xl bg-surface-3 px-3 py-2">
                      {check.status === 'ok' ? <CheckCircle2 className="mt-0.5 size-4 text-emerald-700" />
                        : check.status === 'warning' ? <AlertTriangle className="mt-0.5 size-4 text-amber-700" />
                          : <XCircle className="mt-0.5 size-4 text-rose-700" />}
                      <div>
                        <p className="text-xs font-medium text-navy-900">{check.label}</p>
                        <p className="text-[11px] text-navy-500">{check.message}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card>
              <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 font-bold text-navy-900"><Globe className="size-4 text-accent" /> مهاجرت دامنه (آماده‌سازی انتقال)</h2>
                  <p className="mt-1 text-[11px] leading-5 text-navy-500">
                    این ابزار برای انتقال تمیز از دامنه موقت به دامنه اصلی است: پیش‌نمایش تغییرات، ساخت فایل DNS (BIND/Cloudflare import)، و اعمال بازنویسی تنظیمات/ایمیل کاربران داخل سامانه.
                    DNS، SSL، Nginx و صندوق‌های واقعی سرور ایمیل را خودکار تغییر نمی‌دهد.
                  </p>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-navy-700">دامنه جدید</span>
                  <Input dir="ltr" className="text-left" placeholder="example.ir" value={domainMigrationForm.newDomain} onChange={(e) => setDomainMigrationForm((p) => ({ ...p, newDomain: e.target.value }))} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-navy-700">IP سرور (برای رکوردهای A)</span>
                  <Input dir="ltr" className="text-left" placeholder="203.0.113.10" value={domainMigrationForm.serverIp} onChange={(e) => setDomainMigrationForm((p) => ({ ...p, serverIp: e.target.value }))} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-navy-700">هاست ایمیل (پیش‌فرض mail)</span>
                  <Input dir="ltr" className="text-left" placeholder="mail" value={domainMigrationForm.mailHost} onChange={(e) => setDomainMigrationForm((p) => ({ ...p, mailHost: e.target.value }))} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-navy-700">زیردامنه API (اختیاری)</span>
                  <Input dir="ltr" className="text-left" placeholder="api" value={domainMigrationForm.apiSubdomain} onChange={(e) => setDomainMigrationForm((p) => ({ ...p, apiSubdomain: e.target.value }))} />
                </label>
              </div>

              <div className="mt-3 flex flex-wrap gap-4 text-xs text-navy-700">
                <label className="flex items-center gap-2"><input type="checkbox" checked={domainMigrationForm.includeWww} onChange={(e) => setDomainMigrationForm((p) => ({ ...p, includeWww: e.target.checked }))} />رکورد www</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={domainMigrationForm.includeApiSubdomain} onChange={(e) => setDomainMigrationForm((p) => ({ ...p, includeApiSubdomain: e.target.checked }))} />رکورد API</label>
              </div>

              <label className="mt-3 block">
                <span className="mb-1 block text-xs font-medium text-navy-700">DKIM TXT (اختیاری؛ اگر خالی باشد placeholder گذاشته می‌شود)</span>
                <textarea className="min-h-[88px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-xs text-navy-800 dark:border-line dark:bg-surface" dir="ltr" placeholder={'v=DKIM1; h=sha256; k=rsa; p=...'} value={domainMigrationForm.dkimTxt} onChange={(e) => setDomainMigrationForm((p) => ({ ...p, dkimTxt: e.target.value }))} />
              </label>

              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="soft" loading={domainMigrationBusy === 'preview'} onClick={previewDomainMigration}>پیش‌نمایش مهاجرت + ساخت فایل DNS</Button>
                <Button size="sm" variant="ghost" disabled={!domainMigration?.zoneFile} onClick={downloadDomainZone}>دانلود فایل Zone</Button>
                <Button size="sm" variant="danger" loading={domainMigrationBusy === 'apply'} disabled={!domainMigration || (domainMigration.userEmailConflicts?.length ?? 0) > 0} onClick={applyDomainMigrationAction}>اعمال مهاجرت در سامانه</Button>
              </div>

              {domainMigration && (
                <div className="mt-4 space-y-4">
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs"><p className="text-navy-500">دامنه فعلی</p><p className="mt-1 font-semibold text-navy-900" dir="ltr">{domainMigration.oldDomain || '—'}</p></div>
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs"><p className="text-navy-500">دامنه جدید</p><p className="mt-1 font-semibold text-navy-900" dir="ltr">{domainMigration.newDomain || '—'}</p></div>
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs"><p className="text-navy-500">تغییر تنظیمات</p><p className="mt-1 font-semibold text-navy-900">{faNum(domainMigration.settingChanges?.length ?? 0)}</p></div>
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs"><p className="text-navy-500">ایمیل کاربران قابل بازنویسی</p><p className="mt-1 font-semibold text-navy-900">{faNum(domainMigration.userEmailMigrations?.length ?? 0)}</p></div>
                  </div>

                  {Array.isArray(domainMigration.warnings) && domainMigration.warnings.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-3">
                      <p className="text-xs font-semibold text-amber-900">هشدارهای مهم</p>
                      <ul className="mt-2 list-disc space-y-1 pr-5 text-[11px] leading-5 text-amber-900">
                        {domainMigration.warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}
                      </ul>
                    </div>
                  )}

                  {Array.isArray(domainMigration.userEmailConflicts) && domainMigration.userEmailConflicts.length > 0 && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-3">
                      <p className="text-xs font-semibold text-rose-900">تعارض ایمیل کاربران (باید قبل از اعمال حل شود)</p>
                      <div className="mt-2 space-y-1 text-[11px] text-rose-900">
                        {domainMigration.userEmailConflicts.slice(0, 20).map((c: any) => (
                          <div key={c.id} dir="ltr" className="text-left">{c.from} {'->'} {c.to} — {c.conflict}</div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <p className="mb-1 text-xs font-semibold text-navy-800">تنظیماتی که تغییر می‌کنند</p>
                    <div className="max-h-56 overflow-auto rounded-xl border border-slate-200">
                      <table className="table">
                        <thead><tr><th>کلید</th><th>از</th><th>به</th><th>دلیل</th></tr></thead>
                        <tbody>
                          {(domainMigration.settingChanges || []).map((c: any) => (
                            <tr key={c.key}>
                              <td className="text-[11px]" dir="ltr">{c.key}</td>
                              <td className="text-[11px]" dir="ltr">{c.from || '—'}</td>
                              <td className="text-[11px]" dir="ltr">{c.to || '—'}</td>
                              <td className="text-[11px]">{c.reason}</td>
                            </tr>
                          ))}
                          {(!domainMigration.settingChanges || domainMigration.settingChanges.length === 0) && (
                            <tr><td colSpan={4} className="text-[11px] text-navy-500">تغییر تنظیماتی شناسایی نشد.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <p className="mb-1 text-xs font-semibold text-navy-800">بازنویسی ایمیل کاربران (دامنه قدیم → جدید)</p>
                    <div className="max-h-48 overflow-auto rounded-xl border border-slate-200">
                      <table className="table">
                        <thead><tr><th>کاربر</th><th>ایمیل فعلی</th><th>ایمیل جدید</th></tr></thead>
                        <tbody>
                          {(domainMigration.userEmailMigrations || []).slice(0, 100).map((u: any) => (
                            <tr key={u.id}>
                              <td className="text-[11px]">{u.fullName || u.id}</td>
                              <td className="text-[11px]" dir="ltr">{u.from}</td>
                              <td className="text-[11px]" dir="ltr">{u.to}</td>
                            </tr>
                          ))}
                          {(!domainMigration.userEmailMigrations || domainMigration.userEmailMigrations.length === 0) && (
                            <tr><td colSpan={3} className="text-[11px] text-navy-500">کاربری با ایمیل دامنه قدیم پیدا نشد.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <p className="mb-1 text-xs font-semibold text-navy-800">رکوردهای صندوق ایمیل در DB سامانه</p>
                    <div className="max-h-40 overflow-auto rounded-xl border border-slate-200">
                      <table className="table">
                        <thead><tr><th>آدرس فعلی</th><th>عملیات</th></tr></thead>
                        <tbody>
                          {(domainMigration.mailboxes || []).slice(0, 100).map((m: any) => (
                            <tr key={m.id || m.address}>
                              <td className="text-[11px]" dir="ltr">{m.address}</td>
                              <td className="text-[11px]">{m.willDelete ? 'حذف رکورد قدیمی (نام کاربری جدید دستی ساخته می‌شود)' : 'بدون تغییر'}</td>
                            </tr>
                          ))}
                          {(!domainMigration.mailboxes || domainMigration.mailboxes.length === 0) && (
                            <tr><td colSpan={2} className="text-[11px] text-navy-500">رکورد صندوقی در DB سامانه نیست.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <p className="mb-1 text-xs font-semibold text-navy-800">فایل DNS Zone (قابل دانلود / Import)</p>
                    <textarea readOnly className="min-h-[220px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left font-mono text-[11px] text-navy-800" dir="ltr" value={domainMigration.zoneFile || ''} />
                  </div>

                  <div>
                    <p className="mb-1 text-xs font-semibold text-navy-800">چک‌لیست اجرای تمیز</p>
                    <ul className="list-disc space-y-1 pr-5 text-[11px] leading-5 text-navy-600">
                      {(domainMigration.checklist || []).map((item: string, i: number) => <li key={i}>{item}</li>)}
                    </ul>
                  </div>
                </div>
              )}
            </Card>
            </>
          )}

          {activeGroup === 'captcha' && (
            <Card>
              <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 font-bold text-navy-900"><ShieldCheck className="size-4 text-accent" /> وضعیت کپچا و تست اتصال</h2>
                  <p className="mt-1 text-[11px] leading-5 text-navy-500">ورود کارکنان همیشه با کپچای تعاملی محافظت می‌شود. برای مشتریان، حالت پیشفرض فقط هنگام رفتار مشکوک است.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" onClick={loadCaptcha}>به‌روزرسانی وضعیت</Button>
                  <Button size="sm" variant="soft" loading={captchaBusy} onClick={testCaptcha}>تست اتصال/پیکربندی</Button>
                </div>
              </div>
              {!captchaDiag ? <p className="text-sm text-navy-400">در حال دریافت وضعیت...</p> : (
                <div className="space-y-3">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs">
                      <p className="text-navy-500">ارائه‌دهنده فعال</p>
                      <p className="mt-1 font-semibold text-navy-900">{captchaDiag.activeProviderLabel || captchaDiag.activeProvider}</p>
                    </div>
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs">
                      <p className="text-navy-500">وضعیت پیکربندی</p>
                      <p className={clsx('mt-1 font-semibold', captchaDiag.configured ? 'text-emerald-700' : 'text-rose-700')}>
                        {captchaDiag.configured ? 'آماده' : (captchaDiag.reason || 'نیازمند تنظیم')}
                      </p>
                    </div>
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs">
                      <p className="text-navy-500">سیاست کارکنان</p>
                      <p className="mt-1 font-semibold text-navy-900">همیشه فعال (اجباری)</p>
                    </div>
                    <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs">
                      <p className="text-navy-500">سیاست مشتریان</p>
                      <p className="mt-1 font-semibold text-navy-900">{captchaDiag.customerMode === 'always' ? 'همیشه فعال' : 'فقط هنگام رفتار مشکوک'}</p>
                    </div>
                  </div>
                  {captchaDiag.statsLastHour && (
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] text-navy-600 dark:border-line dark:bg-surface">
                      آمار ۱ ساعت اخیر: کل {faNum(captchaDiag.statsLastHour.total)}، موفق {faNum(captchaDiag.statsLastHour.solved)}، ناموفق {faNum(captchaDiag.statsLastHour.failed)}، منقضی {faNum(captchaDiag.statsLastHour.expired)}
                    </div>
                  )}
                  {(captchaDiag.activeProvider === 'basic_slider') && (
                    <div className="rounded-xl bg-emerald-50 px-3 py-3 text-[11px] leading-6 text-emerald-900 ring-1 ring-emerald-200">
                      حالت Basic فعال است: پازل کشیدنی داخلی، رایگان، بدون وابستگی خارجی و بدون ارسال داده کاربر به سرویس شخص ثالث. این حالت برای جلوگیری از ورود خودکار ساده مناسب است؛ برای حفاظت پیشرفته‌تر در برابر بات‌های حرفه‌ای، حالت Premium را با کلید واقعی فعال کنید.
                    </div>
                  )}
                  {captchaGuide && (
                    <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4">
                      <p className="text-sm font-bold text-navy-900">راهنمای اتصال {captchaGuide.label || 'Arcaptcha'}</p>
                      <p className="mt-1 text-[11px] text-navy-600">راهنما بر اساس اطلاعات رسمی سرویس است. قبل از خرید/فعال‌سازی واقعی، قیمت و محدودیت‌ها را در سایت رسمی بررسی کنید.</p>
                      <div className="mt-3 grid gap-2 text-[11px] sm:grid-cols-2">
                        <a className="rounded-xl bg-white px-3 py-2 text-indigo-700 ring-1 ring-indigo-100 hover:bg-indigo-50 dark:bg-surface dark:ring-line" href={captchaGuide.website} target="_blank" rel="noreferrer">سایت رسمی</a>
                        <a className="rounded-xl bg-white px-3 py-2 text-indigo-700 ring-1 ring-indigo-100 hover:bg-indigo-50 dark:bg-surface dark:ring-line" href={captchaGuide.docs} target="_blank" rel="noreferrer">مستندات رسمی</a>
                        <a className="rounded-xl bg-white px-3 py-2 text-indigo-700 ring-1 ring-indigo-100 hover:bg-indigo-50 dark:bg-surface dark:ring-line" href={captchaGuide.dashboard} target="_blank" rel="noreferrer">داشبورد/مدیریت کلید</a>
                        <a className="rounded-xl bg-white px-3 py-2 text-indigo-700 ring-1 ring-indigo-100 hover:bg-indigo-50 dark:bg-surface dark:ring-line" href={captchaGuide.officialPurchaseAndSignup} target="_blank" rel="noreferrer">ثبت‌نام/خرید (رسمی)</a>
                      </div>
                      <div className="mt-3 grid gap-3 md:grid-cols-2">
                        <div>
                          <p className="text-xs font-semibold text-navy-900">مراحل اتصال</p>
                          <ol className="mt-1 list-decimal space-y-1 pr-5 text-[11px] leading-5 text-navy-700">
                            {(captchaGuide.steps || []).map((s: string) => <li key={s}>{s}</li>)}
                          </ol>
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-navy-900">خطاهای رایج</p>
                          <ul className="mt-1 space-y-1 text-[11px] leading-5 text-navy-700">
                            {(captchaGuide.commonErrors || []).map((s: string) => <li key={s}>• {s}</li>)}
                          </ul>
                        </div>
                      </div>
                      <div className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900 ring-1 ring-amber-200">
                        هزینه/پلن/محدودیت‌ها ممکن است تغییر کند؛ قبل از خرید در سایت رسمی بررسی کنید. پیشخوان بدون تأیید شما خرید یا فعال‌سازی پرداختی انجام نمی‌دهد.
                      </div>
                    </div>
                  )}
                  <div className="rounded-xl bg-surface-3 px-3 py-3 text-[11px] leading-6 text-navy-600">
                    <p className="font-semibold text-navy-800">نکته امنیتی</p>
                    <p>کلیدهای محرمانه فقط در سرور ذخیره می‌شوند و در پاسخ API یا لاگ نمایش داده نمی‌شوند. اگر کپچا برای ورود الزامی باشد و سرویس در دسترس نباشد، ورود به‌صورت ایمن متوقف می‌شود (Fail-closed).</p>
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      </div>

      <Modal open={criticalModal} onClose={() => setCriticalModal(false)} title="تأیید تغییر تنظیمات حساس"
        footer={<><Button variant="ghost" onClick={() => setCriticalModal(false)}>انصراف</Button><Button variant="danger" loading={saving} onClick={() => save(true)}>تأیید و ذخیره</Button></>}>
        <div className="space-y-3 text-sm leading-7">
          <div className="flex items-start gap-2 rounded-xl bg-rose-50 p-3 text-xs text-rose-900">
            <ShieldAlert className="mt-0.5 size-4 shrink-0" />
            یکی از گزینه‌های در حال تغییر، روی ورود کاربران یا امنیت سامانه اثر مستقیم دارد.
          </div>
          <p className="text-xs text-navy-600">
            پیش از تغییر روش ورود، مطمئن شوید حداقل یک راه ورود برای مدیر کل فعال می‌ماند. در صورت اشتباه،
            مقدار قبلی را می‌توانید از همین صفحه بازگردانید.
          </p>
          <ul className="space-y-1 text-[11px] text-navy-600">
            {settings.filter((item) => item.critical && dirtyKeys.includes(item.key)).map((item) => (
              <li key={item.key}>• <span className="font-medium">{item.label}</span> ({item.key})</li>
            ))}
          </ul>
        </div>
      </Modal>
    </AppShell>
  );
}

export function SmsTemplatesPanel({ notify, provider }: { provider: 'melipayamak' | 'payam_resan'; notify: (message: string, type: 'success' | 'error' | 'info') => void }) {
  const [templates, setTemplates] = useState<any[]>([]);
  const [groupDrafts, setGroupDrafts] = useState<Record<string, {bodyId: string; patternText: string}>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [audience, setAudience] = useState('all');
  const [testMobile, setTestMobile] = useState('');
  const [testingAll, setTestingAll] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);

  const load = () => api.get<{ data: any[] }>('/api/settings/sms/templates', {provider})
    .then((res) => {
      setTemplates(res.data);
      const grouped = new Map<string, any[]>();
      for (const item of res.data) grouped.set(item.groupCode, [...(grouped.get(item.groupCode) ?? []), item]);
      setGroupDrafts(Object.fromEntries([...grouped.entries()].map(([code, rows]) => {
        const configured = rows.find((row) => row.bodyId || row.patternText) ?? rows[0];
        return [code, {bodyId: configured?.bodyId ?? '', patternText: configured?.patternText ?? ''}];
      })));
      setError('');
    })
    .catch((err) => setError(err instanceof ApiFailure ? err.message : 'بارگذاری الگوها ناموفق بود.'))
    .finally(() => setLoading(false));
  useEffect(() => { load(); }, [provider]);

  const saveGroup = async (groupCode: string) => {
    const draft = groupDrafts[groupCode];
    if (!draft) return;
    setSaving(`group:${groupCode}`);
    try {
      const result = await api.put<{ data: any[] }>(`/api/settings/sms/template-groups/${encodeURIComponent(groupCode)}`, {...draft, provider});
      const updated = new Map(result.data.map((item) => [item.eventCode, item]));
      setTemplates((items) => items.map((item) => updated.get(item.eventCode) ?? item));
      notify('الگوی اختصاصی رویداد ذخیره شد؛ وضعیت فعال/غیرفعال آن تغییر نکرد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ذخیره الگوی رویداد ناموفق بود.', 'error');
    } finally { setSaving(null); }
  };

  const toggleEvent = async (eventCode: string, enabled: boolean) => {
    setSaving(`event:${eventCode}`);
    try {
      const result = await api.put<{ data: any }>(`/api/settings/sms/templates/${encodeURIComponent(eventCode)}/enabled`, {enabled, provider});
      setTemplates((items) => items.map((item) => item.eventCode === eventCode ? result.data : item));
      notify(enabled ? 'این رویداد پیامکی فعال شد.' : 'این رویداد پیامکی غیرفعال شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'تغییر وضعیت رویداد ناموفق بود.', 'error');
    } finally { setSaving(null); }
  };

  /** One click → one test SMS per ACTIVE template to the entered number. */
  const sendAllTests = async () => {
    const mobile = testMobile.trim();
    if (!mobile || testingAll) return;
    setTestingAll(true);
    try {
      const result = await api.post<{ data: any }>('/api/settings/sms/templates/test-send', { mobile });
      setTestResult(result.data);
      if (result.data.ok) {
        notify(`ارسال تست انجام شد: ${faNum(result.data.sent)} پیامک موفق از ${faNum(result.data.total)} الگوی فعال.`, result.data.failed ? 'info' : 'success');
      } else {
        notify(result.data.error ?? `هیچ پیامکی ارسال نشد؛ ${faNum(result.data.failed)} خطا.`, 'error');
      }
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ارسال تست الگوها ناموفق بود.', 'error');
    } finally { setTestingAll(false); }
  };

  const visibleGroups = [...new Set(templates.map((item) => item.groupCode))].map((groupCode) => {
    const allEvents = templates.filter((item) => item.groupCode === groupCode);
    const events = allEvents.filter((item) => (audience === 'all' || item.recipientType === audience) &&
      `${item.title} ${item.eventCode} ${item.description}`.toLowerCase().includes(search.trim().toLowerCase()));
    return {groupCode, allEvents, events, group: allEvents[0]};
  }).filter((item) => item.events.length > 0);

  return (
    <Card>
      <h2 className="mb-1 flex items-center gap-2 font-bold text-navy-900"><MessageSquare className="size-4 text-accent" /> الگوهای مستقل رویدادهای پیامکی</h2>
      <p className="mb-4 text-[11px] leading-6 text-navy-500">
        هر رویداد متن و شناسهٔ مستقل دارد تا نوع اتفاق، اطلاعات لازم و اقدام بعدی روشن بماند؛ وضعیت روشن/خاموش نیز برای هر رویداد جداست. جایگاه‌های {`{1}`}، {`{2}`} و {`{3}`} طبق ترتیب متغیرهای همان رویداد پر می‌شوند. متن پیشنهادی را در پنل ارائه‌دهنده ثبت و تأیید کنید؛ ذخیرهٔ محلی به‌تنهایی تأیید یا تحویل پیامک را تضمین نمی‌کند.
      </p>
      <div className="mb-4 flex flex-wrap gap-3">
        <Input aria-label="جستجوی رویداد پیامکی" placeholder="جستجوی رویداد" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" />
        <select aria-label="گیرنده رویداد پیامکی" className="rounded-xl border border-line bg-surface px-3 text-sm text-navy-900" value={audience} onChange={(e) => setAudience(e.target.value)}>
          <option value="all">همه گیرندگان</option><option value="customer">مشتریان</option><option value="staff">کارکنان و مدیران</option>
        </select>
      </div>
      <div className="mb-4 rounded-xl border border-brand-100 bg-brand-50 p-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="شمارهٔ مقصد تست">
            <Input dir="ltr" inputMode="tel" placeholder="09121234567" value={testMobile} onChange={(e) => setTestMobile(e.target.value)} className="max-w-[220px]" />
          </Field>
          <Button size="sm" loading={testingAll} disabled={!testMobile.trim() || testingAll} onClick={() => void sendAllTests()}>
            <Send className="size-4" /> ارسال همهٔ الگوهای فعال به این شماره
          </Button>
          <p className="basis-full text-[11px] leading-6 text-navy-600 sm:basis-auto sm:flex-1">
            برای هر رویدادِ روشن یک پیامک واقعی با متغیرهای آزمایشی (کد پرونده، شماره فاکتور، مبلغ و … همگی فرضی) از همان مسیر ارسال تولیدی به این شماره می‌رود؛ رویدادهای خاموش ارسال نمی‌شوند. ارسال با ارائه‌دهندهٔ فعال سامانه انجام می‌شود و در گزارش پیامک‌ها با عنوان «تست الگو» ثبت می‌شود.
          </p>
        </div>
        {testResult && (
          <div className="mt-3 border-t border-brand-100 pt-3">
            <p className="mb-2 text-xs font-semibold text-navy-800">
              نتیجهٔ آخرین تست: {faNum(testResult.sent)} موفق از {faNum(testResult.total)} الگوی فعال
              {Number(testResult.failed) > 0 ? ` · ${faNum(testResult.failed)} ناموفق` : ''}
              {testResult.error ? ` · ${testResult.error}` : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              {testResult.items.map((item: any) => (
                <span
                  key={item.eventCode}
                  title={item.ok ? item.eventCode : (item.error ?? item.eventCode)}
                  className={clsx('inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px]', item.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}
                >
                  {item.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
                  {item.title}
                </span>
              ))}
            </div>
            {testResult.items.some((item: any) => !item.ok) && (
              <div className="mt-3 space-y-1 rounded-lg bg-rose-50 p-3 text-[11px] leading-5 text-rose-900">
                <p className="font-semibold">جزئیات خطاهای ارائه‌دهنده:</p>
                {testResult.items.filter((item: any) => !item.ok).map((item: any) => (
                  <p key={`error:${item.eventCode}`}>
                    <span className="font-semibold">{item.title}</span>
                    {item.errorCode && <> · کد <code dir="ltr" className="font-mono">{item.errorCode}</code></>}
                    {item.error && <> · {item.error}</>}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {loading ? <Loading rows={2} /> : error ? <ErrorState message={error} onRetry={load} /> : (
        <div className="space-y-4">
          {visibleGroups.map(({groupCode, allEvents, events, group}) => {
            const draft = groupDrafts[groupCode] ?? {bodyId:'', patternText:''};
            const outdated = allEvents.some((item) => item.validationStatus === 'outdated');
            const configured = Boolean(allEvents[0]?.bodyId) && allEvents.every((item) => item.validationStatus === 'configured');
            return (
              <section key={groupCode} className="rounded-2xl border border-navy-100 p-3 sm:p-4">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-navy-900">{group.groupTitle}</h3>
                    <p className="text-[11px] leading-5 text-navy-500">{group.groupDescription} · {allEvents.filter((item) => item.enabled).length} از {allEvents.length} رویداد فعال</p>
                  </div>
                  <Badge tone={configured ? 'info' : 'warning'}>{outdated ? 'متن قدیمی؛ ارسال تا بازتنظیم متوقف است' : configured ? 'الگوی رویداد ساختارمند' : 'الگوی رویداد تنظیم نشده'}</Badge>
                </div>
                <p className="mb-3 rounded-lg bg-surface-3 px-3 py-2 text-[11px] leading-5 text-navy-600">
                  این شناسه و متن فقط برای همین رویداد ذخیره می‌شود؛ روشن/خاموش بودن آن مستقل است. در پنل ارائه‌دهنده همین متن را با {group.groupSlotCount} جایگاه ثبت و تأیید کنید.
                </p>
                {outdated && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
                  {allEvents.find((item) => item.validationStatus === 'outdated')?.validationError ?? 'الگوی قبلی تا ثبت متن جدید ارسال نمی‌شود.'}
                </p>}
                {group.groupSuggestedPattern && <div className="mb-3 rounded-lg border border-brand-100 bg-brand-50 p-3 text-xs leading-6 text-navy-700">
                  <p className="font-semibold">متن پیشنهادی ویژهٔ این رویداد (نیازمند ثبت و تأیید در پنل ارائه‌دهنده)</p>
                  <p className="whitespace-pre-wrap">{group.groupSuggestedPattern}</p>
                  <Button size="sm" variant="ghost" onClick={() => setGroupDrafts((prev) => ({...prev, [groupCode]: {...draft, patternText: group.groupSuggestedPattern}}))}>استفاده از متن پیشنهادی</Button>
                </div>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={provider === 'payam_resan' ? 'کلید انگلیسی قالب پیام‌رسان' : 'شناسه پترن ارائه‌دهنده'}>
                    <Input dir="ltr" inputMode={provider === 'payam_resan' ? 'text' : 'numeric'} value={draft.bodyId} onChange={(e) => setGroupDrafts((prev) => ({...prev, [groupCode]: {...draft, bodyId:e.target.value}}))} placeholder={provider === 'payam_resan' ? 'کلید قالب' : 'شناسه عددی'} />
                  </Field>
                  <Field label="متن الگوی همین رویداد">
                    <Textarea dir="rtl" value={draft.patternText} onChange={(e) => setGroupDrafts((prev) => ({...prev, [groupCode]: {...draft, patternText:e.target.value}}))} className="min-h-20" placeholder={Array.from({length:group.groupSlotCount}, (_, index) => `{${index + 1}}`).join(' ')} />
                  </Field>
                </div>
                <div className="mt-3 flex justify-end">
                  <Button size="sm" loading={saving === `group:${groupCode}`} onClick={() => void saveGroup(groupCode)}><Save className="size-4" /> ذخیره الگوی رویداد</Button>
                </div>
                <div className="mt-4 divide-y divide-navy-100 rounded-xl border border-navy-100">
                  {events.map((template) => <div key={template.eventCode} className="flex flex-wrap items-center justify-between gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <h4 className="text-sm font-semibold text-navy-900">{template.title}</h4>
                      <p className="text-[11px] leading-5 text-navy-500">{template.description}</p>
                      <p className="mt-1 text-[10px] text-navy-500">جایگاه‌ها: <span dir="ltr" className="font-mono">{template.parameters.map((name: string, index: number) => `{${index + 1}} ← ${name}`).join(' · ')}</span></p>
                      {template.eventCode === 'urgent_request' && <UrgentSmsRecipients notify={notify} />}
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-navy-800">
                      <input type="checkbox" className="size-4 accent-brand-700" checked={Boolean(template.enabled)} disabled={saving === `event:${template.eventCode}`} onChange={(e) => void toggleEvent(template.eventCode, e.target.checked)} />
                      {template.enabled ? 'پیامک این رویداد روشن' : 'پیامک این رویداد خاموش'}
                    </label>
                  </div>)}
                </div>
              </section>
            );
          })}
          {visibleGroups.length === 0 && <EmptyState title="رویدادی با این جستجو پیدا نشد" />}
        </div>
      )}
    </Card>
  );
}

function UrgentSmsRecipients({ notify }: { notify: (message: string, type: 'success' | 'error' | 'info') => void }) {
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<{ data: { users: { id: string; name: string }[]; selected: string[] } }>('/api/settings/sms/urgent-recipients')
      .then((res) => { setUsers(res.data.users); setSelected(res.data.selected); setReady(true); })
      .catch(() => notify('دریافت گیرندگان پیامک فوری ناموفق بود.', 'error'));
  }, []);
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/api/settings/sms/urgent-recipients', { selected });
      notify('گیرندگان پیامک فوری ذخیره شدند.', 'success');
    } catch (err) { notify(err instanceof ApiFailure ? err.message : 'ذخیره گیرندگان ناموفق بود.', 'error'); }
    finally { setBusy(false); }
  };
  return <div className="mt-3 space-y-2 rounded-xl bg-surface-3 p-3">
    <h4 className="text-sm font-bold">گیرندگان درخواست فوری</h4>
    <p className="text-xs leading-6">مدیران فعال و کارکنان انتخاب‌شده با شماره تأییدشده دریافت می‌کنند. ارسال تنها پس از فعال‌سازی این الگو و تنظیم پیامک سامانه انجام می‌شود.</p>
    {!ready ? <p className="text-xs">فهرست دریافت نشده است.</p> : <div className="grid max-h-48 gap-2 overflow-auto sm:grid-cols-2">{users.map((user) => <label key={user.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.includes(user.id)} onChange={(event) => setSelected((items) => event.target.checked ? [...items, user.id] : items.filter((id) => id !== user.id))} />{user.name}</label>)}</div>}
    <Button size="sm" variant="ghost" loading={busy} disabled={!ready} onClick={() => void save()}>ذخیره گیرندگان</Button>
  </div>;
}

/**
 * The assistant's capabilities in one place. The switches above are plain
 * settings, but their consequences are not obvious: this panel shows what the
 * assistant can see and do *right now*, and restates the two guarantees the
 * rest of the system enforces (account scoping and confirmation-gated
 * submission), so an operator does not have to read the source to trust them.
 */
function AssistantPolicyPanel({ values, settings }: { values: Record<string, any>; settings: SettingItem[] }) {
  const on = (key: string) => values[key] !== false && values[key] !== 'false';
  const provider = String(values['assistant.llm_provider'] ?? 'builtin');
  const model = String(values['assistant.llm_model'] ?? '').trim();
  const keyConfigured = Boolean(settings.find((item) => item.key === 'assistant.llm_api_key')?.hasValue);
  const providerLabel = provider === 'openai'
    ? `مدل زبانی خارجی${model ? ` (${model})` : ''}`
    : 'موتور داخلی جست‌وجوی معنایی (بدون سرویس خارجی)';
  const providerReady = provider !== 'openai' || keyConfigured;

  const capabilities = [
    {
      key: 'account_access', title: 'دسترسی به حساب مشتری', icon: <ShieldCheck className="size-4" />,
      enabled: on('assistant.account_access'),
      detail: 'فقط پرونده‌ها، فاکتورها، کیف پول، پروفایل و تیکت‌های خودِ مشتری لاگین‌شده — هرگز مشتری دیگر.',
    },
    {
      key: 'request_submission', title: 'ثبت درخواست از دستیار', icon: <ClipboardCheck className="size-4" />,
      enabled: on('assistant.request_submission'),
      detail: 'پیش‌نویس و پیش‌نمایش بدون ثبت؛ درخواست واقعی فقط با تأیید صریح و از مسیر اعتبارسنجی اصلی.',
    },
    {
      key: 'profile_autofill', title: 'پیشنهاد اطلاعات پروفایل', icon: <UserCheck className="size-4" />,
      enabled: on('assistant.profile_autofill'),
      detail: 'فقط با رضایت مشتری و به‌عنوان پیشنهاد قابل ویرایش؛ هرگز بدون اطلاع او.',
    },
    {
      key: 'show_quick_actions', title: 'دکمه‌های اقدام سریع', icon: <Sparkles className="size-4" />,
      enabled: on('assistant.show_quick_actions'),
      detail: 'دسترسی سریع به ثبت درخواست، وضعیت پرونده، فاکتور و کیف پول در ابتدای گفت‌وگو.',
    },
  ];

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold text-navy-900">
          <Bot className="size-4 text-accent" /> وضعیت دستیار هوشمند
        </h2>
        <Badge tone={providerReady ? 'success' : 'warning'}>
          موتور: {providerLabel}
        </Badge>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {capabilities.map((capability) => (
          <div key={capability.key} className="rounded-xl border border-line bg-surface-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-navy-900">
                {capability.icon} {capability.title}
              </span>
              <Badge tone={capability.enabled ? 'success' : 'default'}>
                {capability.enabled ? 'فعال' : 'غیرفعال'}
              </Badge>
            </div>
            <p className="mt-1 text-[10px] leading-4 text-navy-500">{capability.detail}</p>
          </div>
        ))}
      </div>

      {!providerReady && (
        <div className="mt-3 rounded-xl bg-amber-50 p-2 text-[11px] leading-5 text-amber-900 ring-1 ring-amber-200">
          موتور پاسخ‌گویی روی سرویس خارجی تنظیم شده اما کلید API ثبت نشده است. در این حالت دستیار به‌صورت خودکار به موتور داخلی برمی‌گردد و به مشتری خطا نشان نمی‌دهد.
        </div>
      )}

      <div className="mt-3 space-y-1.5 rounded-xl border border-line bg-surface-2 p-3 text-[10px] leading-5 text-navy-600">
        <p className="flex items-start gap-1.5">
          <LockKeyhole className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <span>
            دستیار همهٔ دسته‌ها و خدمات منتشرشده را زنده می‌بیند؛ خدمتی که همین حالا اضافه یا ویرایش کنید بدون هیچ کشی در پاسخ‌ها ظاهر می‌شود.
            نرخ یا شرطی که در سامانه ثبت نشده باشد هرگز حدس زده نمی‌شود.
          </span>
        </p>
        <p className="flex items-start gap-1.5">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <span>
            دسترسی به حساب همیشه سمت سرور و فقط با شناسهٔ مشتریِ همان نشست محدود می‌شود؛ کارکنان و مدیران برای دستیار «مهمان» محسوب می‌شوند.
          </span>
        </p>
        <p className="flex items-start gap-1.5">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <span>
            ثبت درخواست دو مرحله دارد: پیش‌نمایش کامل، سپس تأیید صریح مشتری. تا تأیید، هیچ رکوردی در پرونده‌ها ساخته نمی‌شود.
          </span>
        </p>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <a href="/assistant" target="_blank" rel="noreferrer" className="btn-soft btn-sm">بازکردن دستیار برای آزمایش</a>
        <Link to="/app/services" className="btn-ghost btn-sm">مدیریت خدمات</Link>
      </div>
    </Card>
  );
}

function SettingRow({ item, value, onChange, onReset, dirty, revealed, onToggleReveal }: {
  item: SettingItem; value: any; onChange: (value: any) => void; onReset: () => void;
  dirty: boolean; revealed: boolean; onToggleReveal: () => void;
}) {
  const [rawJson, setRawJson] = useState<string>('');
  useEffect(() => {
    if (item.type === 'json') setRawJson(typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2));
  }, [item.key]);

  const label = (
    <span className="flex flex-wrap items-center gap-1.5">
      {item.label}
      {item.critical && <Badge tone="danger">حساس</Badge>}
      {item.immutable && <Badge tone="info">سیاست ثابت</Badge>}
      {item.isSecret && <Badge tone="default"><KeyRound className="size-3" /> رمزنگاری‌شده</Badge>}
      {dirty && <Badge tone="warning">تغییر یافته</Badge>}
    </span>
  );

  const body = (() => {
    if (item.immutable) {
      const fixedValue = item.type === 'boolean'
        ? (Boolean(value) ? 'فعال — این مقدار با سیاست سامانه ثابت شده است.' : 'غیرفعال — این مقدار با سیاست سامانه ثابت شده است.')
        : String(value ?? '');
      return <div className="rounded-xl bg-surface-3 px-3 py-2 text-xs font-medium text-navy-700" dir={item.type === 'text' || item.type === 'url' ? 'ltr' : undefined}>
        {fixedValue || 'این مقدار با سیاست سامانه ثابت شده است.'}
      </div>;
    }
    switch (item.type) {
      case 'boolean':
        return <Switch checked={Boolean(value)} onChange={onChange} label={value ? 'فعال' : 'غیرفعال'} />;
      case 'select':
        return <Select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} options={item.options ?? []} />;
      case 'textarea':
        return <Textarea value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} className="min-h-24" />;
      case 'color':
        return (
          <div className="flex items-center gap-2">
            <input type="color" value={String(value || '#0b1f3a')} onChange={(e) => onChange(e.target.value)} className="size-10 cursor-pointer rounded-lg border border-navy-200" aria-label={item.label} />
            <Input value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} dir="ltr" className="text-left" />
          </div>
        );
      case 'password':
        return (
          <div className="relative">
            <Input
              type={revealed ? 'text' : 'password'}
              value={String(value ?? '')}
              onChange={(e) => onChange(e.target.value)}
              placeholder={item.hasValue ? `ذخیره شده: ${item.masked ?? '••••••'}` : 'مقدار جدید را وارد کنید'}
              dir="ltr"
              className="text-left pl-10"
              autoComplete="new-password"
            />
            <button type="button" onClick={onToggleReveal} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-navy-400 hover:bg-surface-3" aria-label="نمایش">
              {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        );
      case 'json':
        return (
          <Textarea
            value={rawJson}
            onChange={(e) => { setRawJson(e.target.value); onChange(e.target.value); }}
            dir="ltr"
            className="min-h-28 text-left font-mono text-xs"
            spellCheck={false}
          />
        );
      case 'number':
        return <Input type="number" value={Number(value ?? 0)} min={item.min} max={item.max}
          onChange={(e) => onChange(Number(e.target.value))} />;
      case 'time':
        return <Input type="time" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} dir="ltr" />;
      case 'url':
      case 'email':
      case 'tel':
        return <Input type={item.type === 'url' ? 'url' : item.type} value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)} dir="ltr" className="text-left" placeholder={item.placeholder} />;
      default:
        return <Input value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} placeholder={item.placeholder} />;
    }
  })();

  return (
    <div className="rounded-xl border border-navy-900/6 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-navy-900">{label}</p>
          {item.hint && <p className="mt-0.5 text-[11px] leading-5 text-navy-500">{item.hint}</p>}
        </div>
        {!item.immutable && <div className="flex items-center gap-1">
          <button onClick={onReset} className="rounded-lg p-1.5 text-navy-400 hover:bg-surface-3 hover:text-navy-700" title="بازگردانی پیش‌فرض" aria-label="بازگردانی">
            <RotateCcw className="size-3.5" />
          </button>
        </div>}
      </div>
      <div className="mt-2">{body}</div>
      <p dir="ltr" className="mt-1.5 text-right text-[10px] text-navy-500">{item.key}</p>
    </div>
  );
}

/** `sms.provider` / `sms_logs.purpose` codes → the words an operator reads. */
const SMS_PROVIDER_LABELS: Record<string, string> = {
  payam_resan: 'پیام‌رسان',
  melipayamak: 'ملی پیامک',
  console: 'شبیه‌ساز محیط توسعه',
};
const SMS_PURPOSE_LABELS: Record<string, string> = {
  'voice-test': 'تماس صوتی آزمایشی',
  login: 'کد ورود', register: 'کد ثبت‌نام', reset: 'بازیابی رمز', verify: 'تأیید شماره', test: 'پیامک آزمایشی',
  notification: 'اعلان', 'guard-alert': 'هشدار گارد', 'guard-alert-test': 'آزمون گارد', 'push-fallback': 'پشتیبان اعلان',
  request_created: 'ثبت پرونده', request_status: 'تغییر وضعیت پرونده', request_assigned: 'ارجاع به کارشناس',
  document_status: 'نتیجه بررسی مدرک', invoice_created: 'صدور فاکتور', payment_status: 'وضعیت پرداخت',
};
