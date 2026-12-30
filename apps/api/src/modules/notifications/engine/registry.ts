import { one, q, run, nowIso } from '../../../db/index.js';
import { deviceTransport, registerDevice } from '../fcm.js';
import type { EngineDevice, ProviderName } from './types.js';

/**
 * The device registry — the single place that knows which installations exist,
 * on which transport, and whether they may be pushed to.
 *
 * It unifies the two stores the project already had, because they answer the
 * same question in different words:
 *
 *   * `customer_devices` — native Android (FCM), iOS (APNs) and the in-app feed
 *     identity of a phone Google cannot reach.
 *   * `push_subscriptions` — Web Push subscriptions, one per browser profile.
 *
 * Both are exposed as `EngineDevice`s so the dispatcher never branches on
 * platform: a browser and a phone are two devices of the same person, and a
 * notice goes to all of them the same way.
 *
 * Ids are namespaced (`cd:`/`wp:`) so a job can point at a device from either
 * table without a schema joining them, and so deleting a device row never
 * destroys the history of what it received.
 */

const CD_PREFIX = 'cd:';
const WP_PREFIX = 'wp:';

export const deviceIdOf = (source: 'cd' | 'wp', id: unknown) => `${source === 'cd' ? CD_PREFIX : WP_PREFIX}${String(id)}`;

/** Which table a registry id points at. */
export function splitDeviceId(id: string): { source: 'cd' | 'wp'; raw: string } | null {
  if (id.startsWith(CD_PREFIX)) return { source: 'cd', raw: id.slice(CD_PREFIX.length) };
  if (id.startsWith(WP_PREFIX)) return { source: 'wp', raw: id.slice(WP_PREFIX.length) };
  return null;
}

function nativeProvider(row: { transport?: string | null; token: string; platform?: string | null }): ProviderName {
  const transport = String(row.transport ?? '').trim().toLowerCase();
  if (deviceTransport(row) === 'feed') return 'feed';
  // `apns` is stored as a transport for iOS registrations; every row written
  // before APNs existed says `fcm`, so the platform is the tie-breaker there.
  if (transport === 'apns') return 'apns';
  // Pushy is its own network — a phone on it is reachable even when Google is
  // not, which is the whole reason it exists here.
  if (transport === 'pushy') return 'pushy';
  const platform = String(row.platform ?? '').toLowerCase();
  return platform === 'ios' ? 'apns' : 'fcm';
}

function nativeDevices(rows: any[]): EngineDevice[] {
  return rows.map((row) => ({
    id: deviceIdOf('cd', row.id),
    userId: String(row.user_id),
    provider: nativeProvider(row),
    token: String(row.token ?? ''),
    platform: String(row.platform ?? 'android'),
    appVersion: String(row.app_version ?? ''),
    permission: String(row.permission ?? 'unknown'),
    active: row.active === undefined || row.active === null ? true : Number(row.active) === 1,
    failureCount: Number(row.failure_count ?? 0),
    lastSeenAt: row.last_seen_at ?? null,
    lastPushedAt: row.last_pushed_at ?? null,
  }));
}

function webDevices(rows: any[]): EngineDevice[] {
  return rows.map((row) => ({
    id: deviceIdOf('wp', row.id),
    userId: String(row.user_id),
    provider: 'webpush',
    token: String(row.endpoint ?? ''),
    platform: 'web',
    appVersion: '',
    permission: 'granted', // a subscription only exists after the browser said yes
    active: true, // an expired subscription is deleted on the provider's 404/410
    failureCount: 0,
    lastSeenAt: row.created_at ?? null,
    lastPushedAt: null,
  }));
}

/** Every installation of one account, retired ones included (for the admin view). */
export async function listDevices(userId: string): Promise<EngineDevice[]> {
  const [native, web] = await Promise.all([
    q<any>('SELECT * FROM customer_devices WHERE user_id = ? ORDER BY last_seen_at DESC', [userId]).catch(() => []),
    q<any>('SELECT * FROM push_subscriptions WHERE user_id = ?', [userId]).catch(() => []),
  ]);
  return [...nativeDevices(native), ...webDevices(web)];
}

/**
 * The devices a notice should actually be routed to.
 *
 * Two exclusions, both earned the hard way: a retired device (signed out, token
 * rejected) and a phone whose owner denied the notification permission. Pushing
 * to the second one is not harmless — on iOS the provider accepts it and nothing
 * is ever shown, which turns "accepted" into a lie on the dashboard.
 */
export async function activeDevices(userId: string): Promise<EngineDevice[]> {
  const devices = await listDevices(userId);
  return devices.filter((device) => device.active && device.permission !== 'denied' && device.provider !== 'feed');
}

/** All providers this account can be reached on, feed identity included. */
export async function reachableDevices(userId: string): Promise<EngineDevice[]> {
  const devices = await listDevices(userId);
  return devices.filter((device) => device.active && device.permission !== 'denied');
}

