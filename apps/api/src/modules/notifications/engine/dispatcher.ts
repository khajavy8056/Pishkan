import { logDelivery } from '../fcm.js';
import {
  activeDevices, findDevice, noteDeviceFailure, noteDeviceSuccess, revokeDevice,
} from './registry.js';
import {
  claimDue, claimForNotification, enqueue, markAccepted, markDead, markEnqueued, markRetry, markSkipped, orphanNotices,
} from './queue.js';
import { take } from './limits.js';
import { audienceForUserKind, resolveTemplate, soundFor } from './templates.js';
import { apnsProvider } from './providers/apns.js';
import { fcmProvider } from './providers/fcm.js';
import { feedProvider } from './providers/feed.js';
import { pushyProvider } from './providers/pushy.js';
import { webPushProvider } from './providers/webpush.js';
import {
  emptySummary, type DispatchSummary, type EngineDevice, type EnginePayload, type ProviderName, type PushProvider,
} from './types.js';
import { one } from '../../../db/index.js';

/**
 * The dispatcher — where a notice becomes deliveries.
 *
 * One entry point (`dispatchNotification`) and one worker (`drain`). Every caller
 * in the project — a case changing stage, a reply, a broadcast, the retry
 * sweeper, the admin "send test" button — goes through these two functions, so
 * "which devices does this person have" and "what does failure mean" are answered
 * once. That is the property the engine exists for: no module below this one
 * talks to FCM, APNs or a push service.
 *
 * Failure semantics, in one place:
 *
 *   * the provider accepted → `provider_accepted`, device marked healthy;
 *   * a retryable failure → `failed` with exponential backoff, device counted;
 *   * the token is dead → device retired, job `dead` (never retried);
 *   * nothing was attempted (provider off, device gone) → `skipped`, not an error.
 */

const providers: Record<ProviderName, PushProvider> = {
  fcm: fcmProvider,
  pushy: pushyProvider,
  apns: apnsProvider,
  webpush: webPushProvider,
  feed: feedProvider,
};

export function providerFor(name: ProviderName): PushProvider {
  return providers[name];
}

export function providerNames(): ProviderName[] {
  return Object.keys(providers) as ProviderName[];
}

/** Push was never configured: one honest sentence, not a pile of failures. */
async function channelReadiness(provider: PushProvider): Promise<{ ok: boolean; problem?: string }> {
  try {
    return await provider.ready();
  } catch (error: any) {
    return { ok: false, problem: String(error?.message ?? 'unavailable').slice(0, 80) };
  }
}

/**
 * Deliver one queued job.
 *
 * Idempotent by construction: the queue's unique key guarantees one job per
 * (notice, device, provider), and this function's only side effects are the job's
 * own state and the device's counters.
 */
