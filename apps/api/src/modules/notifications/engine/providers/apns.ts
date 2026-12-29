import crypto from 'node:crypto';
import http2 from 'node:http2';
import { getBool, getSecret, getString } from '../../../settings/service.js';
import type { EngineDevice, EnginePayload, ProviderResult, PushProvider } from '../types.js';

/**
 * Apple Push Notification service — direct, with a token-based (.p8) key.
 *
 * Deliberately **not** Firebase. On iOS, routing through FCM means shipping a
 * Google dependency, a second identifier to keep in sync, and a hop through a
 * service that is unreliable from Iran — for a platform whose own push service
 * Apple hosts. The engine treats APNs as one more adapter, so the customer app on
 * iOS is a token and a payload, nothing else.
 *
 * The credential is an APNs auth key (`.p8`, ES256) with its Key ID and Team ID.
 * Those are settings, encrypted at rest like the Firebase service account, and
 * never leave the server.
 *
 * `signApnsJwt` and `apnsHost` are exported because they are the two parts worth
 * testing without an Apple account: the signature is verifiable with the public
 * key, and the host is the one string that decides whether a build reaches real
 * devices or the sandbox.
 */

export interface ApnsCredentials {
  teamId: string;
  keyId: string;
  privateKey: string;
  topic: string;
  sandbox: boolean;
}

const JWT_TTL_SECONDS = 45 * 60;
let cached: { jwt: string; at: number; keyId: string } | null = null;

/** Reset between tests or after a settings change. */
export function resetApnsCache(): void {
  cached = null;
}

export function apnsHost(sandbox: boolean): string {
  return sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
}

/**
 * ES256 JWT for APNs.
 *
 * The one subtlety: JOSE wants the raw 64-byte R‖S signature, not the DER
 * structure `crypto.sign` produces by default — hence `dsaEncoding`. Getting this
 * wrong yields a valid-looking token that Apple rejects with 403 for every
 * notification, which is a genuinely hard bug to see from the dashboard.
 */
export function signApnsJwt(input: { teamId: string; keyId: string; privateKey: string; issuedAt?: number }): string {
  const iat = input.issuedAt ?? Math.floor(Date.now() / 1000);
  const header = { alg: 'ES256', kid: input.keyId };
  const claims = { iss: input.teamId, iat };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signingInput = `${encode(header)}.${encode(claims)}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: input.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${signature.toString('base64url')}`;
}

async function credentials(): Promise<{ ok: true; value: ApnsCredentials } | { ok: false; problem: string }> {
  if (!(await getBool('push.apns_enabled'))) return { ok: false, problem: 'disabled' };
  const [teamId, keyId, privateKey, topic, environment] = await Promise.all([
    getString('push.apns_team_id').catch(() => ''),
    getString('push.apns_key_id').catch(() => ''),
    getSecret('push.apns_key_p8').catch(() => ''),
    getString('push.apns_bundle_id').catch(() => ''),
    getString('push.apns_environment').catch(() => 'production'),
  ]);
  const missing = [
    teamId ? '' : 'team id',
    keyId ? '' : 'key id',
    privateKey ? '' : 'auth key',
    topic ? '' : 'bundle id',
  ].filter(Boolean);
  if (missing.length) return { ok: false, problem: `apns-not-configured: ${missing.join(', ')}` };
  return {
    ok: true,
    value: { teamId, keyId, privateKey, topic, sandbox: environment.trim() === 'sandbox' },
  };
}

function bearer(creds: ApnsCredentials): string {
  const now = Date.now();
  if (cached && cached.keyId === creds.keyId && now - cached.at < JWT_TTL_SECONDS * 1000) return cached.jwt;
  const jwt = signApnsJwt({ teamId: creds.teamId, keyId: creds.keyId, privateKey: creds.privateKey });
  cached = { jwt, at: now, keyId: creds.keyId };
  return jwt;
}

/** Reason codes that mean the device token will never work again. */
const DEAD_REASONS = new Set(['Unregistered', 'BadDeviceToken', 'DeviceTokenNotForTopic', 'BadCollapseId']);

