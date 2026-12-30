import { useCallback, useEffect, useState } from 'react';
import { api, ApiFailure } from '../lib/api';
import { Button, Card } from './ui';
import { faDateTime, faNum } from '../lib/format';

/**
 * «مرکز مدیریت اعلان‌ها» — the operator's view of the notification engine.
 *
 * The numbers here are the engine's, not a guess assembled in the browser: one
 * request returns devices by transport, the queue, the dead letters and the
 * readiness of each provider, so the screen can never show
 * «گوشی ثبت‌شده: ۱» and «هیچ گوشی ثبت‌شده‌ای ندارد» at the same time — the
 * contradiction that started this work.
 *
 * Two actions only, both of which do something real: send a test notification to
 * one named device (the only honest answer to "does this phone ring?"), and put a
 * failed delivery back in the queue.
 */

type DeviceRow = {
  id: string;
  platform: string;
  provider: string;
  permission: string;
  active: boolean;
  appVersion: string;
  failureCount: number;
  lastSeenAt: string | null;
  lastPushedAt: string | null;
  lastErrorCode: string | null;
  deviceName: string;
  tokenTail: string;
};

type JobRow = {
  id: string;
  provider: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  errorCode: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
};

type TemplateRow = {
  id: string;
  event_key: string;
  audience: string;
  channel: string;
  sound: string;
  priority: number;
  enabled: number;
  title: string;
  body: string;
};

type SoundRow = { key: string; label: string; platform: string; enabled: boolean; inUse: number };

type Overview = {
  devices: { total: number; active: number; fcm: number; apns: number; webpush: number; pushy: number; feed: number; denied: number };
  queue: { queued: number; processing: number; accepted: number; failed: number; dead: number; skipped: number; today: number };
  health: { oldestQueuedMinutes: number | null; deadLast24h: number };
  providers: Record<string, { ok: boolean; problem: string }> & { firebase?: { ok: boolean; problem: string; project: string } };
};

const providerLabel: Record<string, string> = {
  fcm: 'اندروید (Firebase)',
  pushy: 'اندروید بدون گوگل (Pushy)',
  apns: 'آیفون (APNs)',
  webpush: 'مرورگر (Web Push)',
  feed: 'از داخل برنامه',
};

/** Persian names for the categories the office actually talks about. */
const eventLabel: Record<string, string> = {
  request_stage: 'تغییر مرحلهٔ پرونده',
  request_status: 'تغییر وضعیت پرونده',
  request_created: 'پروندهٔ تازه',
  request_assigned: 'ارجاع پرونده',
  document_approved: 'تأیید مدرک',
  document_rejected: 'رد مدرک',
  payment_status: 'وضعیت پرداخت',
  invoice_created: 'صدور فاکتور',
  message: 'پیام گفتگو',
  ticket_message: 'پیام پشتیبانی',
  customer_message: 'پیام مشتری',
  customer_banner: 'اطلاعیهٔ عمومی',
  queue_available: 'پروندهٔ آزاد در صف',
  queue_overdue: 'پروندهٔ عقب‌افتاده',
  guard_alert: 'هشدار نگهبانی',
  handoff_new: 'درخواست تحویل',
  broadcast: 'ارسال همگانی',
};

const audienceLabel: Record<string, string> = {
  customer: 'مشتری',
  staff: 'کارمند',
  admin: 'مدیر',
  any: 'هر دو',
};

const statusLabel: Record<string, string> = {
  queued: 'در صف',
  processing: 'در حال ارسال',
  provider_accepted: 'پذیرفته‌شده توسط سرویس',
  failed: 'ناموفق (تلاش دوباره)',
  dead: 'رها‌شده',
  skipped: 'انجام‌نشده',
};

function tone(ok: boolean): 'success' | 'danger' {
  return ok ? 'success' : 'danger';
}

