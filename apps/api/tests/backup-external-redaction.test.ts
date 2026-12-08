import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, adminSession } from './helpers.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { createBackup } from '../src/modules/system/backup.js';
import { q } from '../src/db/index.js';

const actor = { id: 'test', name: 'test' };
afterEach(() => vi.unstubAllGlobals());

describe('external backup failures', () => {
  it('does not expose or persist arbitrary provider errors', async () => {
    const server = await app();
    const admin = await adminSession();
    await updateSettings({ 'backup.external_target': 'gdrive', 'backup.gdrive_client_id': 'test-client', 'backup.gdrive_client_secret': 'test-secret', 'backup.gdrive_refresh_token': 'test-refresh', 'backup.verify_after_backup': false }, actor, { confirmCritical: true });
    const secret = 'provider-opaque-private-secret';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error_description: secret }), { status: 400, headers: { 'content-type': 'application/json' } })));
    const connection = await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).expect(200);
    expect(connection.body.data.ok).toBe(false);
    expect(JSON.stringify(connection.body)).not.toContain(secret);
    const backup = await createBackup(actor, 'external-redaction-test', { dbOnly: true });
    const transfer = await request(server).post(`/api/system/backups/${backup.id}/transfer`).set('Cookie', admin.cookie).expect(200);
    expect(transfer.body.data.failed).toBeGreaterThan(0);
    expect(JSON.stringify(transfer.body)).not.toContain(secret);
    const rows = await q<any>('SELECT error FROM backup_transfers WHERE backup_id = ?', [backup.id]);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(secret);
  }, 60_000);
});