export const apnsProvider: PushProvider = {
  name: 'apns',
  channel: 'apns',

  async ready() {
    const creds = await credentials();
    return creds.ok ? { ok: true } : { ok: false, problem: creds.problem };
  },

  async send(device: EngineDevice, payload: EnginePayload): Promise<ProviderResult> {
    const creds = await credentials();
    if (!creds.ok) return { accepted: false, retryable: false, deadDevice: false, skipped: creds.problem };

    const body = JSON.stringify({
      aps: {
        alert: { title: payload.title, body: payload.body.slice(0, 500) },
        // APNs plays the app bundle's own sound by name; `default` is the only
        // one guaranteed to exist without shipping a caf file.
        sound: 'default',
        'thread-id': payload.tag.slice(0, 64),
      },
      // Everything else is data the app reads after it opens: no customer
      // details in the payload beyond the notice text the person is being shown.
      link: payload.link,
      kind: payload.kind,
      notificationId: payload.notificationId ?? '',
    });

    return await new Promise<ProviderResult>((resolve) => {
      let settled = false;
      let status = 0;
      const finish = (result: ProviderResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      let client: http2.ClientHttp2Session;
      try {
        client = http2.connect(apnsHost(creds.value.sandbox));
      } catch {
        finish({ accepted: false, retryable: true, deadDevice: false, code: 'NETWORK' });
        return;
      }
      const timer = setTimeout(() => {
        client.destroy();
        finish({ accepted: false, retryable: true, deadDevice: false, code: 'TIMEOUT' });
      }, 10_000);

      client.on('error', () => {
        clearTimeout(timer);
        finish({ accepted: false, retryable: true, deadDevice: false, code: 'NETWORK' });
      });
      // A connection that closes mid-request is a network failure, not a verdict
      // on the token.
      client.on('close', () => {
        clearTimeout(timer);
        finish({ accepted: false, retryable: true, deadDevice: false, code: 'NETWORK' });
      });

      const request = client.request({
        ':method': 'POST',
        ':path': `/3/device/${encodeURIComponent(device.token)}`,
        authorization: `bearer ${bearer(creds.value)}`,
        'apns-topic': creds.value.topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });

      let raw = '';
      request.setEncoding('utf8');
      request.on('response', (headers) => {
        status = Number(headers[':status'] ?? 0);
        if (status === 200) {
          // Apple took the message. That is acceptance, not delivery: the app
          // confirms display, and only that confirmation reaches the customer.
          finish({ accepted: true, retryable: false, deadDevice: false });
        } else if (status === 429 || status >= 500) {
          finish({ accepted: false, retryable: true, deadDevice: false, code: status === 429 ? 'QUOTA_EXCEEDED' : 'UNAVAILABLE' });
        }
        // 400/403/410 carry the useful part in the body; it arrives on `end`.
      });
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        clearTimeout(timer);
        client.close();
        if (!settled) finish(resultFromReason(raw, status));
      });
      request.on('error', () => {
        clearTimeout(timer);
        client.destroy();
        finish({ accepted: false, retryable: true, deadDevice: false, code: 'NETWORK' });
      });
      request.end(body);
    });
  },
};

/**
 * Map a non-200 APNs body to a result.
 *
 * Apple answers with `{"reason": "BadDeviceToken"}` and nothing else useful. The
 * split that matters is dead token (retire the device) versus everything else
 * (keep the job); an unknown reason is treated as retryable so a documentation
 * gap can never throw a notice away.
 */
export function resultFromReason(raw: string, status = 0): ProviderResult {
  let reason = '';
  try {
    reason = String((JSON.parse(raw || '{}') as any)?.reason ?? '');
  } catch {
    reason = '';
  }
  if (DEAD_REASONS.has(reason)) {
    return { accepted: false, retryable: false, deadDevice: true, code: reason.toUpperCase() };
  }
  const code = reason ? reason.toUpperCase() : status ? `HTTP_${status}` : 'OTHER';
  const retryable = !['PayloadTooLarge', 'BadTopic', 'TopicDisallowed', 'MissingTopic'].includes(reason);
  return { accepted: false, retryable, deadDevice: false, code: code.slice(0, 40) };
}
