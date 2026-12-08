import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateSettings } from '../src/modules/settings/service.js';
import { createBackup } from '../src/modules/system/backup.js';
import { testExternalTarget, transferBackup, transferBackupToConfiguredTargets } from '../src/modules/system/backup-external.js';
import { app } from './helpers.js';

const actor = { id: 'test', name: 'drive-test' };
afterEach(() => vi.unstubAllGlobals());

/** Protocol mock only: no real Google account or network connection. */
function mockDrive(options: { corrupt?: boolean; invalidSession?: boolean } = {}) {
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
    if (match && init?.method === 'DELETE') { files.delete(match[1]!); deleted++; return new Response(null, { status: 204 }); }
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

  it('refuses an upload-session URL outside the trusted Google API hosts', async () => {
    await configure();
    const mock = mockDrive({ invalidSession: true });
    expect((await testExternalTarget()).ok).toBe(false);
    expect(mock.fetchMock.mock.calls.some(([url]) => String(url).startsWith('https://evil.example'))).toBe(false);
  });
});
