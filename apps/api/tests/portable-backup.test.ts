import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { ADMIN, adminSession, app, customerSession, isSqlite } from './helpers.js';
import { env } from '../src/env.js';
import { createBackup } from '../src/modules/system/backup.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { resetRateLimits } from '../src/http/middleware.js';
import { q, run } from '../src/db/index.js';
import { createPortableBackup } from '../src/modules/system/portable-backup.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-export-test-'));
const original = { backupDir: env.backupDir, uploadDir: env.uploadDir, encryptionKey: env.encryptionKey };
const sourceKey = 'a'.repeat(64);
const phrase = 'a-long-independent-recovery-phrase-not-the-app-key';
afterAll(() => { Object.assign(env, original); fs.rmSync(root, { recursive: true, force: true }); });

describe.skipIf(!isSqlite)('encrypted portable export', () => {
  it('authenticates access, exports an interoperable key-bearing archive, and cleans up', async () => {
    const server = await app(); const admin = await adminSession(); const customer = await customerSession();
    Object.assign(env, { backupDir: path.join(root, 'backups'), uploadDir: path.join(root, 'uploads'), encryptionKey: sourceKey });
    fs.mkdirSync(env.uploadDir, { recursive: true }); fs.writeFileSync(path.join(env.uploadDir, 'secret.txt'), 'private-document');
    await updateSettings({ 'backup.include_uploads': true }, { id: 'test', name: 'test' });
    const backup = await createBackup({ id: 'test', name: 'test' }, 'portable');
    Object.assign(env, { encryptionKey: 'b'.repeat(64) });
    await expect(createPortableBackup(backup.id, phrase)).rejects.toThrow('کلید برنامه');
    Object.assign(env, { encryptionKey: sourceKey });
    await run('UPDATE backups SET encryption_key_fingerprint = NULL WHERE id = ?', [backup.id]);
    await expect(createPortableBackup(backup.id, phrase)).rejects.toThrow('کلید برنامه');
    await run('UPDATE backups SET encryption_key_fingerprint = ? WHERE id = ?', [backup.encryption_key_fingerprint, backup.id]);
    const endpoint = `/api/system/backups/${backup.id}/portable-export`;
    const payload = { recoveryPhrase: phrase, password: ADMIN.password, confirm: true };
    await request(server).post(endpoint).send(payload).expect(401);
    await request(server).post(endpoint).set('Cookie', customer.cookie).send(payload).expect(403);
    await request(server).post(endpoint).set('Cookie', admin.cookie).send({ ...payload, password: 'wrong' }).expect(400);
    resetRateLimits();
    await request(server).post(endpoint).set('Cookie', admin.cookie).send({ ...payload, recoveryPhrase: 'short' }).expect(400);
    const response = await request(server).post(endpoint).set('Cookie', admin.cookie).send(payload).buffer(true)
      .parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (chunk: Buffer) => chunks.push(chunk)); res.on('end', () => cb(null, Buffer.concat(chunks))); }).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.subarray(0, 8).toString()).toBe('PSHBAK01');
    expect(response.body.includes(Buffer.from(sourceKey))).toBe(false);
    expect(response.body.includes(Buffer.from('private-document'))).toBe(false);
    const encrypted = path.join(root, 'download.pishkan.enc'), decoded = path.join(root, 'decoded.tar.gz'), recovery = path.join(root, 'recovery');
    fs.writeFileSync(encrypted, response.body); fs.writeFileSync(recovery, phrase + '\n', { mode: 0o600 });
    const repo = path.resolve(process.cwd(), '../..');
    execFileSync(process.execPath, [path.join(repo, 'scripts/lib/backup-crypto-cli.mjs'), 'decrypt', encrypted, decoded, recovery]);
    expect(execFileSync('tar', ['-xOzf', decoded, './application-key'], { encoding: 'utf8' })).toBe(sourceKey);
    const manifest = JSON.parse(execFileSync('tar', ['-xOzf', decoded, './manifest.json'], { encoding: 'utf8' }));
    expect(manifest).toMatchObject({ databaseFile: 'database.sqlite', uploadsFile: 'uploads.tar.gz', databaseChecksum: backup.checksum, uploadsChecksum: backup.uploads_checksum });
    // Restore this exact API-exported artifact, with no checksum sidecar, into
    // a separate SQLite installation. systemd is mocked; SQLite/files/key are real.
    const dest = path.join(root, 'destination'), bin = path.join(dest, 'bin'), tmp = path.join(dest, 'tmp');
    const uploads = path.join(dest, 'uploads'), backups = path.join(dest, 'backups'), database = path.join(dest, 'database.sqlite');
    for (const dir of [bin, tmp, uploads, backups]) fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(database); db.exec('CREATE TABLE old_data (id INTEGER)'); db.close();
    fs.writeFileSync(path.join(uploads, 'old.txt'), 'old-data');
    const envFile = path.join(dest, 'env'); fs.writeFileSync(envFile, `DB_DRIVER=sqlite\nSQLITE_FILE=${database}\nAPP_ENCRYPTION_KEY=${'b'.repeat(64)}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(bin, 'sqlite3'), `#!/usr/bin/env python3\nimport re,sqlite3,sys\nm=re.fullmatch(r"\\.backup '([^']+)'",sys.argv[2])\nif not m: raise SystemExit(1)\nwith sqlite3.connect(sys.argv[1]) as a, sqlite3.connect(m.group(1)) as b: a.backup(b)\n`, { mode: 0o700 });
    const source = fs.readFileSync(path.join(repo, 'scripts/pishkan'), 'utf8');
    const funcs = source.slice(source.indexOf('backup_helper() {'), source.indexOf('\n# ---------------------------------------------------------------------------\n# update / rollback'));
    const script = `set -Eeuo pipefail\nSCRIPT_DIR="$PWD/scripts"\n. scripts/lib/common.sh\n${funcs}\nrequire_root(){ :; }\nsystemctl(){ if [ "$1" = show ]; then echo inactive; fi; }\nwait_for_health(){ :; }\ncmd_restore "$1" --yes --recovery-file "$2"\n`;
    const group = execFileSync('id', ['-gn'], { encoding: 'utf8' }).trim();
    execFileSync('bash', ['-c', script, 'test', encrypted, recovery], { cwd: repo, env: { ...process.env, ENV_FILE: envFile, CONFIG_DIR: dest, BACKUP_DIR: backups, UPLOAD_DIR: uploads, TMPDIR: tmp, APP_USER: os.userInfo().username, APP_GROUP: group, PATH: `${bin}:${process.env.PATH}` } });
    const restored = new DatabaseSync(database, { readOnly: true });
    try { expect(restored.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBeGreaterThan(0); } finally { restored.close(); }
    expect(fs.readFileSync(path.join(uploads, 'secret.txt'), 'utf8')).toBe('private-document');
    expect(fs.readFileSync(envFile, 'utf8')).toContain(`APP_ENCRYPTION_KEY=${sourceKey}`);
    expect(fs.readdirSync(tmp)).toEqual([]);
    expect(fs.readdirSync(env.backupDir).filter((name) => name.startsWith('.portable-export-'))).toEqual([]);
    expect(fs.existsSync(path.join(env.backupDir, backup.filename))).toBe(true);
    const audit = await q<{ after_data: string }>("SELECT after_data FROM audit_logs WHERE action = 'backup.portable_export'");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(phrase); expect(JSON.stringify(audit)).not.toContain(sourceKey);
  }, 30_000);
});
