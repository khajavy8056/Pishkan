import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, adminSession, customerSession } from './helpers.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { runBackupDrill } from '../src/modules/system/backup-drill.js';
import { env } from '../src/env.js';
import { q } from '../src/db/index.js';

const actor = { id: 'system', name: 'drill-test' };
let server: Awaited<ReturnType<typeof app>>;
let admin: Awaited<ReturnType<typeof adminSession>>;
const recovery = path.join('/tmp', `pishkan-drill-recovery-${process.pid}`);
let originalRecovery: string | undefined;

beforeAll(async () => {
  server = await app(); admin = await adminSession();
  await updateSettings({ 'backup.include_uploads': true, 'backup.include_code': false,
    'backup.gdrive_client_id': 'fake-client', 'backup.gdrive_client_secret': 'fake-secret',
    'backup.gdrive_refresh_token': 'fake-refresh', 'backup.gdrive_folder_id': '' }, actor, { confirmCritical: true });
  fs.writeFileSync(path.join(env.uploadDir, 'drill-document.txt'), 'a real uploaded document');
  fs.writeFileSync(recovery, 'recovery phrase for test only 0123456789abcdef', { mode: 0o600 });
  originalRecovery = process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
  process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = recovery;
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  fs.rmSync(recovery, { force: true });
  fs.rmSync(path.join(env.uploadDir, 'drill-document.txt'), { force: true });
  if (originalRecovery === undefined) delete process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
  else process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = originalRecovery;
});

function drive(options: { corrupt?: boolean; failDelete?: boolean } = {}) {
  const files = new Map<string, Buffer>([['unrelated', Buffer.from('do not delete')]]);
  const mock = vi.fn(async (input: any, init?: any) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'fake' });
    if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files')) return new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload-session' } });
    if (url === 'https://www.googleapis.com/upload-session') {
      const chunks: Buffer[] = [];
      for await (const chunk of init.body) chunks.push(Buffer.from(chunk));
      const data = Buffer.concat(chunks);
      files.set('drill_1', data);
      return Response.json({ id: 'drill_1', size: String(data.length) });
    }
    if (url === 'https://www.googleapis.com/drive/v3/files/drill_1?alt=media') {
      const bytes = files.get('drill_1')!;
      return new Response(options.corrupt ? Buffer.alloc(bytes.length, 1) : bytes);
    }
    if (url === 'https://www.googleapis.com/drive/v3/files/drill_1' && init.method === 'DELETE') {
      if (options.failDelete) return new Response(null, { status: 403 });
      files.delete('drill_1');
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected Drive request');
  });
  vi.stubGlobal('fetch', mock);
  return files;
}

describe('isolated backup/restore drill', () => {
  it('restores a freshly created database backup and files without replacing live data or old backups', async () => {
    const before = await q<any>('SELECT COUNT(*) AS n FROM users');
    const existing = fs.readFileSync(path.join(env.uploadDir, 'drill-document.txt'), 'utf8');
    const result = await runBackupDrill('local', actor);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, target: 'local' });
    expect(result.steps.map(s => s.name)).toContain('بازیابی جداگانه');
    expect(result.steps.at(-1)?.status).toBe('done');
    expect(await q<any>('SELECT COUNT(*) AS n FROM users')).toEqual(before);
    expect(fs.readFileSync(path.join(env.uploadDir, 'drill-document.txt'), 'utf8')).toBe(existing);
    const rows = await q<any>('SELECT * FROM backups WHERE id = ?', [result.backupId]);
    expect(rows[0].status).toBe('ok');
    expect(await q<any>('SELECT * FROM backup_local_managed WHERE backup_id = ?', [result.backupId])).toHaveLength(0);
    expect(fs.readdirSync(env.backupDir).filter(name => name.startsWith('.restore-drill-') || name.startsWith('.portable-export-'))).toHaveLength(0);
  }, 120_000);

  it.each([false, true])('downloads actual encrypted bytes from mocked Drive; corruption fails (%s)', async corrupt => {
    const files = drive({ corrupt });
    const result = await runBackupDrill('gdrive', actor);
    expect(result.ok, JSON.stringify(result)).toBe(!corrupt);
    expect(files.has('drill_1')).toBe(false);
    expect(files.get('unrelated')?.toString()).toBe('do not delete');
    if (corrupt) expect(result.steps.some(s => s.status === 'failed')).toBe(true);
  }, 120_000);

  it('does not report success if remote cleanup failed', async () => {
    const files = drive({ failDelete: true });
    const result = await runBackupDrill('gdrive', actor);
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)).toMatchObject({ name: 'پاک‌سازی', status: 'failed' });
    expect(files.has('drill_1')).toBe(true);
    expect(files.has('unrelated')).toBe(true);
  }, 120_000);

  it('requires a recovery file before sending any data', async () => {
    delete process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
    try {
      const files = drive();
      const result = await runBackupDrill('gdrive', actor);
      expect(result.ok).toBe(false);
      expect(files.size).toBe(1);
    } finally { process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = recovery; }
  });

  it('enforces permission and exposes the asynchronous result only to its owner', async () => {
    const customer = await customerSession();
    await request(server).post('/api/system/backups/drills').set('Cookie', customer.cookie).send({ target: 'local' }).expect(403);
    const started = await request(server).post('/api/system/backups/drills').set('Cookie', admin.cookie).send({ target: 'local' }).expect(200);
    let body: any;
    for (let i = 0; i < 120; i++) {
      body = (await request(server).get(`/api/system/backups/jobs/${started.body.data.id}`).set('Cookie', admin.cookie).expect(200)).body.data;
      if (body.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    expect(body.status, JSON.stringify(body)).toBe('done');
    expect(body.result.ok).toBe(true);
    await request(server).get(`/api/system/backups/jobs/${started.body.data.id}`).set('Cookie', customer.cookie).expect(403);
  }, 120_000);
});
