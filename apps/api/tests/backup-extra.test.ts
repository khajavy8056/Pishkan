import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { cronMatches, nextCronRun, parseCron, runBackupSchedulerTick } from '../src/modules/system/scheduler.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { run } from '../src/db/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createBackup } from '../src/modules/system/backup.js';
import { q } from '../src/db/index.js';
import { env } from '../src/env.js';

let server: Awaited<ReturnType<typeof app>>;
let admin: any;

describe('backup scheduler & downloads', () => {
  beforeAll(async () => {
    server = await app();
    admin = await adminSession();
  });

  afterAll(async () => {
    await updateSettings({
      'backup.enabled': true,
      'backup.schedule_cron': '0 2 * * *',
      'backup.retention_days': 30,
      'backup.retention_min_count': 3,
    }, { id: 'system', name: 'test-backup' }, { confirmCritical: true }).catch(() => undefined);
  });

  it('parses and matches 5-field cron expressions', () => {
    const every = parseCron('* * * * *');
    expect(every).not.toBeNull();
    expect(cronMatches(every!, new Date())).toBe(true);

    const atThree = parseCron('0 3 * * *');
    expect(atThree).not.toBeNull();
    const next = nextCronRun('0 3 * * *', new Date());
    expect(next).not.toBeNull();
    expect(next!.getTime()).toBeGreaterThan(Date.now() - 1000);

    expect(parseCron('not a cron')).toBeNull();
    expect(parseCron('61 * * * *')).toBeNull();
    expect(parseCron('*/5 * * * *')).not.toBeNull();
  });

  it('refuses a full backup instead of recreating a missing uploads directory', async () => {
    const displaced = `${env.uploadDir}-temporarily-missing`;
    fs.renameSync(env.uploadDir, displaced);
    try {
      const result = await request(server).post('/api/system/backups').set('Cookie', admin.cookie).send({ note: 'missing uploads' });
      expect(result.status).toBe(400);
      expect(JSON.stringify(result.body)).toContain('پوشهٔ فایل‌های سامانه');
      expect(fs.existsSync(env.uploadDir)).toBe(false);
    } finally {
      fs.renameSync(displaced, env.uploadDir);
    }
  });

  it('refuses to create a backup within the uploads tree', async () => {
    const original = env.backupDir;
    Object.assign(env, { backupDir: `${env.uploadDir}/nested-backups` });
    try {
      const result = await request(server).post('/api/system/backups').set('Cookie', admin.cookie).send({ note: 'nested backups' });
      expect(result.status).toBe(400);
      expect(JSON.stringify(result.body)).toContain('مسیر پشتیبان نباید داخل');
    } finally {
      fs.rmSync(env.backupDir, { recursive: true, force: true });
      Object.assign(env, { backupDir: original });
    }
  });

  it('records the live-file checklist for a full backup', async () => {
    const file = `${env.uploadDir}/checklist-fixture.txt`;
    fs.writeFileSync(file, 'stable checklist content');
    try {
      const result = await request(server).post('/api/system/backups').set('Cookie', admin.cookie).send({ note: 'checklist' });
      expect(result.status).toBe(200);
      expect(result.body.data.uploadsCompared).toBeGreaterThanOrEqual(1);
      expect(result.body.data.uploadsChanged).toBe(0);
      const list = await request(server).get('/api/system/backups').set('Cookie', admin.cookie);
      const item = list.body.data.find((row: any) => row.id === result.body.data.id);
      expect(item.uploadsCompared).toBeGreaterThanOrEqual(1);
      expect(item.uploadsChanged).toBe(0);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }, 60000);

  it('retries a failed read-back once, keeping invalid attempts and surfacing repeated failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-readback-test-'));
    const originalPath = process.env.PATH;
    const oldAlways = process.env.BACKUP_TEST_FAIL_ALWAYS;
    const python = execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();
    const flag = path.join(dir, 'failed-once');
    const fake = path.join(dir, 'python3');
    fs.writeFileSync(fake, `#!/bin/sh\nif [ "$1" = "-c" ]; then\n  if [ "\${BACKUP_TEST_FAIL_ALWAYS:-}" = 1 ]; then exit 1; fi\n  if [ ! -f ${JSON.stringify(flag)} ]; then touch ${JSON.stringify(flag)}; exit 1; fi\nfi\nexec ${JSON.stringify(python)} "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${dir}:${originalPath ?? ''}`;
    try {
      delete process.env.BACKUP_TEST_FAIL_ALWAYS;
      const backup = await createBackup({ id: 'test', name: 'retry-test' }, 'retry-once');
      expect(backup.status).toBe('ok');
      const first = await q<{ status: string }>('SELECT status FROM backups WHERE note = ?', ['retry-once']);
      expect(first.map(row => row.status).sort()).toEqual(['invalid', 'ok']);
      process.env.BACKUP_TEST_FAIL_ALWAYS = '1';
      await expect(createBackup({ id: 'test', name: 'retry-test' }, 'retry-exhausted')).rejects.toThrow('پس از دو تلاش ناموفق');
      const failed = await q<{ status: string }>('SELECT status FROM backups WHERE note = ?', ['retry-exhausted']);
      expect(failed.map(row => row.status)).toEqual(['invalid', 'invalid']);
    } finally {
      if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
      if (oldAlways === undefined) delete process.env.BACKUP_TEST_FAIL_ALWAYS; else process.env.BACKUP_TEST_FAIL_ALWAYS = oldAlways;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('scheduler tick creates a backup when the schedule matches', async () => {
    const before = await request(server).get('/api/system/backups').set('Cookie', admin.cookie);
    const beforeCount = before.body.data.length;

    await updateSettings({
      'backup.enabled': true,
      'backup.schedule_cron': '* * * * *',
    }, { id: 'system', name: 'test-backup' }, { confirmCritical: true });
    await runBackupSchedulerTick();

    const after = await request(server).get('/api/system/backups').set('Cookie', admin.cookie);
    expect(after.body.data.length).toBe(beforeCount + 1);
    expect(after.body.data[0].status).toBe('ok');
    expect(after.body.data[0].note).toContain('خودکار');
  }, 60000);

  it('prunes only verified managed full copies, preserving safety and unknown files', async () => {
    const { pruneLocalBackups } = await import('../src/modules/system/backup-local-retention.js');
    await updateSettings({ 'backup.retention_min_count': 2 }, { id: 'system', name: 'test-backup' });
    await run('DELETE FROM backup_local_managed'); // isolate provenance fixtures
    const actor = { id: 'test', name: 'retention' };
    const unknown = path.join(env.backupDir, 'unknown-customer-backup.db');
    fs.writeFileSync(unknown, 'do not delete');
    const first = await createBackup(actor, 'retention-a');
    const second = await createBackup(actor, 'retention-b');
    const current = await createBackup(actor, 'retention-c');
    const safety = await createBackup(actor, 'safety', { safety: true });
    await run('UPDATE backups SET created_at = ? WHERE id = ?', ['2020-01-01T00:00:00.000Z', first.id]);
    await run('UPDATE backups SET created_at = ? WHERE id = ?', ['2021-01-01T00:00:00.000Z', second.id]);
    await run('UPDATE backups SET created_at = ? WHERE id = ?', ['2022-01-01T00:00:00.000Z', current.id]);
    const result = await pruneLocalBackups(current.id);
    expect(result.error).toBeUndefined();
    expect(result.pruned).toBeGreaterThanOrEqual(1);
    const remaining = await q<{ id: string }>("SELECT id FROM backups WHERE id IN (?, ?, ?)", [first.id, second.id, current.id]);
    expect(remaining.length).toBeGreaterThanOrEqual(2);
    expect(remaining.some(row => row.id === current.id)).toBe(true);
    expect(fs.existsSync(unknown)).toBe(true);
    expect(fs.existsSync(path.join(env.backupDir, safety.filename))).toBe(true);
    // If a retained copy has become corrupt, do not delete any other copy.
    const newer = await createBackup(actor, 'retention-d');
    await run('UPDATE backups SET created_at = ? WHERE id = ?', ['2023-01-01T00:00:00.000Z', newer.id]);
    fs.appendFileSync(path.join(env.backupDir, current.uploads_filename!), 'corruption');
    const blocked = await pruneLocalBackups(newer.id);
    expect(blocked.error).toBeTruthy();
    expect(blocked.pruned).toBe(0);
    expect(fs.existsSync(path.join(env.backupDir, second.filename))).toBe(true);
    // An interrupted deletion must block subsequent automatic cleanup.
    await run("UPDATE backup_local_managed SET state = 'deleting' WHERE backup_id = ?", [current.id]);
    expect((await pruneLocalBackups(newer.id)).error).toBeTruthy();
    await run('DELETE FROM backup_local_managed WHERE backup_id = ?', [current.id]);
    fs.rmSync(unknown, { force: true });
  }, 120000);

  it('serializes local cleanup with manual deletion and transfers', async () => {
    const { withLocalBackupLease, pruneLocalBackups } = await import('../src/modules/system/backup-local-retention.js');
    const pending = await createBackup({ id: 'test', name: 'pending' }, 'pending workflow', { deferRetention: true });
    const { deleteBackup } = await import('../src/modules/system/backup.js');
    await expect(deleteBackup(pending.id)).rejects.toThrow('هنوز پایان نیافته');
    expect((await pruneLocalBackups(pending.id)).error).toBeTruthy();
    await run("UPDATE backup_local_managed SET state = 'verified' WHERE backup_id = ?", [pending.id]);
    await withLocalBackupLease(async () => {
      const blocked = await pruneLocalBackups('not-a-backup');
      expect(blocked.pruned).toBe(0);
      expect(blocked.error).toBeTruthy();
      await expect(withLocalBackupLease(async () => undefined)).rejects.toThrow('در حال انجام');
    });
  });

  it('reports an asynchronous backup job through creation, verification and cleanup', async () => {
    const started = await request(server).post('/api/system/backups/jobs').set('Cookie', admin.cookie).send({ note: 'job test' });
    expect(started.status).toBe(200);
    const jobId = started.body.data.id;
    let job: any;
    for (let i = 0; i < 150; i++) {
      const response = await request(server).get(`/api/system/backups/jobs/${jobId}`).set('Cookie', admin.cookie);
      expect(response.status).toBe(200);
      job = response.body.data;
      if (job.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(job.status).toBe('done');
    expect(job.progress).toBe(100);
    expect(job.backupId).toBeTruthy();
    const customer = await customerSession();
    const forbidden = await request(server).get(`/api/system/backups/jobs/${jobId}`).set('Cookie', customer.cookie);
    expect([400, 401, 403]).toContain(forbidden.status);
  }, 60000);

  it('downloads backup parts with permission checks', async () => {
    const list = await request(server).get('/api/system/backups').set('Cookie', admin.cookie);
    const backup = list.body.data.find((b: any) => b.status === 'ok');
    expect(backup).toBeTruthy();

    const db = await request(server).get(`/api/system/backups/${backup.id}/download?part=db`).set('Cookie', admin.cookie);
    expect(db.status).toBe(200);
    expect(db.headers['content-disposition']).toContain('attachment');

    const uploads = await request(server).get(`/api/system/backups/${backup.id}/download?part=uploads`).set('Cookie', admin.cookie);
    expect(uploads.status).toBe(200);

    const badPart = await request(server).get(`/api/system/backups/${backup.id}/download?part=everything`).set('Cookie', admin.cookie);
    expect(badPart.status).toBe(400);

    const customer = await customerSession();
    const forbidden = await request(server).get(`/api/system/backups/${backup.id}/download?part=db`).set('Cookie', customer.cookie);
    expect([401, 403]).toContain(forbidden.status);
  }, 60000);
});
