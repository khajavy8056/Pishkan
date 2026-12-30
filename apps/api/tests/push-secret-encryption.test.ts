import { beforeAll, describe, expect, it, vi } from 'vitest';
import { app, adminSession } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { decryptSecret } from '../src/lib/crypto.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { ensureVapidKeys, sendWebPushToDevice, subscribePush } from '../src/modules/notifications/push.js';
import { updateSettings } from '../src/modules/settings/service.js';

const sendNotification = vi.fn(async () => ({}));
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification } }));

let userId = '';
beforeAll(async () => {
  await app();
  await adminSession();
  const user = await one<{ id: string }>("SELECT id FROM users WHERE username = ?", ['testadmin']);
  userId = user!.id;
  await updateSettings({ 'sms.push_enabled': true }, { id: 'test', name: 'test' });
});

describe('Web Push secret storage', () => {
  it('migrates an existing plaintext VAPID key without changing the public key', async () => {
    await run('DELETE FROM push_config');
    await run('INSERT INTO push_config (id, public_key, private_key, created_at) VALUES (1, ?, ?, ?)', ['public-original', 'legacy-private-key', new Date().toISOString()]);
    expect(await ensureVapidKeys()).toEqual({ publicKey: 'public-original', privateKey: 'legacy-private-key' });
    const row = await one<any>('SELECT * FROM push_config WHERE id = 1');
    expect(row.private_key).toMatch(/^v1:/);
    expect(row.private_key).not.toContain('legacy-private-key');
    expect(decryptSecret(row.private_key)).toBe('legacy-private-key');
  });

  it('encrypts new auth secrets and migrates legacy auth on delivery', async () => {
    const endpoint = 'https://example.com/push/new';
    await subscribePush(userId, { endpoint, keys: { p256dh: 'public-encryption-key', auth: 'new-auth-secret' } });
    const row = await one<any>('SELECT * FROM push_subscriptions WHERE endpoint = ?', [endpoint]);
    expect(row.auth).toMatch(/^v1:/);
    expect(decryptSecret(row.auth)).toBe('new-auth-secret');
    await run('UPDATE push_subscriptions SET auth = ? WHERE id = ?', ['legacy-auth-secret', row.id]);
    // The engine's web-push adapter is the only sender now; the repair below is
    // exercised through it rather than through a parallel helper.
    await updateSettings({ 'sms.push_enabled': true }, { id: 'test', name: 'web-push' });
    const result = await sendWebPushToDevice(row.id, { title: 'hello', body: 'body' });
    expect(result.accepted).toBe(true);
    expect(sendNotification).toHaveBeenCalledWith(expect.objectContaining({ keys: { p256dh: 'public-encryption-key', auth: 'legacy-auth-secret' } }), expect.any(String), expect.any(Object));
    const migrated = await one<any>('SELECT auth FROM push_subscriptions WHERE id = ?', [row.id]);
    expect(migrated.auth).toMatch(/^v1:/);
    expect(decryptSecret(migrated.auth)).toBe('legacy-auth-secret');
  });
});