async function deliverJob(job: {
  id: string; notificationId: string; userId: string; deviceId: string | null;
  provider: ProviderName; channel: string; attempts: number;
}, payload: EnginePayload): Promise<'accepted' | 'retry' | 'dead' | 'skipped'> {
  if (!job.deviceId) {
    await markSkipped(job.id, 'no-device');
    return 'skipped';
  }
  const device = await findDevice(job.deviceId);
  if (!device || !device.active) {
    await markSkipped(job.id, 'device-retired');
    return 'skipped';
  }
  const provider = providers[job.provider];
  if (!provider) {
    await markSkipped(job.id, 'unknown-provider');
    return 'skipped';
  }
  const readiness = await channelReadiness(provider);
  if (!readiness.ok) {
    // Not the device's fault and not terminal: when the operator turns the
    // channel on, the sweeper picks the job up again.
    await markRetry(job.id, 'provider-disabled');
    await logDelivery({
      userId: job.userId, notificationId: job.notificationId, token: device.token,
      platform: device.platform, channel: provider.channel, ok: false, errorCode: 'PROVIDER_DISABLED',
    }).catch(() => undefined);
    return 'retry';
  }

  // Protect the provider relationship: an exhausted bucket means "wait", not
  // "reject". The job keeps its place and the sweeper retries it shortly.
  const permit = take(job.provider);
  if (!permit.ok) {
    await markRetry(job.id, 'RATE_LIMITED');
    return 'retry';
  }

  // A provider that throws has told us nothing: the message may or may not have
  // been taken. The job keeps its place and is retried with a backoff, and the
  // exception is deliberately not logged — provider errors can carry the token
  // and the message body.
  let result;
  try {
    result = await provider.send(device, payload);
  } catch {
    await markRetry(job.id, 'PROVIDER_ERROR');
    await noteDeviceFailure(device.id, 'PROVIDER_ERROR');
    return 'retry';
  }
  if (result.accepted) {
    await markAccepted(job.id);
    await noteDeviceSuccess(device.id);
  } else if (result.deadDevice) {
    await revokeDevice(device.id, result.code ?? 'UNREGISTERED');
    await markDead(job.id, result.code ?? 'UNREGISTERED');
  } else if (result.skipped) {
    await markSkipped(job.id, result.skipped);
  } else if (result.retryable) {
    await markRetry(job.id, result.code ?? 'OTHER');
    await noteDeviceFailure(device.id, result.code ?? 'OTHER');
  } else if (result.configError) {
    // Our key is wrong, not this phone: park the job and leave the device alone.
    await markDead(job.id, result.code ?? 'CONFIG');
  } else {
    await markDead(job.id, result.code ?? 'OTHER');
    await noteDeviceFailure(device.id, result.code ?? 'OTHER');
  }

  await logDelivery({
    userId: job.userId,
    notificationId: job.notificationId,
    token: device.token,
    platform: device.platform,
    channel: provider.channel,
    ok: result.accepted,
    errorCode: result.code,
  }).catch(() => undefined);

  if (result.accepted) return 'accepted';
  if (result.deadDevice) return 'dead';
  if (result.skipped) return 'skipped';
  return result.retryable ? 'retry' : 'dead';
}

/**
 * Fan a stored notice out to every reachable device of one person.
 *
 * The return shape keeps the fields the old call sites already understand
 * (`sent`, `failed`, `withoutDevice`, `feed`, `skipped`), so replacing a
 * hand-rolled send with the engine cannot silently change what the admin panel
 * reports.
 */
