import type { EngineDevice, ProviderResult, PushProvider } from '../types.js';

/**
 * The feed channel: the notice is already in the database, and this device reads
 * it from there.
 *
 * A phone that never gets a Firebase token (no Google Play services, filtered
 * network — `SERVICE_NOT_INTERNAL`) is not a phone that gets no notifications.
 * The app polls its own feed and raises the tray notification itself, and that
 * poll's confirmation (`POST /api/notifications/ack`) is what ends the retry
 * chain. So there is nothing to transmit, and pretending otherwise is how the
 * old code produced a wall of `NO_DEVICE` lines for an account that was fine.
 *
 * It still goes through the queue: the job row is the record that says "this
 * device was reachable through the feed for this notice", which is what the
 * dashboard and the retry logic read.
 */
export const feedProvider: PushProvider = {
  name: 'feed',
  channel: 'feed',

  async ready() {
    return { ok: true };
  },

  async send(_device: EngineDevice): Promise<ProviderResult> {
    // Accepted by construction: the row the app will fetch exists before any of
    // this runs, and it is the ack — not this call — that marks it delivered.
    return { accepted: true, retryable: false, deadDevice: false };
  },
};
