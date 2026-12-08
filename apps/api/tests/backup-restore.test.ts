import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../src/env.js';
import { closeDb, one, run } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { runSeed } from '../src/modules/catalog/seed.js';
import { createBackup, restoreBackup, verifyBackup } from '../src/modules/system/backup.js';
import { transferBackup } from '../src/modules/system/backup-external.js';
import { invalidateSettingsCache, updateSettings } from '../src/modules/settings/service.js';
import { isSqlite } from './helpers.js';

const original = { sqliteFile: env.sqliteFile, uploadDir: env.uploadDir, backupDir: env.backupDir };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-restore-test-'));
Object.assign(env, {
  sqliteFile: path.join(root, 'isolated.sqlite'),
  uploadDir: path.join(root, 'uploads'),
  backupDir: path.join(root, 'backups'),
});

afterAll(async () => {
  await closeDb();
  Object.assign(env, original);
  invalidateSettingsCache();
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!isSqlite)('isolated SQLite backup restore', () => {
  it('restores both the database snapshot and its paired upload archive', async () => {
    await migrate();
    await runSeed({ admin: { username: 'restore-admin', password: 'RestoreTest#12345', fullName: 'نام پیش از پشتیبان' }, log: () => undefined });
    await updateSettings({ 'backup.include_uploads': true }, { id: 'restore-test', name: 'آزمون' });
    const admin = await one<{ id: string }>("SELECT id FROM users WHERE username = 'restore-admin'");
    expect(admin).toBeTruthy();

    fs.mkdirSync(env.uploadDir, { recursive: true });
    const marker = path.join(env.uploadDir, 'restore-marker.txt');
    fs.writeFileSync(marker, 'state-at-backup');
    const backup = await createBackup({ id: admin!.id, name: 'آزمون بازیابی' }, 'isolated restore test');
    // Interrupted verification must not make a pending backup eligible for restore or transfer.
    await run('UPDATE backups SET status = ? WHERE id = ?', ['verifying', backup.id]);
    await expect(restoreBackup(backup.id, 'RESTORE', { id: admin!.id, name: 'آزمون' })).rejects.toThrow('هنوز کامل نشده');
    await expect(transferBackup(backup.id)).rejects.toThrow('فقط نسخهٔ پشتیبان موفق');
    await run('UPDATE backups SET status = ? WHERE id = ?', ['ok', backup.id]);

    // Simulate an older release snapshot: the last migration and its table
    // did not exist at backup time. Preserve its earlier data and checksums.
    const backupFile = path.join(env.backupDir, backup.filename);
    const older = new DatabaseSync(backupFile);
    older.exec("DROP TABLE payam_event_templates; DELETE FROM schema_migrations WHERE name = '055_payam_event_templates.sql'");
    older.close();
    await run('UPDATE backups SET checksum = ? WHERE id = ?', [crypto.createHash('sha256').update(fs.readFileSync(backupFile)).digest('hex'), backup.id]);

    await run("UPDATE users SET full_name = 'نام پس از پشتیبان' WHERE id = ?", [admin!.id]);
    fs.writeFileSync(marker, 'modified-after-backup');
    fs.writeFileSync(path.join(env.uploadDir, 'should-be-removed.txt'), 'not-in-snapshot');

    // Restore from the panel is refused on PostgreSQL. Flip the flag only for
    // the duration of that one assertion and always restore the ORIGINAL
    // driver: hardcoding 'sqlite' on the way back turned a PostgreSQL run into
    // a half-SQLite process, and every later test file in the same worker then
    // reported "relation does not exist" against a driver it was not using.
    const driverBefore = env.dbDriver;
    Object.assign(env, { dbDriver: 'postgres' });
    try {
      await expect(restoreBackup(backup.id, 'RESTORE', { id: admin!.id, name: 'آزمون بازیابی' })).rejects.toThrow('از API پشتیبانی نمی‌شود');
    } finally {
      Object.assign(env, { dbDriver: driverBefore });
    }
    const restored = await restoreBackup(backup.id, 'RESTORE', { id: admin!.id, name: 'آزمون بازیابی' });
    expect(restored.ok).toBe(true);
    expect((await one<{ full_name: string }>('SELECT full_name FROM users WHERE id = ?', [admin!.id]))?.full_name).toBe('نام پیش از پشتیبان');
    expect(fs.readFileSync(marker, 'utf8')).toBe('state-at-backup');
    expect(fs.existsSync(path.join(env.uploadDir, 'should-be-removed.txt'))).toBe(false);
    expect(fs.existsSync(path.join(env.backupDir, restored.safetyBackup!))).toBe(true);
    expect(await one("SELECT name FROM schema_migrations WHERE name = '055_payam_event_templates.sql'")).toBeTruthy();
    expect(await one("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'payam_event_templates'")).toBeTruthy();
  });

  it('rejects uploads containing symlinks even when the legacy verification setting is off', async () => {
    await updateSettings({ 'backup.verify_after_backup': false }, { id: 'restore-test', name: 'آزمون' });
    const link = path.join(env.uploadDir, 'unsafe-link');
    fs.symlinkSync('restore-marker.txt', link);
    try {
      // The live-file checklist rejects links before tar is published, rather
      // than leaving the later archive validator to mark an existing copy invalid.
      await expect(createBackup({ id: 'restore-test', name: 'آزمون' }, 'unsafe uploads')).rejects.toThrow('آرشیو مدارک ساخته یا بررسی نشد');
      expect((await one<{ status: string }>('SELECT status FROM backups WHERE note = ?', ['unsafe uploads']))?.status).toBe('failed');
    } finally {
      fs.unlinkSync(link);
      await updateSettings({ 'backup.verify_after_backup': true }, { id: 'restore-test', name: 'آزمون' });
    }
  });

  it('rejects a damaged gzip trailer even if the recorded hash matches the damaged bytes', async () => {
    const backup = await createBackup({ id: 'restore-test', name: 'آزمون' }, 'damaged trailer');
    const uploads = path.join(env.backupDir, backup.uploads_filename!);
    const bytes = fs.readFileSync(uploads);
    bytes[bytes.length - 8] ^= 1; // CRC, after the end of tar members
    fs.writeFileSync(uploads, bytes);
    await run('UPDATE backups SET uploads_checksum = ? WHERE id = ?', [crypto.createHash('sha256').update(bytes).digest('hex'), backup.id]);
    expect((await verifyBackup(backup.id)).ok).toBe(false);
  });

  it('rejects a newer incompatible backup without replacing current data or files', async () => {
    const admin = await one<{ id: string }>("SELECT id FROM users WHERE username = 'restore-admin'");
    const backup = await createBackup({ id: admin!.id, name: 'آزمون' }, 'newer version');
    const backupFile = path.join(env.backupDir, backup.filename);
    const newer = new DatabaseSync(backupFile);
    newer.prepare('INSERT INTO schema_migrations (name, checksum, applied_at) VALUES (?, ?, ?)').run('999_future.sql', 'a'.repeat(64), '2026-01-01');
    newer.close();
    await run('UPDATE backups SET checksum = ? WHERE id = ?', [crypto.createHash('sha256').update(fs.readFileSync(backupFile)).digest('hex'), backup.id]);
    await run("UPDATE users SET full_name = 'داده فعلی' WHERE id = ?", [admin!.id]);
    const marker = path.join(env.uploadDir, 'restore-marker.txt');
    fs.writeFileSync(marker, 'current-files');
    await expect(restoreBackup(backup.id, 'RESTORE', { id: admin!.id, name: 'آزمون' })).rejects.toThrow();
    expect((await one<{ full_name: string }>('SELECT full_name FROM users WHERE id = ?', [admin!.id]))?.full_name).toBe('داده فعلی');
    expect(fs.readFileSync(marker, 'utf8')).toBe('current-files');
    expect(fs.readdirSync(path.dirname(env.sqliteFile)).some((name) => name.includes('.restore-'))).toBe(false);
  });
});
