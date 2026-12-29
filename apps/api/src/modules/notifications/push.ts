import { one, q, run, nowIso } from '../../db/index.js';
import { decryptSecret, encryptSecret, id } from '../../lib/crypto.js';
import { getBool } from '../settings/service.js';
import { logEvent } from '../logging/service.js';

/**
 * Web Push for staff devices ("a new case just landed in the free queue").
 *
 * Everything here is best-effort by design: a missing push service or a stale
 * subscription must never break the business flow that triggered it. The
 * VAPID key pair is generated once per installation and kept in the database;
 * subscriptions are per device and pruned when the push service says they
 * are gone (404/410).
 */

let webpushCache: any | null = null;
async function webpush() {
  if (!webpushCache) {
    const mod: any = await import('web-push');
    webpushCache = mod.default ?? mod;
  }
  return webpushCache;
}

let keysCache: { publicKey: string; privateKey: string } | null = null;

export async function ensureVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  if (keysCache) return keysCache;
  const existing = await one<any>('SELECT public_key, private_key FROM push_config WHERE id = 1');
  if (existing) {
    const privateKey = decryptSecret(existing.private_key);
    if (!privateKey) throw new Error('Unable to decrypt VAPID key');
    if (!existing.private_key.startsWith('v1:')) {
      await run('UPDATE push_config SET private_key = ? WHERE id = 1 AND private_key = ?', [encryptSecret(privateKey), existing.private_key]);
    }
    keysCache = { publicKey: existing.public_key, privateKey };
    return keysCache;
  }
  const wp = await webpush();
  const generated = wp.generateVAPIDKeys();
  await run(
    'INSERT INTO push_config (id, public_key, private_key, created_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
    [generated.publicKey, encryptSecret(generated.privateKey), nowIso()],
  );
  const stored = await one<any>('SELECT public_key, private_key FROM push_config WHERE id = 1');
  keysCache = {
    publicKey: stored?.public_key ?? generated.publicKey,
    privateKey: stored ? decryptSecret(stored.private_key) : generated.privateKey,
  };
  if (!keysCache.privateKey) { keysCache = null; throw new Error('Unable to decrypt VAPID key'); }
  return keysCache;
}

export async function pushPublicKey(): Promise<{ enabled: boolean; publicKey: string | null }> {
  const enabled = await getBool('sms.push_enabled');
  if (!enabled) return { enabled: false, publicKey: null };
  const keys = await ensureVapidKeys();
  return { enabled: true, publicKey: keys.publicKey };
}

export async function subscribePush(
  userId: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
) {
  const endpoint = String(subscription.endpoint ?? '').slice(0, 1000);
  const p256dh = String(subscription.keys?.p256dh ?? '').slice(0, 300);
  const auth = String(subscription.keys?.auth ?? '').slice(0, 300);
  if (!endpoint.startsWith('https://') || p256dh.length < 10 || auth.length < 5) {
    throw new Error('اشتراک اعلان نامعتبر است.');
  }
  await run(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
    [id('psub'), userId, endpoint, p256dh, encryptSecret(auth), nowIso()],
  );
  return { subscribed: true };
}

export async function unsubscribePush(userId: string, endpoint: string) {
  await run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [userId, String(endpoint ?? '')]);
  return { subscribed: false };
}

export async function pushSubscriptionCount(userId: string): Promise<number> {
  const row = await one<{ c: number }>('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?', [userId]);
  return Number(row?.c ?? 0);
}

/** Check whether this browser's current endpoint is actually registered server-side. */
export async function hasPushSubscription(userId: string, endpoint: string): Promise<boolean> {
  const row = await one<{ id: string }>(
    'SELECT id FROM push_subscriptions WHERE user_id = ? AND endpoint = ? LIMIT 1',
    [userId, endpoint],
  );
  return Boolean(row);
}

/**
 * Send one notice to one subscription, by registry device id (`wp:<id>`).
 *
 * The engine needs per-device results — "this browser accepted", "this endpoint
 * is gone", "this one timed out" — because each becomes a separate queue job.
 * The bulk helper below keeps its historical shape for the call sites that only
 * want counters; both go through this function, so the encryption, the
 * 404/410 cleanup and the "never log an endpoint" rule exist once.
 */