export async function dispatchNotification(
  userId: string,
  payload: EnginePayload,
  options: {
    priority?: number;
    notificationId?: string;
    /** Restrict to specific transports (a broadcast's "web only" / "app only"). */
    only?: ProviderName[];
    /** Skip the template lookup when the caller already applied it. */
    eventKey?: string;
  } = {},
): Promise<DispatchSummary> {
  const notificationId = options.notificationId ?? payload.notificationId;
  if (!notificationId) return emptySummary('no-notification');

  // Which side of the office door is this person on? It decides which template
  // (and therefore which sound and priority) the notice is sent with.
  const user = await one<{ kind: string }>('SELECT kind FROM users WHERE id = ?', [userId]).catch(() => null);
  const audience = audienceForUserKind(user?.kind);
  const eventKey = options.eventKey ?? await eventKeyFor(notificationId);
  const template = eventKey
    ? await resolveTemplate(eventKey, audience, 'push')
    : null;

  // A muted category stops the buzz, never the record: the notice row already
  // exists and the app will show it. Saying so here is what keeps a broadcast
  // from reporting a failure it did not have.
  if (template && !template.deliver) {
    await markEnqueued(notificationId);
    return { ...emptySummary('muted'), notAttempted: true };
  }

  const sound = template ? await soundFor(template) : '';
  const fullPayload: EnginePayload = { ...payload, notificationId, sound: sound || payload.sound };

  const inventory = await reachableDevices(userId);
  const allowed = options.only && options.only.length ? new Set(options.only) : null;
  const selected = inventory.filter((device) => !allowed || allowed.has(device.provider));
  // A transport that was never configured must not be reported as a failed
  // send. Check readiness once per provider, drop the unusable ones, and if
  // nothing is left say "this channel is off" instead of queueing jobs that can
  // only ever retry.
  const checked = new Map<ProviderName, boolean>();
  let problem = '';
  const targets: EngineDevice[] = [];
  for (const device of selected) {
    let ok = checked.get(device.provider);
    if (ok === undefined) {
      const readiness = await channelReadiness(providers[device.provider]);
      ok = readiness.ok;
      checked.set(device.provider, ok);
      if (!ok && !problem) problem = readiness.problem ?? 'off';
    }
    if (ok) targets.push(device);
  }
  if (selected.length && !targets.length) {
    await markEnqueued(notificationId);
    return { ...emptySummary(problem || 'channel-off'), notAttempted: true };
  }
  if (!targets.length) {
    // Nobody on the selected channels: "no device" is the truthful answer, and a
    // caller (a broadcast) turns it into "this audience has no reachable phone".
    //
    // If the channel itself is also off, say both. Reporting only "no phone" is
    // what sends an operator to check the app when the switch is the problem —
    // the exact misdiagnosis this engine exists to end.
    let off = '';
    for (const name of options.only?.length ? options.only : (['fcm'] as ProviderName[])) {
      const readiness = await channelReadiness(providers[name]);
      if (!readiness.ok) { off = readiness.problem ?? 'disabled'; break; }
    }
    await markEnqueued(notificationId);
    return off
      ? { ...emptySummary(off), withoutDevice: 1, notAttempted: true }
      : { ...emptySummary(), withoutDevice: 1 };
  }

  const summary = emptySummary();
  const priority = options.priority ?? template?.priority ?? 5;
  for (const device of targets) {
    await enqueue({
      notificationId,
      userId,
      deviceId: device.id,
      provider: device.provider,
      channel: providers[device.provider]?.channel ?? device.provider,
      priority: device.provider === 'feed' ? Math.min(priority, 7) : priority,
      maxAttempts: 5,
    });
  }

  // Deliver from the queue, not from the loop above: the same rows may have been
  // written inside the caller's transaction (the outbox path) and this step must
  // pick those up too. A job that is already `processing` or finished elsewhere
  // is simply not claimed, which is what keeps a retry from double-sending.
  const claimed = await claimForNotification(notificationId);
  for (const job of claimed) {
    const device = targets.find((item) => item.id === job.deviceId);
    const outcome = await deliverJob(job, fullPayload);
    if (!device || outcome === 'skipped') {
      if (device?.provider === 'feed') summary.feed += 1;
      else summary.unconfirmed += 1;
      continue;
    }
    if (device.provider === 'feed') {
      summary.feed += 1;
      continue;
    }
    if (outcome === 'accepted') summary.sent += 1;
    else if (outcome === 'retry') {
      summary.failed += 1;
      summary.retried = (summary.retried ?? 0) + 1;
    } else summary.failed += 1;
  }
  await markEnqueued(notificationId);
  return summary;
}

/**
 * Re-dispatch stored notices that never became jobs.
 *
 * The gap is small but real: `notifyUser` inserts the notice, then dispatches. A
 * crash, a restart or a database blip in between leaves a notice in the app's
 * bell that no phone was ever told about, and nothing would notice. This is the
 * sweeper's repair step for that window (last hour, bounded batch) — the outbox
 * pattern without a distributed transaction.
 */
export async function rescueOrphans(limit = 10): Promise<number> {
  const orphans = await orphanNotices(limit);
  let handled = 0;
  for (const orphan of orphans) {
    const row = await one<any>('SELECT title, body, link, kind FROM notifications WHERE id = ?', [orphan.id])
      .catch(() => null);
    if (!row) continue;
    await dispatchNotification(orphan.userId, {
      title: String(row.title ?? ''),
      body: String(row.body ?? ''),
      link: String(row.link ?? ''),
      tag: orphan.id,
      kind: String(row.kind ?? 'info'),
      notificationId: orphan.id,
    }, { notificationId: orphan.id }).catch(() => undefined);
    handled += 1;
  }
  return handled;
}

/**
 * Every device the engine may address for this person: native registrations, web
 * push subscriptions, and the feed pseudo-device that makes an in-app notice
 * reachable even when the person has no phone token (see `devicesOfFeed`).
 */
async function reachableDevices(userId: string): Promise<EngineDevice[]> {
  const [native, feed] = await Promise.all([activeDevices(userId), devicesOfFeed(userId)]);
  return [...native, ...feed];
}

