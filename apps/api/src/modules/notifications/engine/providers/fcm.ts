import { pushConfig, sendToToken, tokenIsDead } from '../../fcm.js';
import { getString } from '../../../settings/service.js';
import type { EngineDevice, EnginePayload, ProviderResult, PushProvider } from '../types.js';

/**
 * Firebase Cloud Messaging — the Android (and, where GMS exists, everything
 * else) transport.
 *
 * This adapter is the *only* place the engine names Firebase. Everything about
 * Firebase that used to be spread through the codebase — the service account, the
 * project id, the access token cache, the v1 endpoint, the error vocabulary —
 * stays in `fcm.ts`; what the engine adds is a uniform answer: accepted, retry
 * later, or this token is dead.
 *
 * Note what is deliberately absent: no retry loop, no device bookkeeping, no
 * logging. Those belong to the dispatcher, so that a second provider (APNs) gets
 * exactly the same treatment without copying them.
 */
export const fcmProvider: PushProvider = {
  name: 'fcm',
  channel: 'fcm',

  async ready() {
    const config = await pushConfig();
    if (config.enabled && config.account) return { ok: true };
    return { ok: false, problem: config.problem || 'disabled' };
  },

  async send(device: EngineDevice, payload: EnginePayload): Promise<ProviderResult> {
    const config = await pushConfig();
    if (!config.enabled || !config.account) {
      return { accepted: false, retryable: false, deadDevice: false, skipped: config.problem || 'disabled' };
    }
    // Resolved here, not by the caller: the operator sets the proxy in the admin
    // panel, and a caller that forgot it would talk to Google directly — the one
    // request that fails behind a filtered network.
    const endpoint = await getString('push.fcm_endpoint').catch(() => '');
    const result = await sendToToken(
      config.account,
      device.token,
      {
        title: payload.title,
        body: payload.body.slice(0, 500),
        link: payload.link,
        tag: payload.tag.slice(0, 120),
        kind: payload.kind,
        notificationId: payload.notificationId,
        progress: payload.progress ?? null,
        stageLabel: payload.stageLabel ?? '',
      },
      { endpoint },
    );
    if (result.ok) return { accepted: true, retryable: false, deadDevice: false };
    const dead = tokenIsDead(result);
    const code = result.errorCode ?? 'OTHER';
    return {
      accepted: false,
      deadDevice: dead,
      // A dead token is not retried; everything else keeps its place in the
      // queue with a backoff. Recording a transient 503 as terminal is how a
      // notice silently disappears during a five-minute outage.
      retryable: !dead,
      code,
    };
  },
};