export async function sendWebPushToDevice(
  subscriptionId: string,
  payload: { title: string; body: string; url?: string; tag?: string },
): Promise<{ accepted: boolean; retryable: boolean; deadDevice: boolean; code?: string; skipped?: string }> {
  try {
    if (!(await getBool('sms.push_enabled'))) {
      return { accepted: false, retryable: false, deadDevice: false, skipped: 'disabled' };
    }
    const row = await one<any>('SELECT * FROM push_subscriptions WHERE id = ?', [subscriptionId]);
    if (!row) return { accepted: false, retryable: false, deadDevice: true, code: 'NOT_FOUND' };
    const keys = await ensureVapidKeys();
    const wp = await webpush();
    wp.setVapidDetails('mailto:support@pishkan.example', keys.publicKey, keys.privateKey);
    const auth = decryptSecret(row.auth);
    if (!auth) throw new Error('Unable to decrypt push subscription');
    if (!row.auth.startsWith('v1:')) {
      await run('UPDATE push_subscriptions SET auth = ? WHERE id = ? AND auth = ?', [encryptSecret(auth), row.id, row.auth]);
    }
    await wp.sendNotification(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth } },
      JSON.stringify(payload),
      { TTL: 3600 },
    );
    return { accepted: true, retryable: false, deadDevice: false };
  } catch (error: any) {
    const status = Number(error?.statusCode ?? 0);
    // 404/410 is the browser saying the subscription no longer exists.
    if (status === 404 || status === 410) {
      return { accepted: false, retryable: false, deadDevice: true, code: status === 410 ? 'GONE' : 'NOT_FOUND' };
    }
    if (status >= 400 && status < 500) {
      return { accepted: false, retryable: false, deadDevice: false, code: `HTTP_${status}` };
    }
    if (status >= 500) {
      return { accepted: false, retryable: true, deadDevice: false, code: `HTTP_${status}` };
    }
    return { accepted: false, retryable: true, deadDevice: false, code: 'NETWORK' };
  }
}

export type WebPushResult = { sent: number; unconfirmed: number; skipped: string; unknown: boolean };

/** Send to registered web devices. Counts are provider acceptance, not delivery. */
export async function sendPushToUsersDetailed(
  userIds: string[],
  payload: { title: string; body: string; url?: string; tag?: string },
): Promise<WebPushResult> {
  let sent = 0;
  let unconfirmed = 0;
  try {
    if (!userIds.length) return { sent, unconfirmed, skipped: 'no-users', unknown: false };
    if (!(await getBool('sms.push_enabled'))) return { sent, unconfirmed, skipped: 'disabled', unknown: false };
    const keys = await ensureVapidKeys();
    const wp = await webpush();
    wp.setVapidDetails('mailto:support@pishkan.example', keys.publicKey, keys.privateKey);
    const rows = await q<any>(
      `SELECT * FROM push_subscriptions WHERE user_id IN (${userIds.map(() => '?').join(',')})`,
      userIds,
    );
    const failures = { expired: 0, rejected: 0, upstream: 0, networkOrOther: 0 };
    for (const row of rows) {
      try {
        const auth = decryptSecret(row.auth);
        if (!auth) throw new Error('Unable to decrypt push subscription');
        if (!row.auth.startsWith('v1:')) {
          await run('UPDATE push_subscriptions SET auth = ? WHERE id = ? AND auth = ?', [encryptSecret(auth), row.id, row.auth]);
        }
        await wp.sendNotification(
          { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth } },
          JSON.stringify(payload),
          { TTL: 3600 },
        );
        sent += 1;
      } catch (error: any) {
        unconfirmed += 1;
        const status = Number(error?.statusCode);
        if (status === 404 || status === 410) {
          failures.expired += 1;
          await run('DELETE FROM push_subscriptions WHERE id = ?', [row.id]).catch(() => undefined);
        } else if (status >= 400 && status < 500) failures.rejected += 1;
        else if (status >= 500 && status < 600) failures.upstream += 1;
        else failures.networkOrOther += 1;
      }
    }
    if (Object.values(failures).some(Boolean)) {
      // Never log the raw error, endpoint, keys or payload: web-push errors can
      // contain device URLs. Counts help distinguish stale, rejected and
      // unreachable services without leaking subscription credentials.
      await logEvent({ level: 'WARNING', category: 'network', action: 'web_push.delivery_failed', result: 'failure',
        message: 'Web Push delivery failed for some devices.', details: failures }).catch(() => undefined);
    }
    return { sent, unconfirmed, skipped: '', unknown: false };
  } catch {
    await logEvent({ level: 'WARNING', category: 'network', action: 'web_push.unavailable', result: 'failure',
      message: 'Web Push service could not be initialized.' }).catch(() => undefined);
    // A failure after sending to some devices is not proof that no others were
    // accepted. Keep known counts and flag the overall outcome as uncertain.
    return { sent, unconfirmed, skipped: 'unavailable', unknown: true };
  }
}

/** Legacy callers intentionally receive the original best-effort shape. */
export async function sendPushToUsers(
  userIds: string[],
  payload: { title: string; body: string; url?: string; tag?: string },
): Promise<{ sent: number }> {
  const result = await sendPushToUsersDetailed(userIds, payload);
  return { sent: result.sent };
}