function Badge({ children, ok }: { children: React.ReactNode; ok: boolean }) {
  return (
    <span
      className={
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ' +
        (ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')
      }
      data-tone={tone(ok)}
    >
      {children}
    </span>
  );
}

export function NotificationCenter() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [jobFilter, setJobFilter] = useState<string>('dead');
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [sounds, setSounds] = useState<SoundRow[]>([]);
  const [templateBusy, setTemplateBusy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [status, deviceList, jobList] = await Promise.all([
        api.get<{ data: Overview }>('/api/notification-engine/overview'),
        api.get<{ data: { devices: DeviceRow[] } }>('/api/notification-engine/devices?limit=25'),
        api.get<{ data: { jobs: JobRow[] } }>(`/api/notification-engine/jobs?limit=20${jobFilter ? `&status=${jobFilter}` : ''}`),
      ]);
      const templateList = await api.get<{ data: { templates: TemplateRow[]; sounds: SoundRow[] } }>(
        '/api/notification-engine/templates',
      );
      setOverview(status.data);
      setDevices(deviceList.data.devices ?? []);
      setJobs(jobList.data.jobs ?? []);
      setTemplates(templateList.data.templates ?? []);
      setSounds(templateList.data.sounds ?? []);
      setError('');
    } catch (failure) {
      setError(failure instanceof ApiFailure ? failure.message : 'دریافت وضعیت موتور اعلان ناموفق بود.');
    }
  }, [jobFilter]);

  useEffect(() => { void load(); }, [load]);

  async function sendTest(device: DeviceRow) {
    setBusy(true);
    setResult(null);
    try {
      const response = await api.post<{ data: { ok: boolean; message: string } }>('/api/notification-engine/test', {
        deviceId: device.id,
      });
      setResult({ ok: response.data.ok, message: response.data.message });
    } catch (failure) {
      setResult({ ok: false, message: failure instanceof ApiFailure ? failure.message : 'ارسال آزمایشی ناموفق بود.' });
    } finally {
      setBusy(false);
      void load();
    }
  }

  /**
   * Change one category: its sound, its queue priority, or whether it may ring at
   * all. The panel sends only the field that changed, so a sound change cannot
   * wipe a text override somebody set earlier.
   */
  async function saveTemplate(row: TemplateRow, patch: { sound?: string; priority?: number; enabled?: boolean }) {
    const key = `${row.event_key}:${row.audience}`;
    setTemplateBusy(key);
    setResult(null);
    try {
      await api.put(`/api/notification-engine/templates/${encodeURIComponent(row.event_key)}`, {
        audience: row.audience,
        channel: row.channel || 'push',
        ...patch,
      });
      setResult({ ok: true, message: `«${eventLabel[row.event_key] ?? row.event_key}» برای ${audienceLabel[row.audience] ?? row.audience} ذخیره شد.` });
      void load();
    } catch (failure) {
      setResult({ ok: false, message: failure instanceof ApiFailure ? failure.message : 'ذخیرهٔ قالب ناموفق بود.' });
    } finally {
      setTemplateBusy('');
    }
  }

  async function toggleSound(sound: SoundRow) {
    setTemplateBusy(`sound:${sound.key}`);
    setResult(null);
    try {
      await api.put(`/api/notification-engine/sounds/${encodeURIComponent(sound.key)}`, { enabled: !sound.enabled });
      setResult({
        ok: true,
        message: sound.enabled
          ? `صدای «${sound.label}» خاموش شد؛ دسته‌هایی که از آن استفاده می‌کنند بی‌صدا می‌شوند.`
          : `صدای «${sound.label}» روشن شد.`,
      });
      void load();
    } catch (failure) {
      setResult({ ok: false, message: failure instanceof ApiFailure ? failure.message : 'تغییر وضعیت صدا ناموفق بود.' });
    } finally {
      setTemplateBusy('');
    }
  }

  async function retryJob(job: JobRow) {
    setBusy(true);
    setResult(null);
    try {
      await api.post(`/api/notification-engine/jobs/${encodeURIComponent(job.id)}/retry`, {});
      setResult({ ok: true, message: 'این ارسال دوباره در صف قرار گرفت و یک بار دیگر تلاش شد.' });
    } catch (failure) {
      setResult({ ok: false, message: failure instanceof ApiFailure ? failure.message : 'تلاش دوباره ناموفق بود.' });
    } finally {
      setBusy(false);
      void load();
    }
  }

  const providers = overview?.providers ?? {};
  // Pushy sits next to Firebase on purpose: it is the same «لحظه‌ای» promise over
  // a network Google does not operate, and it is what reaches a phone whose
  // Firebase token never arrives.
  const providerKeys = ['firebase', 'pushy', 'apns', 'webpush'];
  const providerNames: Record<string, string> = {
    firebase: 'Firebase (اندروید)',
    pushy: 'Pushy (اندروید بدون گوگل)',
    apns: 'APNs (آیفون)',
    webpush: 'Web Push (مرورگر)',
  };

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-navy-900">مرکز مدیریت اعلان‌ها</h2>
        <Button size="sm" variant="ghost" onClick={() => void load()} disabled={busy}>
          به‌روزرسانی
        </Button>
      </div>
      <p className="mb-3 text-[11px] leading-5 text-navy-500">
        همهٔ ارسال‌ها از یک موتور مرکزی می‌گذرند: صف پایدار، تلاش دوبارهٔ زمان‌بندی‌شده، و
        «پذیرفته‌شده توسط سرویس» که عمداً با «تحویل‌شده» یکی نیست — تحویل را خود دستگاه تأیید می‌کند.
      </p>

      {error && <p className="mb-3 rounded-xl bg-rose-50 px-3 py-2 text-[11px] leading-5 text-rose-900">{error}</p>}

      {overview && (
        <>
          <div className="mb-3 grid gap-2 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl bg-surface-3 p-2">دستگاه ثبت‌شده: <b>{faNum(overview.devices.total)}</b></div>
            <div className="rounded-xl bg-surface-3 p-2">فعال: <b>{faNum(overview.devices.active)}</b></div>
            <div className="rounded-xl bg-surface-3 p-2">مجوز رد‌شده: <b>{faNum(overview.devices.denied)}</b></div>
            <div className="rounded-xl bg-surface-3 p-2">امروز: <b>{faNum(overview.queue.today)}</b> ارسال</div>
            <div className="rounded-xl bg-surface-3 p-2">در صف: <b>{faNum(overview.queue.queued)}</b></div>
            <div className="rounded-xl bg-surface-3 p-2">ناموفق در انتظار تلاش: <b>{faNum(overview.queue.failed)}</b></div>
            <div className="rounded-xl bg-surface-3 p-2">رها‌شده (۲۴ ساعت): <b>{faNum(overview.health.deadLast24h)}</b></div>
            <div className="rounded-xl bg-surface-3 p-2">
              قدیمی‌ترین در صف: <b>{overview.health.oldestQueuedMinutes === null ? '—' : `${faNum(overview.health.oldestQueuedMinutes)} دقیقه`}</b>
            </div>
          </div>

          <div className="mb-3 flex flex-wrap gap-2 text-[11px]">
            {providerKeys.map((key) => {
              const item = providers[key] as { ok: boolean; problem: string } | undefined;
              const label = providerNames[key] ?? key;
              return (
                <Badge key={key} ok={Boolean(item?.ok)}>
                  {label}: {item?.ok ? 'آماده' : item?.problem ? `غیرفعال (${item.problem})` : 'غیرفعال'}
                </Badge>
              );
            })}
            <Badge ok>دریافت از داخل برنامه: همیشه</Badge>
          </div>

          <div className="mb-2 grid gap-1 text-[11px] text-navy-600 sm:grid-cols-2 lg:grid-cols-4">
            {(Object.keys(providerLabel) as string[]).map((key) => (
              <p key={key}>{providerLabel[key]}: <b>{faNum((overview.devices as any)[key] ?? 0)}</b></p>
            ))}
          </div>
        </>
      )}

      {result && (
        <p className={'mb-3 rounded-xl px-3 py-2 text-[11px] leading-5 ' + (result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800')}>
          {result.message}
        </p>
      )}

      <h3 className="mb-2 mt-4 text-xs font-bold text-navy-800">دستگاه‌ها (۲۵ تای آخر)</h3>
      {devices.length === 0 ? (
        <p className="text-[11px] text-navy-400">هیچ دستگاهی ثبت نشده است.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>دستگاه</th><th>مسیر</th><th>مجوز</th><th>وضعیت</th><th>آخرین ارتباط</th><th>خطا</th><th /></tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  <td className="text-[11px]" dir="ltr">{device.deviceName || device.platform} {device.tokenTail}</td>
                  <td className="text-[11px]">{providerLabel[device.provider] ?? device.provider}</td>
                  <td className="text-[11px]">{device.permission === 'denied' ? 'رد‌شده' : device.permission === 'granted' ? 'داده‌شده' : 'نامشخص'}</td>
                  <td className="text-[11px]">
                    {device.active
                      ? <span className="text-emerald-700">فعال</span>
                      : <span className="text-rose-700">بازنشسته</span>}
                    {device.failureCount > 0 && <span className="text-amber-700"> — {faNum(device.failureCount)} خطا</span>}
                  </td>
                  <td className="text-[11px]">{device.lastSeenAt ? faDateTime(device.lastSeenAt) : '—'}</td>
                  <td className="text-[11px]" dir="ltr">{device.lastErrorCode || '—'}</td>
                  <td>
                    <Button size="sm" variant="ghost" disabled={busy || !device.active} onClick={() => void sendTest(device)}>
                      ارسال آزمایشی
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="mb-1 mt-4 text-xs font-bold text-navy-800">قالب‌ها و صداها</h3>
      <p className="mb-2 text-[11px] leading-5 text-navy-500">
        هر دسته یک صدا، یک اولویت و یک کلید روشن/خاموش دارد. خاموش کردن یک دسته فقط زنگ گوشی را
        می‌بندد؛ خودِ اعلان در برنامهٔ مشتری می‌ماند. اولویت کمتر یعنی زودتر در صف.
      </p>
      <div className="mb-2 flex flex-wrap gap-2 text-[11px]">
        {sounds.map((sound) => (
          <button
            key={sound.key}
            type="button"
            disabled={templateBusy === `sound:${sound.key}`}
            onClick={() => void toggleSound(sound)}
            className={'rounded-full border px-2 py-1 ' + (sound.enabled ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-hairline bg-surface-3 text-navy-400 line-through')}
            title={sound.inUse ? `در ${faNum(sound.inUse)} دسته استفاده می‌شود` : 'در هیچ دسته‌ای استفاده نمی‌شود'}
          >
            {sound.label}{sound.key === 'silent' ? '' : sound.enabled ? ' 🔊' : ' 🔇'}
          </button>
        ))}
      </div>
      {templates.length === 0 ? (
        <p className="text-[11px] text-navy-400">هنوز قالبی تعریف نشده است؛ همهٔ دسته‌ها با پیش‌فرض کار می‌کنند.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>دسته</th><th>مخاطب</th><th>صدا</th><th>اولویت</th><th>وضعیت</th></tr></thead>
            <tbody>
              {templates.map((row) => (
                <tr key={row.id}>
                  <td className="text-[11px]">{eventLabel[row.event_key] ?? row.event_key}</td>
                  <td className="text-[11px]">{audienceLabel[row.audience] ?? row.audience}</td>
                  <td className="text-[11px]">
                    <select
                      className="rounded-lg border border-hairline bg-white px-2 py-1 text-[11px]"
                      value={row.sound}
                      disabled={templateBusy === `${row.event_key}:${row.audience}`}
                      onChange={(event) => void saveTemplate(row, { sound: event.target.value })}
                    >
                      {sounds.map((sound) => (
                        <option key={sound.key} value={sound.key}>{sound.label}</option>
                      ))}
                    </select>
                  </td>
                  <td className="text-[11px]">
                    <input
                      type="number"
                      min={1}
                      max={9}
                      defaultValue={row.priority}
                      className="w-16 rounded-lg border border-hairline px-2 py-1 text-[11px]"
                      disabled={templateBusy === `${row.event_key}:${row.audience}`}
                      onBlur={(event) => {
                        const value = Number(event.target.value);
                        if (Number.isFinite(value) && value >= 1 && value <= 9 && value !== row.priority) {
                          void saveTemplate(row, { priority: Math.round(value) });
                        }
                      }}
                    />
                  </td>
                  <td className="text-[11px]">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={templateBusy === `${row.event_key}:${row.audience}`}
                      onClick={() => void saveTemplate(row, { enabled: row.enabled !== 1 })}
                    >
                      {row.enabled === 1 ? 'روشن — خاموش کن' : 'خاموش — روشن کن'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mb-2 mt-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-navy-800">صف ارسال</h3>
        <select
          className="rounded-lg border border-hairline bg-white px-2 py-1 text-[11px]"
          value={jobFilter}
          onChange={(event) => setJobFilter(event.target.value)}
        >
          <option value="dead">رها‌شده</option>
          <option value="failed">ناموفق (تلاش دوباره)</option>
          <option value="queued">در صف</option>
          <option value="provider_accepted">پذیرفته‌شده</option>
          <option value="">همه</option>
        </select>
      </div>
      {jobs.length === 0 ? (
        <p className="text-[11px] text-navy-400">در این دسته چیزی نیست.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>زمان</th><th>مسیر</th><th>وضعیت</th><th>تلاش</th><th>خطا</th><th>تلاش بعدی</th><th /></tr></thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id}>
                  <td className="text-[11px]">{faDateTime(job.createdAt)}</td>
                  <td className="text-[11px]">{providerLabel[job.provider] ?? job.provider}</td>
                  <td className="text-[11px]">{statusLabel[job.status] ?? job.status}</td>
                  <td className="text-[11px]">{faNum(job.attempts)}/{faNum(job.maxAttempts)}</td>
                  <td className="text-[11px]" dir="ltr">{job.errorCode || '—'}</td>
                  <td className="text-[11px]">{job.nextAttemptAt ? faDateTime(job.nextAttemptAt) : '—'}</td>
                  <td>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void retryJob(job)}>
                      تلاش دوباره
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
