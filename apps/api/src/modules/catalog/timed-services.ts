import { one, q, run, nowIso } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { notifyUser } from '../notifications/service.js';

export type TimedStatus = 'scheduled' | 'active' | 'ended' | 'archived';

export function statusFor(row: { archived_at?: string | null; starts_at: string; ends_at: string }, now = Date.now()): TimedStatus {
  if (row.archived_at) return 'archived';
  const start = Date.parse(row.starts_at);
  const end = Date.parse(row.ends_at);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'ended';
  if (now < start) return 'scheduled';
  if (now >= end) return 'ended';
  return 'active';
}

function toDto(row: any, now = Date.now()) {
  let appearance: Record<string, unknown> = {};
  try { appearance = JSON.parse(row.appearance_json || '{}'); } catch { /* tolerate older malformed settings */ }
  return {
    serviceId: row.service_id,
    slug: row.slug,
    title: row.display_title,
    serviceTitle: row.service_title,
    shortDescription: row.short_description,
    description: row.full_description,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    timeZone: 'Asia/Tehran',
    priority: Number(row.priority),
    order: Number(row.display_order),
    showWeb: Boolean(row.show_web),
    showApp: Boolean(row.show_app),
    showBeforeStart: Boolean(row.show_before_start),
    showAfterEnd: Boolean(row.show_after_end),
    image: row.image_url || row.service_image || null,
    webImageUrl: row.web_image_url || row.image_url || row.service_image || null,
    appImageUrl: row.app_image_url || row.image_url || row.service_image || null,
    app3dImageUrl: row.app_3d_image_url || null,
    sourceUrl: row.source_url || null,
    sourceTitle: row.source_title || '',
    verifiedAt: row.verified_at || null,
    verificationStatus: row.verification_status || 'unverified',
    isTestData: Boolean(row.is_test_data),
    icon: row.icon_url || row.service_icon || null,
    actionLabel: row.action_label,
    statusText: row.status_text,
    timerFormat: row.timer_format,
    appearance,
    enabled: Boolean(row.enabled),
    archived: Boolean(row.archived_at),
    status: statusFor(row, now),
    serverNow: new Date(now).toISOString(),
    remainingMs: Math.max(0, (statusFor(row, now) === 'scheduled' ? Date.parse(row.starts_at) : Date.parse(row.ends_at)) - now),
    progress: statusFor(row, now) === 'ended' ? 0 : Math.max(0, Math.min(1,
      (Date.parse(row.ends_at) - now) / Math.max(1, Date.parse(row.ends_at) - Date.parse(row.starts_at)))),
  };
}

const selectRows = `SELECT t.*, s.slug, s.title AS service_title, s.image AS service_image, s.icon AS service_icon,
  s.is_published, s.accepting_requests, s.archived_at AS service_archived_at
  FROM timed_services t JOIN services s ON s.id=t.service_id`;

export function selectTimedServiceCards<T extends { status: TimedStatus; showBeforeStart: boolean; showAfterEnd: boolean; endsAt: string; priority: number; order: number }>(mapped: T[]): T[] {
  const eligible = mapped.filter((item) => item.status === 'active' || (item.status === 'scheduled' && item.showBeforeStart))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1) || a.priority - b.priority || a.order - b.order);
  const ended = mapped.filter((item) => item.status === 'ended' && item.showAfterEnd)
    // Newer expiry dates stay in the visible history; the oldest ended card is
    // the first one displaced as a newly published service enters the rail.
    .sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt) || a.priority - b.priority || a.order - b.order);
  const desired = Math.min(15, Math.max(5, eligible.length));
  return [...eligible.slice(0, 15), ...ended.slice(0, Math.max(0, desired - eligible.length))];
}

export async function listTimedServices(options: { audience?: 'web' | 'app'; admin?: boolean } = {}) {
  const where: string[] = [];
  if (!options.admin) {
    where.push('t.enabled=1', 't.archived_at IS NULL', 's.is_published=1', 's.archived_at IS NULL',
      process.env.NODE_ENV === 'production'
        ? "(t.verification_status='verified' AND t.is_test_data=0)"
        : "(t.verification_status='verified' OR t.is_test_data=1)");
    if (options.audience === 'app') where.push('t.show_app=1');
    else where.push('t.show_web=1');
  }
  const rows = await q<any>(`${selectRows}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY t.priority ASC, t.display_order ASC, t.created_at DESC`);
  const now = Date.now();
  const mapped = rows.map((row) => toDto(row, now));
  if (options.admin) return mapped;
  const audienceMapped = mapped.map((item) => ({ ...item, image: options.audience === 'app' ? (item.appImageUrl || item.image) : (item.webImageUrl || item.image) }));
  return selectTimedServiceCards(audienceMapped);
}

