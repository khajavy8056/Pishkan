/**
 * The Pishkan Notification Engine — the single door to every notification.
 *
 * Nothing outside `modules/notifications/engine/` may call FCM, APNs or Web Push.
 * A caller says *what happened* ("this case moved to review", "a reply arrived")
 * and who should hear about it; the engine decides which devices that person has,
 * which transport reaches each one, what to do when a provider refuses, and how
 * the outcome is recorded for the admin panel.
 *
 * Layering, from the outside in:
 *
 *   notification centre (routes/notification-engine.ts)
 *        ↓
 *   engine/index.ts        ← this façade: dispatch, drain, overview, register
 *        ↓
 *   engine/dispatcher.ts   ← per-notice fan-out and the queue worker
 *        ↓
 *   engine/queue.ts        ← durable jobs, idempotency, backoff, dead letters
 *   engine/registry.ts     ← which devices exist, on which transport, still valid?
 *        ↓
 *   engine/providers/*     ← fcm | apns | webpush | feed — the only code that
 *                            speaks to a transport
 *
 * What stays deliberately *outside* the engine: the notice row itself
 * (`notifications`), the live SSE hub, SMS, email and the messenger relay. Those
 * are not device deliveries — they are separate channels to a person, and folding
 * them in would make the engine's one job ("reach this device") harder to reason
 * about.
 */
import { pushConfig } from '../fcm.js';
import { drain, dispatchNotification, providerNames, providerFor, rescueOrphans, testDevice } from './dispatcher.js';
import { queueHealth, queueStats, recentJobs, requeue } from './queue.js';
import { registrySummary, listDevices, registerInstallation } from './registry.js';
import { apnsProvider } from './providers/apns.js';
import { pushyProvider } from './providers/pushy.js';
import type { DispatchSummary, EnginePayload, ProviderName } from './types.js';

export { dispatchNotification, drain, rescueOrphans, testDevice, registerInstallation, listDevices, recentJobs, requeue };
export type { DispatchSummary, EnginePayload, ProviderName };

/** Provider readiness, one line per transport, for the admin dashboard. */
export async function providerStatus(): Promise<Record<ProviderName, { ok: boolean; problem: string }>> {
  const names = providerNames();
  const entries = await Promise.all(names.map(async (name) => {
    try {
      const ready = await providerFor(name).ready();
      return [name, { ok: ready.ok, problem: ready.problem ?? '' }] as const;
    } catch (error: any) {
      return [name, { ok: false, problem: String(error?.message ?? 'unavailable') }] as const;
    }
  }));
  return Object.fromEntries(entries) as Record<ProviderName, { ok: boolean; problem: string }>;
}

/**
 * Everything the «مرکز مدیریت اعلان‌ها» dashboard needs, in one request.
 *
 * Kept as one function on purpose: sixteen separate endpoints would let the panel
 * render a screen whose numbers disagree with each other (devices counted before
 * a prune, queue after it), which is precisely the kind of contradiction the
 * operator was looking at when «گوشی ثبت‌شده: ۱» and NO_DEVICE appeared together.
 */
export async function engineOverview(): Promise<Record<string, unknown>> {
  const [devices, queue, health, providers, config] = await Promise.all([
    registrySummary(),
    queueStats(),
    queueHealth(),
    providerStatus(),
    pushConfig().catch(() => ({ enabled: false, problem: 'unavailable', account: null } as any)),
  ]);
  const [apns, pushy] = await Promise.all([apnsProvider.ready(), pushyProvider.ready()]);
  return {
    devices,
    queue,
    health,
    providers: {
      ...providers,
      firebase: {
        ok: Boolean(config.enabled && config.account),
        problem: config.enabled ? '' : config.problem || 'disabled',
        project: (config as any).account?.project_id ?? '',
      },
      apns: { ok: apns.ok, problem: apns.problem ?? '' },
      pushy: { ok: pushy.ok, problem: pushy.problem ?? '' },
    },
    generatedAt: new Date().toISOString(),
  };
}
