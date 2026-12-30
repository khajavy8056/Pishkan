/**
 * The vocabulary of the notification engine.
 *
 * Every module in `engine/` speaks these types and nothing else: the registry
 * produces `EngineDevice`s, the dispatcher hands them to a `PushProvider`, and a
 * `ProviderResult` is the only thing a provider is allowed to say about what
 * happened. That is the whole point of the central engine — a new platform is a
 * new adapter, not another code path that invents its own success semantics.
 */

/** The transport that actually reaches a device. */
export type ProviderName = 'fcm' | 'apns' | 'webpush' | 'pushy' | 'feed';

/**
 * Where one delivery stands.
 *
 * `provider_accepted` is intentionally not "delivered": FCM/APNs/Web Push
 * accepting a message means they took it, nothing more. Delivery and display are
 * confirmed by the device (the ack endpoint → `notifications.delivered_at`).
 * Recording acceptance as delivery is the mistake that makes the panel claim a
 * customer was notified when their phone was off.
 */
export type DeliveryState =
  | 'queued'
  | 'processing'
  | 'provider_accepted'
  | 'failed'
  | 'dead'
  | 'expired'
  | 'skipped';

/** A registered installation, whatever platform it lives on. */
export interface EngineDevice {
  /** Registry id: `cd:<customer_devices.id>` or `wp:<push_subscriptions.id>`. */
  id: string;
  userId: string;
  provider: ProviderName;
  /** Push token, APNs token or Web Push endpoint. Never leaves the server. */
  token: string;
  platform: string;
  appVersion: string;
  /** What the OS told the app: granted | denied | unknown. */
  permission: string;
  /** False once retired (sign-out, uninstall, provider said the token is dead). */
  active: boolean;
  failureCount: number;
  lastSeenAt: string | null;
  lastPushedAt: string | null;
}

/** One notice, as a provider needs it. Nothing customer-specific beyond this. */
export interface EnginePayload {
  title: string;
  body: string;
  link: string;
  tag: string;
  kind: string;
  notificationId?: string;
  progress?: number | null;
  stageLabel?: string;
  /** Which bundled sound the category plays (resolved from the template table). */
  sound?: string;
  /**
   * Where a *browser* tap should land.
   *
   * The stored `link` is written for the in-app bell and is not always a route
   * (support conversations use the machine pointer `chat:<ticketId>`). Native
   * devices want the pointer, the browser wants a real URL, so the caller
   * resolves it once and the engine passes it only to the Web Push adapter.
   */
  webUrl?: string;
}

/** What a provider reports back for one device. */
export interface ProviderResult {
  /**
   * The provider refused because *our* configuration is wrong (a rejected API
   * key), not because of this device.
   *
   * The job must still be parked — retrying a bad credential forever is how a
   * queue fills with noise — but the device's failure counter stays untouched:
   * the phone is fine and the customer should not be told otherwise.
   */
  configError?: boolean;
  /** The provider took the message. Not a delivery. */
  accepted: boolean;
  /** Worth another attempt (timeout, 5xx, rate limit). */
  retryable: boolean;
  /** The token can never work again — retire the device. */
  deadDevice: boolean;
  /** Machine code, from a fixed vocabulary; never provider free text. */
  code?: string;
  /** Set when nothing was attempted (provider disabled, no credentials). */
  skipped?: string;
}

export interface PushProvider {
  name: ProviderName;
  /** The delivery-log channel this provider writes to. */
  channel: string;
  /** Can this provider send right now? A reason when it cannot. */
  ready(): Promise<{ ok: boolean; problem?: string }>;
  send(device: EngineDevice, payload: EnginePayload): Promise<ProviderResult>;
}

/** Counters shaped like the historical `pushToUsers` result, plus the new ones. */
export interface DispatchSummary {
  sent: number;
  failed: number;
  withoutDevice: number;
  feed: number;
  unconfirmed: number;
  unknown: boolean;
  skipped: string;
  /**
   * How many jobs were left in the queue for another attempt.
   *
   * A caller that must not send twice (a broadcast) turns this into "outcome
   * unsettled" instead of "failed": the engine will retry, and the device
   * collapses the second copy by tag.
   */
  retried?: number;
  /**
   * True when nothing was attempted because the channel itself is off (push
   * disabled, category muted). A caller must not read that as "the phone is
   * broken": a broadcast that reports it is paused, not failed.
   */
  notAttempted?: boolean;
}

export const emptySummary = (skipped = ''): DispatchSummary => ({
  sent: 0,
  failed: 0,
  withoutDevice: 0,
  feed: 0,
  unconfirmed: 0,
  unknown: false,
  skipped,
  retried: 0,
});
