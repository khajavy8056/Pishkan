import { sendWebPushToDevice } from '../../push.js';
import { splitDeviceId } from '../registry.js';
import type { EngineDevice, EnginePayload, ProviderResult, PushProvider } from '../types.js';

/**
 * Web Push (VAPID) — browsers and installed PWAs, staff panel and customer site
 * alike.
 *
 * Each browser profile is its own device, which is the only model that survives
 * reality: one person has a desktop in the office and a phone in their pocket,
 * and the browser decides for itself when a subscription expires. A 404/410 from
 * the push service is the browser saying "this endpoint is gone", so the device
 * is retired rather than retried forever.
 */
export const webPushProvider: PushProvider = {
  name: 'webpush',
  channel: 'web',

  async ready() {
    return { ok: true }; // per-subscription readiness is decided at send time
  },

  async send(device: EngineDevice, payload: EnginePayload): Promise<ProviderResult> {
    const parsed = splitDeviceId(device.id);
    if (!parsed || parsed.source !== 'wp') {
      return { accepted: false, retryable: false, deadDevice: true, code: 'NOT_FOUND' };
    }
    return sendWebPushToDevice(parsed.raw, {
      title: payload.title,
      body: payload.body.slice(0, 180),
      // A browser needs a real route, not the in-app pointer.
      url: payload.webUrl || payload.link,
      tag: payload.tag.slice(0, 64),
    });
  },
};