export async function findDevice(deviceId: string): Promise<EngineDevice | null> {
  const parsed = splitDeviceId(deviceId);
  if (!parsed) return null;
  if (parsed.source === 'cd') {
    const row = await one<any>('SELECT * FROM customer_devices WHERE id = ?', [parsed.raw]);
    return row ? nativeDevices([row])[0] : null;
  }
  const row = await one<any>('SELECT * FROM push_subscriptions WHERE id = ?', [parsed.raw]);
  return row ? webDevices([row])[0] : null;
}

/**
 * Record what the app reported about its permission, without touching the token.
 *
 * Called from the registration endpoint: a phone that revoked the permission is
 * still a known installation — it is simply one that cannot be told anything
 * until the person allows it again, and the dashboard must be able to say so.
 */
export async function setPermission(token: string, permission: string): Promise<void> {
  const value = ['granted', 'denied', 'unknown'].includes(permission) ? permission : 'unknown';
  await run('UPDATE customer_devices SET permission = ? WHERE token = ?', [value, token]).catch(() => undefined);
}

/**
 * Retire a device.
 *
 * Retirement, not deletion, for everything except an uninstall: the row is what
 * proves the account had a phone, what an operator needs to see in the device
 * list, and what keeps the delivery history readable. A dead token is reactivated
 * by the app's next registration (same token or a new one).
 */
export async function revokeDevice(deviceId: string, reason: string): Promise<void> {
  const parsed = splitDeviceId(deviceId);
  if (!parsed) return;
  const now = nowIso();
  if (parsed.source === 'cd') {
    await run(
      "UPDATE customer_devices SET active = 0, revoked_at = ?, token_state = 'invalid', last_error_code = ? WHERE id = ?",
      [now, reason.slice(0, 40), parsed.raw],
    ).catch(() => undefined);
    return;
  }
  // A Web Push subscription has no "retired" half-life: once the browser says
  // 404/410 the endpoint is gone for good, and keeping it only makes every later
  // send fail.
  await run('DELETE FROM push_subscriptions WHERE id = ?', [parsed.raw]).catch(() => undefined);
}

export async function noteDeviceSuccess(deviceId: string): Promise<void> {
  const parsed = splitDeviceId(deviceId);
  if (!parsed || parsed.source !== 'cd') return;
  await run(
    "UPDATE customer_devices SET failure_count = 0, last_pushed_at = ?, last_attempt_at = ?, last_error_code = NULL, token_state = 'valid' WHERE id = ?",
    [nowIso(), nowIso(), parsed.raw],
  ).catch(() => undefined);
}

export async function noteDeviceFailure(deviceId: string, code: string): Promise<void> {
  const parsed = splitDeviceId(deviceId);
  if (!parsed || parsed.source !== 'cd') return;
  await run(
    'UPDATE customer_devices SET failure_count = failure_count + 1, last_attempt_at = ?, last_error_code = ? WHERE id = ?',
    [nowIso(), String(code ?? 'OTHER').slice(0, 40), parsed.raw],
  ).catch(() => undefined);
}

/** Counts for the admin dashboard and the app's own status card. */
export async function registrySummary(): Promise<{
  total: number; active: number; fcm: number; apns: number; webpush: number; pushy: number; feed: number; denied: number;
}> {
  const native = await q<any>('SELECT token, transport, platform, active, permission FROM customer_devices').catch(() => []);
  const web = await q<any>('SELECT id FROM push_subscriptions').catch(() => []);
  const counts = { total: 0, active: 0, fcm: 0, apns: 0, webpush: 0, pushy: 0, feed: 0, denied: 0 };
  for (const row of native) {
    counts.total += 1;
    if (Number(row.active ?? 1) === 1) counts.active += 1;
    if (String(row.permission ?? '') === 'denied') counts.denied += 1;
    const provider = nativeProvider(row);
    counts[provider] += 1;
  }
  counts.total += web.length;
  counts.active += web.length;
  counts.webpush += web.length;
  return counts;
}

/**
 * Register (or refresh) one installation, with everything the engine needs to
 * route to it later.
 *
 * This is the single entry point for "an app told us it exists". It is
 * deliberately thin: the token rules and the owner reassignment stay in
 * `fcm.registerDevice` (there is exactly one place that decides what a valid
 * token is), and what the engine adds is the facts only it owns — the permission
 * the OS reported, the transport, and the fact that a registration always brings
 * a retired device back to life.
 */
export async function registerInstallation(input: {
  userId: string;
  token: string;
  transport?: string;
  installId?: string;
  platform?: string;
  permission?: string;
  appVersion?: string;
  deviceName?: string;
  deviceMaker?: string;
}): Promise<{ ok: boolean; transport?: string }> {
  const result = await registerDevice(input.userId, {
    token: input.token,
    transport: input.transport,
    installId: input.installId,
    platform: input.platform,
    appVersion: input.appVersion,
    deviceName: input.deviceName,
    deviceMaker: input.deviceMaker,
  });
  if (!result.ok) return { ok: false };
  const permission = ['granted', 'denied', 'unknown'].includes(String(input.permission ?? ''))
    ? String(input.permission)
    : 'unknown';
  await run(
    "UPDATE customer_devices SET active = 1, revoked_at = NULL, token_state = 'valid', permission = ? WHERE token = ?",
    [permission, String(input.token).trim()],
  ).catch(() => undefined);
  return { ok: true, transport: result.transport };
}