const cleanText = (value: unknown, max: number, fallback = '') => String(value ?? fallback).trim().slice(0, max);

export async function saveTimedService(serviceId: string, input: any, actorId: string) {
  const service = await one<any>('SELECT id, slug, title, is_published, archived_at FROM services WHERE id=?', [serviceId]);
  if (!service) throw notFound('خدمت اصلی یافت نشد. ابتدا خدمت را در کاتالوگ ایجاد کنید.');
  const start = new Date(input.startsAt);
  const end = new Date(input.endsAt);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) {
    throw badRequest('بازهٔ شروع و پایان معتبر نیست؛ پایان باید بعد از شروع باشد.');
  }
  const order = Math.max(1, Math.min(15, Math.trunc(Number(input.order) || 1)));
  const priority = Math.max(1, Math.min(10000, Math.trunc(Number(input.priority) || 100)));
  const timerFormat = ['days_hours_minutes_seconds', 'days_hours', 'hours_minutes'].includes(input.timerFormat)
    ? input.timerFormat : 'days_hours_minutes_seconds';
  const now = nowIso();
  const existing = await one<any>('SELECT service_id FROM timed_services WHERE service_id=?', [serviceId]);
  const enabled = input.enabled === false ? 0 : 1;
  const verificationStatus = input.verificationStatus === 'verified' ? 'verified' : 'unverified';
  const sourceUrl = cleanText(input.sourceUrl, 1000) || null;
  const isTestData = input.isTestData === false && verificationStatus === 'verified' ? 0 : 1;
  if (verificationStatus === 'verified' && sourceUrl) {
    try { if (new URL(sourceUrl).protocol !== 'https:') throw new Error('https required'); }
    catch { throw badRequest('منبع تأییدشده باید نشانی HTTPS معتبر داشته باشد.'); }
  }
  const suppliedVerifiedAt = input.verifiedAt ? new Date(input.verifiedAt) : null;
  if (suppliedVerifiedAt && !Number.isFinite(suppliedVerifiedAt.getTime())) throw badRequest('زمان تأیید معتبر نیست.');
  const verifiedAt = verificationStatus === 'verified' && sourceUrl ? (suppliedVerifiedAt?.toISOString() ?? now) : null;
  if (verificationStatus === 'verified' && !sourceUrl) throw badRequest('برای تأیید رسمی، نشانی منبع معتبر الزامی است.');
  const values = [
    cleanText(input.title, 180), cleanText(input.shortDescription, 500), cleanText(input.description, 5000),
    start.toISOString(), end.toISOString(), order, priority,
    input.showWeb === false ? 0 : 1, input.showApp === false ? 0 : 1,
    input.showBeforeStart === false ? 0 : 1, input.showAfterEnd === false ? 0 : 1,
    cleanText(input.image, 1000) || null, cleanText(input.icon, 1000) || null,
    cleanText(input.actionLabel, 80, 'ثبت درخواست') || 'ثبت درخواست', cleanText(input.statusText, 100),
    timerFormat, JSON.stringify(input.appearance && typeof input.appearance === 'object' ? input.appearance : {}),
    cleanText(input.webImageUrl, 1000) || cleanText(input.image, 1000) || null, cleanText(input.appImageUrl, 1000) || null,
    cleanText(input.app3dImageUrl, 1000) || null, sourceUrl, cleanText(input.sourceTitle, 240), verifiedAt, verificationStatus, isTestData, now,
  ];
  if (!values[0]) throw badRequest('عنوان نمایشی الزامی است.');
  if (existing) {
    await run(`UPDATE timed_services SET enabled=?, display_title=?, short_description=?, full_description=?, starts_at=?, ends_at=?, 
      display_order=?, priority=?, show_web=?, show_app=?, show_before_start=?, show_after_end=?, image_url=?, icon_url=?,
      action_label=?, status_text=?, timer_format=?, appearance_json=?, web_image_url=?, app_image_url=?, app_3d_image_url=?, source_url=?, source_title=?, verified_at=?, verification_status=?, is_test_data=?, archived_at=NULL, updated_at=? WHERE service_id=?`, [enabled, ...values, serviceId]);
  } else {
    await run(`INSERT INTO timed_services(service_id,enabled,display_title,short_description,full_description,starts_at,ends_at,display_order,priority,
      show_web,show_app,show_before_start,show_after_end,image_url,icon_url,action_label,status_text,timer_format,appearance_json,
      web_image_url,app_image_url,app_3d_image_url,source_url,source_title,verified_at,verification_status,is_test_data,created_at,updated_at)
      VALUES(?,?, ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [serviceId, enabled, ...values, now]);
  }
  // A window that is not already over deserves attention: a brand-new limited
  // opportunity is pushed to every customer, and everyone who pressed
  // «خبرم کن» on an expired card hears that the service is back. Re-saving an
  // unchanged window re-notifies nobody (the watcher rows remember which end
  // date they were last told about).
  const windowStatus = statusFor({ starts_at: start.toISOString(), ends_at: end.toISOString() });
  if (enabled && (windowStatus === 'active' || windowStatus === 'scheduled')) {
    if (!existing) {
      await announceTimedServiceCreated({
        serviceId, slug: service.slug, title: values[0] as string, startsAt: start.toISOString(), endsAt: end.toISOString(), status: windowStatus,
      });
    }
    await notifyTimedWatchers({
      serviceId, slug: service.slug, title: values[0] as string, startsAt: start.toISOString(), endsAt: end.toISOString(), status: windowStatus,
      allowSms: process.env.NODE_ENV !== 'production'
        || (verificationStatus === 'verified' && isTestData === 0 && Boolean(service.is_published) && !service.archived_at),
    });
  }
  return { serviceId, updatedBy: actorId };
}

const faLongDate = (value: string) => {
  try { return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'long', timeZone: 'Asia/Tehran' }).format(new Date(value)); }
  catch { return ''; }
};

/**
 * Push a brand-new limited-time opportunity to every active customer so a
 * deadline nobody opened the app for still reaches their tray. In-app notice
 * plus native push only — a marketing-style blast must never spend SMS.
 */
export async function announceTimedServiceCreated(input: {
  serviceId: string; slug: string; title: string; startsAt: string; endsAt: string; status: 'scheduled' | 'active';
}): Promise<number> {
  const customers = await q<{ id: string }>("SELECT id FROM users WHERE kind='customer' AND status='active'");
  const when = input.status === 'scheduled'
    ? `از ${faLongDate(input.startsAt)} تا ${faLongDate(input.endsAt)}`
    : `تا ${faLongDate(input.endsAt)}`;
  for (const customer of customers) {
    await notifyUser(customer.id, {
      title: `فرصت محدود جدید: ${input.title}`,
      body: `ثبت درخواست ${input.title} ${when} باز است؛ شمارش معکوس در صفحهٔ اصلی وب و اپ در جریان است.`,
      kind: 'info',
      link: `/services/${input.slug}`,
      idempotencyKey: `timed-created:${input.serviceId}:${input.endsAt}:${customer.id}`,
      // Push-only: the office hears about new windows through the rail itself.
      sms: undefined,
    }).catch(() => undefined);
  }
  return customers.length;
}

/** Tell everyone who asked to be told when this service becomes available again. */
export async function notifyTimedWatchers(input: {
  serviceId: string; slug: string; title: string; startsAt: string; endsAt: string; status: 'scheduled' | 'active'; allowSms?: boolean;
}): Promise<number> {
  const watchers = await q<{ customer_id: string; last_notified_ends_at: string | null; last_notified_status: string | null }>(
    `SELECT customer_id, last_notified_ends_at, last_notified_status FROM timed_service_watchers
     WHERE service_id = ? AND (last_notified_ends_at IS NULL OR last_notified_ends_at <> ?
       OR COALESCE(last_notified_status, '') <> ?)`,
    [input.serviceId, input.endsAt, input.status],
  );
  if (!watchers.length) return 0;
  for (const watcher of watchers) {
    await notifyUser(watcher.customer_id, {
      title: `خبری که خواستید: ${input.title}`,
      body: input.status === 'scheduled'
        ? `${input.title} به‌زودی باز می‌شود؛ ${faLongDate(input.startsAt)} آغاز و تا ${faLongDate(input.endsAt)} پذیرش دارد.`
        : `${input.title} دوباره فعال شد؛ تا ${faLongDate(input.endsAt)} فرصت ثبت دارید.`,
      kind: input.status === 'active' ? 'success' : 'info',
      link: `/services/${input.slug}`,
      idempotencyKey: `timed-watch:${input.serviceId}:${input.endsAt}:${input.status}:${watcher.customer_id}`,
      // Scheduled notices use the in-app feed; once the opportunity is live,
      // also use the explicitly configured SMS pattern for these subscribers.
      sms: input.status === 'active' && input.allowSms !== false ? {
        eventCode: 'timed_service_reactivated',
        variables: { service_title: input.title, deadline: faLongDate(input.endsAt) },
      } : undefined,
    }).catch(() => undefined);
  }
  await run(
    `UPDATE timed_service_watchers SET last_notified_ends_at = ?, last_notified_status = ?
     WHERE service_id = ? AND (last_notified_ends_at IS NULL OR last_notified_ends_at <> ?
       OR COALESCE(last_notified_status, '') <> ?)`,
    [input.endsAt, input.status, input.serviceId, input.endsAt, input.status],
  );
  return watchers.length;
}

/**
 * Deliver the active-window transition even when a future service crossed its
 * start time without an administrator saving it again. In production, only
 * verified, non-test, actually published services can cause customer SMS.
 */
export async function notifyActiveTimedServiceWatchers(now = new Date()): Promise<number> {
  const nowIsoValue = now.toISOString();
  const productionVisibility = process.env.NODE_ENV === 'production'
    ? "AND t.verification_status='verified' AND t.is_test_data=0 AND s.is_published=1 AND s.archived_at IS NULL"
    : '';
  const services = await q<any>(
    `SELECT t.service_id, t.display_title, t.starts_at, t.ends_at, s.slug
     FROM timed_services t JOIN services s ON s.id=t.service_id
     WHERE t.enabled=1 AND t.archived_at IS NULL
       AND t.starts_at <= ? AND t.ends_at > ? ${productionVisibility}
       AND EXISTS (SELECT 1 FROM timed_service_watchers w WHERE w.service_id=t.service_id
         AND (w.last_notified_ends_at IS NULL OR w.last_notified_ends_at <> t.ends_at
           OR COALESCE(w.last_notified_status, '') <> 'active'))`,
    [nowIsoValue, nowIsoValue],
  );
  let notified = 0;
  for (const service of services) {
    notified += await notifyTimedWatchers({
      serviceId: service.service_id,
      slug: service.slug,
      title: service.display_title,
      startsAt: service.starts_at,
      endsAt: service.ends_at,
      status: 'active',
      allowSms: true,
    });
  }
  return notified;
}

/** «خبرم کن» — keep the customer's interest across the dead window. */
export async function watchTimedService(serviceId: string, customerId: string) {
  const timed = await one('SELECT service_id FROM timed_services WHERE service_id=?', [serviceId]);
  if (!timed) throw notFound('خدمت زمان‌دار یافت نشد.');
  await run(
    `INSERT INTO timed_service_watchers (id, service_id, customer_id, created_at)
     VALUES (?, ?, ?, ?) ON CONFLICT(service_id, customer_id) DO NOTHING`,
    [id('watch'), serviceId, customerId, nowIso()],
  );
}

export async function unwatchTimedService(serviceId: string, customerId: string) {
  await run('DELETE FROM timed_service_watchers WHERE service_id=? AND customer_id=?', [serviceId, customerId]);
}

export async function isTimedServiceWatched(serviceId: string, customerId?: string): Promise<boolean> {
  if (!customerId) return false;
  const row = await one('SELECT 1 AS watching FROM timed_service_watchers WHERE service_id=? AND customer_id=?', [serviceId, customerId]);
  return Boolean(row);
}

export async function archiveTimedService(serviceId: string) {
  const result = await run('UPDATE timed_services SET archived_at=?, updated_at=? WHERE service_id=?', [nowIso(), nowIso(), serviceId]);
  if (!result.changes) throw notFound('خدمت زمان‌دار یافت نشد.');
}

/** Current request window for a scheduled service; client clocks are irrelevant. */
export async function timedServiceWindow(serviceId: string) {
  return one<any>('SELECT enabled,starts_at,ends_at,archived_at,show_before_start FROM timed_services WHERE service_id=?', [serviceId]);
}

/** Enforced on server for both price quotes and request creation; client clocks are irrelevant. */
export async function assertTimedServiceOpen(serviceId: string, allowPreRegistration = false): Promise<string | null> {
  const row = await timedServiceWindow(serviceId);
  if (!row) return null;
  const now = Date.now();
  const startsAt = Date.parse(row.starts_at);
  if (!row.enabled || row.archived_at || now >= Date.parse(row.ends_at)) {
    throw conflict(now >= Date.parse(row.ends_at)
      ? 'مهلت ثبت درخواست این خدمت پایان یافته است.'
      : 'ثبت درخواست این خدمت موقتاً غیرفعال است.');
  }
  if (now < startsAt) {
    if (allowPreRegistration && row.show_before_start) return new Date(startsAt).toISOString();
    throw conflict('ثبت درخواست این خدمت هنوز آغاز نشده است.');
  }
  return null;
}
