import { logDelivery } from '../fcm.js';
import {
  activeDevices, findDevice, noteDeviceFailure, noteDeviceSuccess, revokeDevice,
} from './registry.js';
import { claimDue, enqueue, markAccepted, markDead, markRetry, markSkipped } from './queue.js';
import { apnsProvider } from './providers/apns.js';
import { fcmProvider } from './providers/fcm.js';
import { feedProvider } from './providers/feed.js';
import { webPushProvider } from './providers/webpush.js';
import {
  emptySummary, type DispatchSummary, type EngineDevice, type EnginePayload, type ProviderName, type PushProvider,
} from './types.js';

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

  const result = await provider.send(device, payload);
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
  options: { priority?: number; notificationId?: string } = {},
): Promise<DispatchSummary> {
  const notificationId = options.notificationId ?? payload.notificationId;
  if (!notificationId) return emptySummary('no-notification');
  const fullPayload: EnginePayload = { ...payload, notificationId };

  const devices = await activeDevices(userId);
  const feedDevices = (await devicesOfFeed(userId));
  if (!devices.length && !feedDevices.length) {
    return { ...emptySummary(), withoutDevice: 1 };
  }

  const summary = emptySummary();
  const targets: EngineDevice[] = [...devices, ...feedDevices];
  for (const device of targets) {
    const enqueued = await enqueue({
      notificationId,
      userId,
      deviceId: device.id,
      provider: device.provider,
      channel: providers[device.provider]?.channel ?? device.provider,
      priority: options.priority ?? (device.provider === 'feed' ? 7 : 5),
    });
    if (!enqueued.inserted) {
      // Already queued by an earlier attempt (retry, resend, sweeper). Leaving it
      // alone is what prevents a duplicate tray entry.
      continue;
    }
    const outcome = await deliverJob(
      { id: enqueued.id, notificationId, userId, deviceId: device.id, provider: device.provider, channel: '', attempts: 0 },
      fullPayload,
    );
    if (device.provider === 'feed') {
      summary.feed += 1;
      continue;
    }
    if (outcome === 'accepted') summary.sent += 1;
    else if (outcome === 'skipped') summary.unconfirmed += 1;
    else summary.failed += 1;
  }
  return summary;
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
