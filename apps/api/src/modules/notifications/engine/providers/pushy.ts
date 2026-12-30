import { getBool, getString, getSecret } from '../../../settings/service.js';
import type { EngineDevice, EnginePayload, ProviderResult, PushProvider } from '../types.js';

/**
 * Pushy (pushy.me) — the transport for phones Firebase cannot reach.
 *
 * ## Why a second native transport
 *
 * On a phone inside Iran, FCM is unavailable more often than not: Google Play
 * services may be missing entirely, or the Firebase endpoints are filtered, which
 * the SDK reports as `SERVICE_NOT_INTERNAL`. The engine already keeps those
 * phones informed through the feed (the app polls and raises the notification
 * itself), but the feed is *minutes* late and depends on Android letting the
 * background job run. Pushy is a paid push service whose socket is not Google's,
 * so the same phone can be reached instantly — it is the difference between
 * "اعلان با تأخیر می‌آید" and a real notification.
 *
 * ## What this adapter does *not* do
 *
 * It does not build the notification. Pushy is asked to deliver the same
 * data-only payload FCM gets, and the app renders it with `PushRenderer`, which
 * is what keeps one icon, one set of channels, one deep-link behaviour and one
 * per-category sound across both transports. A `notification` block would hand
 * rendering to Pushy and silently bring back the plain white square on vendor
 * ROMs.
 *
 * ## Failure vocabulary
 *
 * Pushy answers with an HTTP status and a small JSON body. The mapping is
 * deliberately conservative:
 *
 *   * 2xx with a successful body → accepted (never "delivered": the device's ack
 *     is the only thing that proves a human saw it);
 *   * 401/403 → the API key is wrong. Retrying cannot fix a credential, so this
 *     is reported as a configuration failure and the job is parked, not looped;
 *   * 400/404/410 that mentions the token → the token is gone; retire the device;
 *   * 429 and 5xx → Pushy's own limit or outage: retry later;
 *   * anything else → retry, because an unknown answer from a provider is not
 *     proof that the message was lost.
 */

const DEFAULT_ENDPOINT = 'https://api.pushy.me';

export interface PushyConfig {
  enabled: boolean;
  secretKey: string;
  endpoint: string;
  /** A safe sentence for the panel; never contains the key. */
  problem: string;
}

export async function pushyConfig(): Promise<PushyConfig> {
  const [enabled, secretKey, endpoint] = await Promise.all([
    getBool('push.pushy_enabled').catch(() => false),
    getSecret('push.pushy_secret_key').catch(() => ''),
    getString('push.pushy_endpoint').catch(() => ''),
  ]);
  const key = String(secretKey ?? '').trim();
  if (!enabled) return { enabled: false, secretKey: '', endpoint: endpoint || DEFAULT_ENDPOINT, problem: 'ارسال از مسیر Pushy خاموش است.' };
  if (!key) return { enabled: false, secretKey: '', endpoint: endpoint || DEFAULT_ENDPOINT, problem: 'کلید محرمانهٔ Pushy وارد نشده است.' };
  return { enabled: true, secretKey: key, endpoint: (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, ''), problem: '' };
}

/** The data-only payload both transports render identically. */
function pushData(payload: EnginePayload): Record<string, string> {
  return {
    title: payload.title ?? '',
    body: payload.body ?? '',
    link: payload.link ?? '',
    notificationId: payload.notificationId ?? '',
    tag: payload.tag ?? '',
    kind: payload.kind ?? 'info',
    progress: typeof payload.progress === 'number' ? String(Math.round(payload.progress * 100)) : '',
    stageLabel: payload.stageLabel ?? '',
    sound: payload.sound ?? '',
  };
}

/**
 * Read Pushy's answer.
 *
 * Kept as a pure function so the mapping is testable without a network: the
 * interesting behaviour is what each *answer* means, not that JSON travels.
 */
export function resultFromPushy(status: number, body: unknown): ProviderResult {
  const text = (() => {
    if (typeof body === 'string') return body;
    try { return JSON.stringify(body ?? {}); } catch { return ''; }
  })();
  const lower = text.toLowerCase();
  const success = typeof body === 'object' && body !== null && (body as { success?: unknown }).success !== false;

  if (status >= 200 && status < 300 && success) {
    return { accepted: true, retryable: false, deadDevice: false };
  }
  if (status === 401 || status === 403) {
    // A wrong key is not a device problem and not a temporary one: park the job
    // with a code the operator can act on.
    return { accepted: false, retryable: false, deadDevice: false, configError: true, code: 'PUSHY_AUTH' };
  }
  if (status === 429) {
    return { accepted: false, retryable: true, deadDevice: false, code: 'HTTP_429' };
  }
  if (status >= 500) {
    return { accepted: false, retryable: true, deadDevice: false, code: `HTTP_${status}` };
  }
  if (status === 404 || status === 410 || (status === 400 && /token/.test(lower))) {
    return { accepted: false, retryable: false, deadDevice: true, code: status === 410 ? 'GONE' : 'NOT_FOUND' };
  }
  if (status === 400) {
    // A rejected payload is our bug, not the phone's; retrying the identical body
    // would loop forever.
    return { accepted: false, retryable: false, deadDevice: false, code: 'HTTP_400' };
  }
  return { accepted: false, retryable: true, deadDevice: false, code: 'NETWORK' };
}

export const pushyProvider: PushProvider = {
  name: 'pushy',
  channel: 'pushy',

  async ready() {
    const config = await pushyConfig();
    return config.enabled ? { ok: true } : { ok: false, problem: config.problem || 'disabled' };
  },

  async send(device: EngineDevice, payload: EnginePayload): Promise<ProviderResult> {
    const config = await pushyConfig();
    if (!config.enabled) {
      return { accepted: false, retryable: false, deadDevice: false, skipped: config.problem || 'disabled' };
    }
    const url = `${config.endpoint}/push?api_key=${encodeURIComponent(config.secretKey)}`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // `data` only: the app renders the notification (see the file header).
        body: JSON.stringify({ to: device.token, data: pushData(payload), time_to_live: 86_400 }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = await response.json().catch(() => ({}));
      const result = resultFromPushy(response.status, body);
      // Never echo Pushy's message: a rejected key means both the request URL
      // (which contains it) and the provider's text are sensitive.
      return result;
    } catch {
      // Network failure or timeout: the message may or may not have reached
      // Pushy, so the job stays queued and is retried with a backoff.
      return { accepted: false, retryable: true, deadDevice: false, code: 'NETWORK' };
    }
  },
};
