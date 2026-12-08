import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateSettings } from '../src/modules/settings/service.js';
import { createBackup } from '../src/modules/system/backup.js';
import { testExternalTarget, transferBackup, transferBackupToConfiguredTargets } from '../src/modules/system/backup-external.js';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADMIN, adminSession, app, customerSession } from './helpers.js';
import { q, run } from '../src/db/index.js';

const actor = { id: 'test', name: 'drive-test' };
afterEach(() => vi.unstubAllGlobals());

/** Protocol mock only: no real Google account or network connection. */
function mockDrive(options: { corrupt?: boolean; invalidSession?: boolean; failDelete?: boolean } = {}) {
  const files = new Map<string, Buffer>();
  let next = 0;
  let deleted = 0;
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: any) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'fake-access' });
    if (url.includes('/drive/v3/about')) return Response.json({ user: { emailAddress: 'test@example.invalid' } });
    if (url.includes('/upload/drive/v3/files')) return new Response('', { status: 200, headers: { location: options.invalidSession ? 'https://evil.example/upload' : 'https://www.googleapis.com/upload-session' } });
    if (url === 'https://www.googleapis.com/upload-session') {
      const chunks: Buffer[] = [];
      for await (const chunk of init.body) chunks.push(Buffer.from(chunk));
      const data = Buffer.concat(chunks);
      const id = `fake_${++next}`;
      files.set(id, data);
      return Response.json({ id, size: String(data.length) });
    }
    const match = url.match(/\/drive\/v3\/files\/(fake_\d+)(\?alt=media)?$/);
    if (match && init?.method === 'DELETE') {
      if (options.failDelete) return new Response(null, { status: 403 });
      files.delete(match[1]!); deleted++; return new Response(null, { status: 204 });
    }
    if (match?.[2]) {
      const data = files.get(match[1]!)!;
      return new Response(options.corrupt ? Buffer.alloc(data.length, 0) : data);
    }
    throw new Error(`Unexpected test request ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { files, fetchMock, get deleted() { return deleted; } };
}

async function configure() {
  await app();
  await updateSettings({
    'backup.external_target': 'gdrive',
    'backup.gdrive_client_id': 'fake-client',
    'backup.gdrive_client_secret': 'fake-secret',
    'backup.gdrive_refresh_token': 'fake-refresh',
    'backup.gdrive_folder_id': '',
    'backup.verify_after_backup': false,
  }, actor, { confirmCritical: true });
}

describe('Google Drive read-back protocol (mocked)', () => {
  it('writes, reads, compares and deletes only a random test object', async () => {
    await configure();
    const mock = mockDrive();
    const result = await testExternalTarget();
    expect(result.ok).toBe(true);
    expect(mock.deleted).toBe(1);
    expect(mock.files.size).toBe(0);
    expect(mock.fetchMock.mock.calls.some(([url]) => String(url).includes('alt=media'))).toBe(true);
  });

  it('marks a backup verified only after comparing the remote bytes', async () => {
    await configure();
    const mock = mockDrive();
    const backup = await createBackup(actor, 'drive-verified-test', { dbOnly: true });
    const result = await transferBackup(backup.id);
    expect(result.uploaded).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.pruned).toBe(0);
    expect(mock.files.size).toBe(1);
    expect(mock.fetchMock.mock.calls.some(([url]) => String(url).includes('alt=media'))).toBe(true);
  }, 60_000);

  it('continues to mocked Drive when an earlier configured SFTP destination fails', async () => {
    await configure();
    await updateSettings({ 'backup.external_multi_enabled': true, 'backup.external_sftp_enabled': true,
      'backup.external_ftp_enabled': false, 'backup.external_gdrive_enabled': true,
      'backup.sftp_host': '', 'backup.sftp_username': '' }, actor, { confirmCritical: true });
    const mock = mockDrive();
    try {
      const backup = await createBackup(actor, 'drive-multi-test', { dbOnly: true });
      const result = await transferBackupToConfiguredTargets(backup.id);
      expect(result.failed).toBeGreaterThan(0);
      expect(result.targets[0]).toMatchObject({ target: 'sftp', uploaded: 0 });
      expect(result.targets[1]).toMatchObject({ target: 'gdrive', uploaded: 1, failed: 0 });
      expect(mock.files.size).toBe(1);
    } finally {
      await updateSettings({ 'backup.external_multi_enabled': false, 'backup.external_sftp_enabled': false,
        'backup.external_gdrive_enabled': false }, actor, { confirmCritical: true });
    }
  }, 60_000);

  it('rejects same-size corrupted remote bytes and preserves the local backup', async () => {
    await configure();
    mockDrive({ corrupt: true });
    expect((await testExternalTarget()).ok).toBe(false);
    const backup = await createBackup(actor, 'drive-corruption-test', { dbOnly: true });
    const result = await transferBackup(backup.id);
    expect(result.uploaded).toBe(0);
    expect(result.failed).toBeGreaterThan(0);
  }, 60_000);

  it.each([false, true])('prunes only recorded Drive files after complete transfer; deletion failure is explicit (%s)', async (failDelete) => {
    await configure();
    await updateSettings({ 'backup.external_multi_enabled': false, 'backup.external_prune_enabled': false, 'backup.external_retention': 1,
      'backup.external_retention_days': 1, 'backup.include_uploads': true, 'backup.include_code': false } as any, actor, { confirmCritical: true });
    const mock = mockDrive({ failDelete });
    try {
      const old = await createBackup(actor, 'drive-retention-old');
      await run('UPDATE backups SET created_at = ? WHERE id = ?', [new Date(Date.now() - 10 * 86400_000).toISOString(), old.id]);
      expect((await transferBackupToConfiguredTargets(old.id)).failed).toBe(0);
      const oldParts = await q<any>('SELECT p.* FROM backup_offsite_parts p JOIN backup_offsite_batches b ON b.id = p.batch_id WHERE b.backup_id = ?', [old.id]);
      expect(oldParts).toHaveLength(2);
      mock.files.set('fake_999', Buffer.from('unrelated'));
      await updateSettings({ 'backup.external_prune_enabled': true } as any, actor, { confirmCritical: true });
      const current = await createBackup(actor, 'drive-retention-new');
      const result = await transferBackupToConfiguredTargets(current.id);
      expect(result.failed).toBe(0);
      expect(mock.files.has('fake_999')).toBe(true);
      const batch = (await q<any>('SELECT * FROM backup_offsite_batches WHERE backup_id = ?', [old.id]))[0];
      if (failDelete) {
        expect(result.pruned).toBe(0); expect(result.retentionError).toBeTruthy();
        expect(batch.status).toBe('partial');
        expect((await q<any>("SELECT * FROM backup_transfers WHERE backup_id = ? AND status = 'delete_unknown'", [old.id]))).toHaveLength(1);
        const paused = await transferBackupToConfiguredTargets(current.id);
        expect(paused.failed).toBe(0); expect(paused.pruned).toBe(0); expect(paused.retentionError).toBeTruthy();
        // A changed selection/identity must not bypass an unresolved incident.
        await run('UPDATE backup_offsite_batches SET destinations = ? WHERE id = ?', ['{"sftp":"old-identity","gdrive":"old-identity"}', batch.id]);
        const changedIdentity = await transferBackupToConfiguredTargets(current.id);
        expect(changedIdentity.failed).toBe(0); expect(changedIdentity.pruned).toBe(0); expect(changedIdentity.retentionError).toBeTruthy();
        const server = await app(), admin = await adminSession(), customer = await customerSession();
        const endpoint = `/api/system/backups/retention/incidents/${batch.id}/review`;
        await request(server).post(endpoint).set('Cookie', customer.cookie).send({ confirmation: 'REVIEWED', password: ADMIN.password }).expect(403);
        await request(server).post(endpoint).set('Cookie', admin.cookie).send({ confirmation: 'REVIEWED', password: 'wrong' }).expect(400);
        const incidents = await request(server).get('/api/system/backups/retention/incidents').set('Cookie', admin.cookie).expect(200);
        expect(incidents.body.data.some((item: any) => item.id === batch.id)).toBe(true);
        const previousDeleted = mock.deleted;
        await request(server).post(endpoint).set('Cookie', admin.cookie).send({ confirmation: 'REVIEWED', password: ADMIN.password }).expect(200);
        expect(mock.deleted).toBe(previousDeleted);
        expect((await q<any>('SELECT status FROM backup_offsite_batches WHERE id = ?', [batch.id]))[0].status).toBe('reviewed');
      } else {
        expect(result.pruned).toBe(2); expect(result.retentionError).toBeUndefined(); expect(batch.status).toBe('deleted');
        for (const part of oldParts) expect(mock.files.has(part.remote_path.slice(7))).toBe(false);
      }
    } finally {
      await updateSettings({ 'backup.external_prune_enabled': false, 'backup.include_code': true } as any, actor, { confirmCritical: true });
    }
  }, 60_000);

  it('does not delete older files if a retained copy was corrupted after its original transfer', async () => {
    await configure();
    await updateSettings({ 'backup.external_multi_enabled': false, 'backup.external_prune_enabled': false,
      'backup.external_retention': 2, 'backup.external_retention_days': 1, 'backup.gdrive_folder_id': 'corrupt_folder_id', 'backup.include_uploads': true, 'backup.include_code': false } as any, actor, { confirmCritical: true });
    const mock = mockDrive();
    try {
      const old = await createBackup(actor, 'drive-retention-old-corrupt');
      await run('UPDATE backups SET created_at = ? WHERE id = ?', [new Date(Date.now() - 10 * 86400_000).toISOString(), old.id]);
      expect((await transferBackupToConfiguredTargets(old.id)).failed).toBe(0);
      const retained = await createBackup(actor, 'drive-retention-kept-corrupt');
      await run('UPDATE backups SET created_at = ? WHERE id = ?', [new Date(Date.now() - 3600_000).toISOString(), retained.id]);
      expect((await transferBackupToConfiguredTargets(retained.id)).failed).toBe(0);
      const part = (await q<any>('SELECT p.* FROM backup_offsite_parts p JOIN backup_offsite_batches b ON b.id = p.batch_id WHERE b.backup_id = ? LIMIT 1', [retained.id]))[0];
      const fileId = part.remote_path.slice(7), original = mock.files.get(fileId)!;
      mock.files.set(fileId, Buffer.alloc(original.length, 7));
      await updateSettings({ 'backup.external_prune_enabled': true } as any, actor, { confirmCritical: true });
      const current = await createBackup(actor, 'drive-retention-trigger');
      const result = await transferBackupToConfiguredTargets(current.id);
      expect(result.failed).toBe(0); expect(result.pruned).toBe(0); expect(result.retentionError).toBeTruthy();
      expect(mock.deleted).toBe(0);
      expect((await q<any>('SELECT status FROM backup_offsite_batches WHERE backup_id = ?', [old.id]))[0].status).toBe('verified');
    } finally { await updateSettings({ 'backup.external_prune_enabled': false, 'backup.gdrive_folder_id': '', 'backup.include_code': true } as any, actor, { confirmCritical: true }); }
  }, 60_000);

  it('does not adopt files from a different Drive folder or count duplicate transfers as distinct backups', async () => {
    await configure();
    await updateSettings({ 'backup.external_multi_enabled': false, 'backup.external_prune_enabled': false,
      'backup.external_retention': 2, 'backup.external_retention_days': 1, 'backup.gdrive_folder_id': 'initial_folder_id', 'backup.include_uploads': true, 'backup.include_code': false } as any, actor, { confirmCritical: true });
    const mock = mockDrive();
    try {
      const old = await createBackup(actor, 'drive-retention-other-folder');
      await run('UPDATE backups SET created_at = ? WHERE id = ?', [new Date(Date.now() - 10 * 86400_000).toISOString(), old.id]);
      expect((await transferBackupToConfiguredTargets(old.id)).failed).toBe(0);
      expect((await transferBackupToConfiguredTargets(old.id)).failed).toBe(0);
      await updateSettings({ 'backup.external_prune_enabled': true } as any, actor, { confirmCritical: true });
      const trigger = await createBackup(actor, 'drive-retention-count');
      const result = await transferBackupToConfiguredTargets(trigger.id);
      expect(result.pruned).toBe(0); // only two distinct backups, although three batches exist
      expect(mock.deleted).toBe(0);
      await updateSettings({ 'backup.gdrive_folder_id': 'different_folder_id' } as any, actor, { confirmCritical: true });
      const later = await createBackup(actor, 'drive-retention-other-folder-trigger');
      expect((await transferBackupToConfiguredTargets(later.id)).pruned).toBe(0);
      expect(mock.deleted).toBe(0);
    } finally { await updateSettings({ 'backup.external_prune_enabled': false, 'backup.gdrive_folder_id': '', 'backup.include_code': true } as any, actor, { confirmCritical: true }); }
  }, 60_000);

  it('retains and prunes encrypted full-backup envelopes without deleting the local source', async () => {
    await configure();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-key-'));
    const key = path.join(dir, 'phrase'); fs.writeFileSync(key, 'independent-encrypted-retention-phrase-123456789\n', { mode: 0o600 });
    const previous = process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = key;
    const mock = mockDrive();
    await updateSettings({ 'backup.external_multi_enabled': false, 'backup.external_encrypted_only': true, 'backup.external_prune_enabled': false,
      'backup.external_retention': 1, 'backup.external_retention_days': 1, 'backup.gdrive_folder_id': 'encrypted_folder_id', 'backup.include_uploads': true, 'backup.include_code': false } as any, actor, { confirmCritical: true });
    try {
      const old = await createBackup(actor, 'drive-encrypted-retention-old');
      await run('UPDATE backups SET created_at = ? WHERE id = ?', [new Date(Date.now() - 10 * 86400_000).toISOString(), old.id]);
      expect((await transferBackupToConfiguredTargets(old.id)).uploaded).toBe(1);
      await updateSettings({ 'backup.external_prune_enabled': true } as any, actor, { confirmCritical: true });
      const current = await createBackup(actor, 'drive-encrypted-retention-new');
      const result = await transferBackupToConfiguredTargets(current.id);
      expect(result).toMatchObject({ failed: 0, pruned: 1 });
      expect(mock.files.size).toBe(1);
      expect([...mock.files.values()][0]!.subarray(0, 8).toString()).toBe('PSHBAK01');
      expect(fs.existsSync(path.join(old.location!, old.filename))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.PISHKAN_API_BACKUP_RECOVERY_FILE; else process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = previous;
      fs.rmSync(dir, { recursive: true, force: true });
      await updateSettings({ 'backup.external_prune_enabled': false, 'backup.external_encrypted_only': false, 'backup.gdrive_folder_id': '', 'backup.include_code': true } as any, actor, { confirmCritical: true });
    }
  }, 60_000);

  it('serializes retention with a database lease and resumes after an expired lease', async () => {
    await configure();
    await updateSettings({ 'backup.external_multi_enabled': false, 'backup.external_prune_enabled': false,
      'backup.external_retention': 1, 'backup.external_retention_days': 1, 'backup.gdrive_folder_id': 'lease_folder_id', 'backup.include_uploads': true, 'backup.include_code': false } as any, actor, { confirmCritical: true });
    const mock = mockDrive();
    try {
      const old = await createBackup(actor, 'drive-retention-lease-old');
      await run('UPDATE backups SET created_at = ? WHERE id = ?', [new Date(Date.now() - 10 * 86400_000).toISOString(), old.id]);
      expect((await transferBackupToConfiguredTargets(old.id)).failed).toBe(0);
      await updateSettings({ 'backup.external_prune_enabled': true } as any, actor, { confirmCritical: true });
      await run("INSERT INTO backup_retention_lease (name, owner, expires_at) VALUES ('offsite', 'other-worker', ?)", [new Date(Date.now() + 60_000).toISOString()]);
      const current = await createBackup(actor, 'drive-retention-lease-new');
      expect((await transferBackupToConfiguredTargets(current.id)).pruned).toBe(0);
      expect(mock.deleted).toBe(0);
      await run("UPDATE backup_retention_lease SET expires_at = ? WHERE name = 'offsite'", [new Date(Date.now() - 60_000).toISOString()]);
      const result = await transferBackupToConfiguredTargets(current.id);
      expect(result.pruned).toBe(2); expect(mock.deleted).toBe(2);
      expect(await q("SELECT * FROM backup_retention_lease WHERE name = 'offsite'")).toHaveLength(0);
    } finally {
      await run("DELETE FROM backup_retention_lease WHERE name = 'offsite'");
      await updateSettings({ 'backup.external_prune_enabled': false, 'backup.gdrive_folder_id': '', 'backup.include_code': true } as any, actor, { confirmCritical: true });
    }
  }, 60_000);

  it('refuses an upload-session URL outside the trusted Google API hosts', async () => {
    await configure();
    const mock = mockDrive({ invalidSession: true });
    expect((await testExternalTarget()).ok).toBe(false);
    expect(mock.fetchMock.mock.calls.some(([url]) => String(url).startsWith('https://evil.example'))).toBe(false);
  });
});