/** The event key behind a stored notice, so a retry keeps the category's sound. */
async function eventKeyFor(notificationId: string): Promise<string> {
  const row = await one<{ event_type: string | null }>('SELECT event_type FROM notifications WHERE id = ?', [notificationId])
    .catch(() => null);
  return String(row?.event_type ?? '');
}

/** Feed devices of one person (the in-app identity of a phone Google cannot reach). */
async function devicesOfFeed(userId: string): Promise<EngineDevice[]> {
  const { reachableDevices } = await import('./registry.js');
  const devices = await reachableDevices(userId);
  return devices.filter((device) => device.provider === 'feed');
}

/**
 * Work the queue: the retry path, called by the delivery sweeper.
 *
 * Payloads are rebuilt from the stored notice, never from the caller's memory, so
 * a job that outlives the process still has everything it needs.
 */
export async function drain(limit = 25): Promise<{ processed: number; accepted: number; retried: number; dead: number }> {
  const jobs = await claimDue(limit);
  let accepted = 0;
  let retried = 0;
  let dead = 0;
  for (const job of jobs) {
    const { one } = await import('../../../db/index.js');
    const row = await one<any>('SELECT * FROM notifications WHERE id = ?', [job.notificationId]).catch(() => null);
    if (!row) {
      await markDead(job.id, 'NOTICE_GONE');
      dead += 1;
      continue;
    }
    const outcome = await deliverJob(job, {
      title: String(row.title ?? ''),
      body: String(row.body ?? ''),
      link: String(row.link ?? ''),
      tag: String(row.id ?? '').slice(0, 120),
      kind: String(row.kind ?? 'info'),
      notificationId: job.notificationId,
      sound: await soundFor(await resolveTemplate(String(row.event_type ?? ''), 'any', 'push')).catch(() => ''),
    });
    if (outcome === 'accepted') accepted += 1;
    else if (outcome === 'retry') retried += 1;
    else if (outcome === 'dead') dead += 1;
  }
  return { processed: jobs.length, accepted, retried, dead };
}

/** "Is this specific phone reachable right now?" — the admin test button. */
export async function testDevice(deviceId: string, payload: EnginePayload): Promise<{
  ok: boolean; state: string; provider: string; message: string;
}> {
  const device = await findDevice(deviceId);
  if (!device) return { ok: false, state: 'missing', provider: '', message: 'این دستگاه دیگر ثبت نیست.' };
  const provider = providers[device.provider];
  const readiness = await channelReadiness(provider);
  if (!readiness.ok) {
    return {
      ok: false, state: 'disabled', provider: device.provider,
      message: `مسیر ارسال «${device.provider}» آماده نیست: ${readiness.problem ?? 'خاموش است'}`,
    };
  }
  if (!device.active) {
    return { ok: false, state: 'retired', provider: device.provider, message: 'این دستگاه بازنشسته شده است؛ اپ باید دوباره ثبت کند.' };
  }
  // The same quiet hour applies to a manual test: better to say "wait a moment"
  // than to have the operator's click rejected by Google's quota.
  const permit = take(device.provider);
  if (!permit.ok) {
    return {
      ok: false, state: 'throttled', provider: device.provider,
      message: 'سهمیهٔ ارسال این مسیر پر شده است؛ چند لحظه بعد دوباره تلاش کنید.',
    };
  }

  const result = await provider.send(device, payload);
  if (result.deadDevice) await revokeDevice(device.id, result.code ?? 'UNREGISTERED').catch(() => undefined);
  await logDelivery({
    userId: device.userId,
    token: device.token,
    platform: device.platform,
    channel: provider.channel,
    ok: result.accepted,
    errorCode: result.code,
  }).catch(() => undefined);
  if (result.accepted) {
    return { ok: true, state: 'provider_accepted', provider: device.provider, message: 'درخواست تحویل شد؛ اگر پیام روی گوشی نیامد، مجوز اعلان همان دستگاه را بررسی کنید.' };
  }
  return {
    ok: false,
    state: result.deadDevice ? 'dead' : 'failed',
    provider: device.provider,
    message: result.deadDevice
      ? 'توکن این دستگاه باطل شده است؛ اپ باید دوباره ثبت کند.'
      : `ارسال ناموفق بود (${result.code ?? 'OTHER'}); گزارش تحویل را ببینید.`,
  };
}
