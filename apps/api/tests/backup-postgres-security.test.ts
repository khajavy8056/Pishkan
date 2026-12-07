import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, isSqlite } from './helpers.js';
import { env } from '../src/env.js';
import { backupStorageRoot, createBackup } from '../src/modules/system/backup.js';
import { updateSettings } from '../src/modules/settings/service.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-dump-test-'));
const original = { dbDriver: env.dbDriver, databaseUrl: env.databaseUrl, backupDir: env.backupDir, pgDumpBin: env.pgDumpBin };
afterAll(() => { Object.assign(env, original); fs.rmSync(root, { recursive: true, force: true }); });

describe('legacy backup locations', () => {
  it('uses the recorded directory, or finds a location-less legacy file in the old root', () => {
    const legacy = path.join(root, 'old');
    const current = path.join(root, 'new');
    fs.mkdirSync(legacy); fs.mkdirSync(current);
    fs.writeFileSync(path.join(legacy, 'old.dump'), 'backup');
    expect(backupStorageRoot({ filename: 'old.dump', location: null }, current, legacy)).toBe(legacy);
    expect(backupStorageRoot({ filename: 'missing.dump', location: null }, current, legacy)).toBe(current);
    expect(backupStorageRoot({ filename: 'old.dump', location: '/explicit' }, current, legacy)).toBe('/explicit');
  });
});

describe.skipIf(!isSqlite)('PostgreSQL backup process security', () => {
  it('keeps the connection password out of arguments and never returns stderr or command secrets', async () => {
    await app();
    await updateSettings({ 'backup.verify_after_backup': false }, { id: 'test', name: 'test' });
    const fake = path.join(root, 'pg-dump');
    const capture = path.join(root, 'capture.json');
    fs.writeFileSync(fake, `#!/usr/bin/env node\nconst fs = require('fs');\nfs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({args:process.argv.slice(2),password:process.env.PGPASSWORD, sslPassword:process.env.PGSSLPASSWORD}));\nif (process.env.PGDUMP_TEST_FAIL === 'yes') { console.error('Permission denied secret-from-stderr'); process.exit(1); }\nconst target=process.argv.find(v=>v.startsWith('--file=')).slice(7); fs.writeFileSync(target, 'dump');\n`, { mode: 0o700 });
    Object.assign(env, { dbDriver: 'postgres', databaseUrl: 'postgres://testuser:encoded%40password@127.0.0.1:5432/testdb?sslmode=require&sslpassword=sslsecret', backupDir: path.join(root, 'backups'), pgDumpBin: fake });
    try {
      const backup = await createBackup({ id: 'test', name: 'test' }, 'test', { dbOnly: true });
      expect(backup.status).toBe('ok');
      expect(fs.existsSync(path.join(env.backupDir, backup.filename))).toBe(true);
      const captured = JSON.parse(fs.readFileSync(capture, 'utf8'));
      expect(captured.password).toBe('encoded@password');
      expect(captured.sslPassword).toBe('sslsecret');
      const args = JSON.stringify(captured.args);
      expect(args).not.toContain('encoded%40password');
      expect(args).not.toContain('encoded@password');
      expect(args).not.toContain('sslsecret');
      expect(args).toContain('sslmode=require');
      process.env.PGDUMP_TEST_FAIL = 'yes';
      let message = '';
      try { await createBackup({ id: 'test', name: 'test' }, 'test', { dbOnly: true }); } catch (err) { message = (err as Error).message; }
      expect(message).toContain('اجازه نوشتن');
      expect(message).not.toContain('password');
      expect(message).not.toContain('secret-from-stderr');
      expect(message).not.toContain('postgres://');
    } finally {
      delete process.env.PGDUMP_TEST_FAIL;
      Object.assign(env, original);
      await updateSettings({ 'backup.verify_after_backup': true }, { id: 'test', name: 'test' });
    }
  });
});

describe.skipIf(isSqlite)('PostgreSQL backup integration', () => {
  it('creates and verifies a real custom-format dump with the configured connection', async () => {
    await app();
    await updateSettings({ 'backup.verify_after_backup': true }, { id: 'test', name: 'test' });
    const backup = await createBackup({ id: 'test', name: 'test' }, 'postgres integration', { dbOnly: true });
    expect(backup.status).toBe('ok');
    expect(backup.filename.endsWith('.dump')).toBe(true);
    expect(Number(backup.size)).toBeGreaterThan(0);
  }, 60_000);
});
