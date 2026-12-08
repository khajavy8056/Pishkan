import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { env } from '../src/env.js';
import { maybeTransferBackup, openAdapter, transferBackup, transferBackupToConfiguredTargets } from '../src/modules/system/backup-external.js';
import { createBackup } from '../src/modules/system/backup.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app } from './helpers.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { q, run } from '../src/db/index.js';

/**
 * REAL off-server transfer tests. A genuine SFTP server (paramiko, actual
 * SSH handshake) and a genuine FTP server (pyftpdlib) run as child processes
 * on loopback; the app transfers a real backup to them and we verify the
 * bytes on the remote side by checksum — not a mock, not a simulation.
 *
 * Skipped automatically when the Python fixture runtime is unavailable
 * (e.g. a Windows dev box without the test venv); CI/provisioned environments
 * run it. Google Drive needs real OAuth credentials and is covered by the
 * honest "unconfigured" path here plus the documented manual procedure.
 */

const repoRoot = path.resolve(__dirname, '../../..');
const python = path.join(repoRoot, '.venv/bin/python');
const fixtures = path.join(__dirname, 'fixtures');
const hasPython = fs.existsSync(python);

let server: Awaited<ReturnType<typeof app>>;
let admin: any;
const children: ChildProcess[] = [];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-external-test-'));
const sftpRoot = path.join(root, 'sftp-root');
const ftpRoot = path.join(root, 'ftp-root');
const hostKey = path.join(root, 'host_key');
let sftpPort = 0;
let ftpPort = 0;
let backupId = '';

const actor = { id: 'system', name: 'external-test' };

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(script: string, args: string[]): Promise<void> {
  const child = spawn(python, [path.join(fixtures, script), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${script} did not become ready in 20s`)), 20_000);
    child.stdout!.on('data', (chunk) => {
      if (String(chunk).includes('READY')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`${script} exited early (${code})`)); });
  });
}

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

beforeAll(async () => {
  if (!hasPython) return;
  server = await app();
  admin = await adminSession();
  sftpPort = await freePort();
  ftpPort = await freePort();
  await startServer('sftp_server.py', [String(sftpPort), sftpRoot, 'backupuser', 'SftpTest#123', hostKey]);
  await startServer('ftp_server.py', [String(ftpPort), ftpRoot, 'backupuser', 'FtpTest#123']);

  // This suite reuses its initial fixture across many transfer tests; keep all
  // local fixtures so automatic retention does not remove that shared backup.
  await updateSettings({ 'backup.include_uploads': true, 'backup.verify_after_backup': false, 'backup.retention_min_count': 50 } as any, actor, { confirmCritical: true });
  fs.mkdirSync(env.uploadDir, { recursive: true });
  fs.writeFileSync(path.join(env.uploadDir, 'external-recovery-test.txt'), 'recovered remote document');
  const created = await request(server).post('/api/system/backups').set('Cookie', admin.cookie).send({ note: 'external-test' }).expect(200);
  backupId = created.body.data.id;
}, 90_000);

afterAll(async () => {
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  if (hasPython) {
    await updateSettings({ 'backup.external_enabled': false } as any, actor, { confirmCritical: true }).catch(() => undefined);
    fs.rmSync(path.join(env.uploadDir, 'external-recovery-test.txt'), { force: true });
    await run("DELETE FROM backup_transfers WHERE backup_id IN (SELECT id FROM backups WHERE note = 'external-test')").catch(() => undefined);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!hasPython)('external backup transfers (real SFTP/FTP servers)', () => {
  it('rejects an unconfigured destination with a clear Persian error', async () => {
    await updateSettings({ 'backup.external_target': 'sftp', 'backup.sftp_host': '', 'backup.sftp_username': '' } as any, actor, { confirmCritical: true });
    const res = await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).expect(200);
    expect(res.body.data.ok).toBe(false);
    expect(res.body.data.message).toContain('SFTP');
  });

  it('transfers both backup parts over real SFTP with matching checksums', async () => {
    await updateSettings({
      'backup.external_target': 'sftp',
      'backup.sftp_host': '127.0.0.1', 'backup.sftp_port': sftpPort,
      'backup.sftp_username': 'backupuser', 'backup.sftp_password': 'SftpTest#123',
      'backup.external_path': 'offsite/nested', 'backup.external_retention': 14,
    } as any, actor, { confirmCritical: true });

    const test = await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).expect(200);
    expect(test.body.data.ok).toBe(true);

    const res = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
    expect(res.body.data.uploaded).toBe(3); // db + uploads + code archive
    expect(res.body.data.failed).toBe(0);

    // Verify the REAL bytes landed on the remote side.
    const remoteDir = path.join(sftpRoot, 'offsite/nested');
    const files = fs.readdirSync(remoteDir);
    expect(files.length).toBe(3);
    const rows = await q<any>("SELECT * FROM backup_transfers WHERE backup_id = ? AND status = 'verified'", [backupId]);
    expect(rows.length).toBe(3);
    for (const row of rows) {
      const remoteFile = path.join(sftpRoot, row.remote_path);
      expect(fs.existsSync(remoteFile)).toBe(true);
      expect(sha256(remoteFile)).toBe(row.checksum); // byte-for-byte integrity
      expect(fs.statSync(remoteFile).size).toBe(Number(row.size));
    }
  }, 60_000);

  it('detects same-size SFTP corruption during read-back', async () => {
    const source = path.join(root, 'probe-source');
    fs.writeFileSync(source, 'abcdefgh');
    const adapter = await openAdapter('sftp');
    try {
      const uploaded = await adapter.upload(source, `pishkan-connection-test-${crypto.randomBytes(16).toString('hex')}.tmp`);
      fs.writeFileSync(path.join(sftpRoot, uploaded.remotePath), 'abcdEfgh');
      await expect(adapter.verify(uploaded.remotePath, sha256(source), 8)).rejects.toThrow('mismatch');
      await adapter.removeProbe(uploaded.remotePath);
    } finally { await adapter.close(); }
  }, 60_000);

  it('pins the actual SFTP host key and rejects a different key before transfer', async () => {
    const fingerprint = execFileSync('ssh-keygen', ['-lf', hostKey, '-E', 'sha256'], { encoding: 'utf8' }).split(/\s+/)[1]!;
    await updateSettings({ 'backup.sftp_host_fingerprint': fingerprint } as any, actor, { confirmCritical: true });
    expect((await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).expect(200)).body.data.ok).toBe(true);
    await updateSettings({ 'backup.sftp_host_fingerprint': `SHA256:${Buffer.alloc(32, 19).toString('base64').replace(/=$/, '')}` } as any, actor, { confirmCritical: true });
    expect((await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).expect(200)).body.data.ok).toBe(false);
    await updateSettings({ 'backup.sftp_host_fingerprint': '' } as any, actor, { confirmCritical: true });
    const original = env.isProd;
    try {
      env.isProd = true;
      await expect(openAdapter('sftp')).rejects.toThrow('SFTP');
      await updateSettings({ 'backup.ftp_secure': false } as any, actor, { confirmCritical: true });
      await expect(openAdapter('ftp')).rejects.toThrow('TLS');
    } finally { env.isProd = original; }
  }, 60_000);

  it('records a failed transfer honestly and keeps the local backup intact', async () => {
    await updateSettings({ 'backup.sftp_password': 'WrongPassword#1' } as any, actor, { confirmCritical: true });
    const res = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
    expect(res.body.data.failed).toBeGreaterThan(0);
    expect(res.body.data.errors.length).toBeGreaterThan(0);

    const failed = await q<any>("SELECT * FROM backup_transfers WHERE backup_id = ? AND status = 'failed' ORDER BY created_at DESC", [backupId]);
    expect(failed.length).toBeGreaterThan(0);
    const local = await request(server).get('/api/system/backups').set('Cookie', admin.cookie).expect(200);
    const mine = local.body.data.find((b: any) => b.id === backupId);
    expect(mine.status).toBe('ok'); // local copy untouched

    await updateSettings({ 'backup.sftp_password': 'SftpTest#123' } as any, actor, { confirmCritical: true });
  }, 60_000);

  it('transfers over real FTP and verifies remote checksums', async () => {
    await updateSettings({
      'backup.external_target': 'ftp',
      'backup.ftp_host': '127.0.0.1', 'backup.ftp_port': ftpPort,
      'backup.ftp_username': 'backupuser', 'backup.ftp_password': 'FtpTest#123',
      'backup.ftp_secure': false, // loopback test server is plain FTP
      'backup.external_path': 'ftp-offsite',
    } as any, actor, { confirmCritical: true });

    const test = await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).expect(200);
    expect(test.body.data.ok).toBe(true);

    const res = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
    expect(res.body.data.uploaded).toBe(3);
    expect(res.body.data.failed).toBe(0);

    const remoteDir = path.join(ftpRoot, 'ftp-offsite');
    const rows = await q<any>("SELECT * FROM backup_transfers WHERE backup_id = ? AND target = 'ftp' AND status = 'verified'", [backupId]);
    expect(rows.length).toBe(3);
    for (const row of rows) {
      expect(sha256(path.join(ftpRoot, row.remote_path))).toBe(row.checksum);
    }
  }, 60_000);

  it('independently sends to both real SFTP and FTP and continues after a destination failure', async () => {
    await updateSettings({
      'backup.external_multi_enabled': true,
      'backup.external_sftp_enabled': true, 'backup.external_ftp_enabled': true, 'backup.external_gdrive_enabled': false,
      'backup.external_path': 'multi-offsite', 'backup.sftp_password': 'SftpTest#123',
    } as any, actor, { confirmCritical: true });
    try {
      for (const target of ['sftp', 'ftp']) {
        const probe = await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).send({ target }).expect(200);
        expect(probe.body.data).toMatchObject({ ok: true, target });
      }
      const sent = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
      expect(sent.body.data).toMatchObject({ target: 'multiple', uploaded: 6, failed: 0, pruned: 0 });
      expect(sent.body.data.targets.map((t: any) => [t.target, t.uploaded, t.failed])).toEqual([['sftp', 3, 0], ['ftp', 3, 0]]);
      const rows = await q<any>("SELECT * FROM backup_transfers WHERE backup_id = ? AND status = 'verified' AND remote_path LIKE '%multi-offsite%'", [backupId]);
      expect(rows.length).toBe(6);
      for (const row of rows) expect(sha256(path.join(row.target === 'sftp' ? sftpRoot : ftpRoot, row.remote_path))).toBe(row.checksum);
      await updateSettings({ 'backup.sftp_password': 'WrongPassword#1' } as any, actor, { confirmCritical: true });
      const partial = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
      expect(partial.body.data.target).toBe('multiple');
      expect(partial.body.data.failed).toBeGreaterThan(0);
      expect(partial.body.data.targets[0]).toMatchObject({ target: 'sftp', uploaded: 0 });
      expect(partial.body.data.targets[1]).toMatchObject({ target: 'ftp', uploaded: 3, failed: 0 });
      expect((await request(server).get('/api/system/backups').set('Cookie', admin.cookie)).body.data.find((b: any) => b.id === backupId).status).toBe('ok');
      await updateSettings({ 'backup.external_enabled': true } as any, actor, { confirmCritical: true });
      const automatic = await request(server).post('/api/system/backups').set('Cookie', admin.cookie).send({ note: 'external-test' }).expect(200);
      expect(automatic.body.data.status).toBe('ok');
      expect(automatic.body.data.transfer.failed).toBeGreaterThan(0);
      expect(automatic.body.data.transfer.targets[1]).toMatchObject({ target: 'ftp', uploaded: 3, failed: 0 });
      expect(automatic.body.data.message).toContain('ناقص');
    } finally {
      await updateSettings({ 'backup.external_enabled': false, 'backup.external_multi_enabled': false, 'backup.external_sftp_enabled': false,
        'backup.external_ftp_enabled': false, 'backup.sftp_password': 'SftpTest#123' } as any, actor, { confirmCritical: true });
    }
  }, 90_000);

  it('sends only one authenticated encrypted envelope to each real destination and never falls back to plaintext', async () => {
    const phrase = 'independent-recovery-phrase-fixture-0123456789';
    const recovery = path.join(root, 'api-recovery');
    fs.writeFileSync(recovery, phrase + '\n', { mode: 0o600 });
    const previousFile = process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
    const previousRequired = process.env.PISHKAN_API_BACKUP_ENCRYPTED_ONLY;
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = recovery;
    process.env.PISHKAN_API_BACKUP_ENCRYPTED_ONLY = 'true';
    await updateSettings({ 'backup.external_encrypted_only': false, 'backup.external_multi_enabled': true,
      'backup.external_sftp_enabled': true, 'backup.external_ftp_enabled': true, 'backup.external_gdrive_enabled': false,
      'backup.external_path': 'encrypted-offsite', 'backup.sftp_password': 'SftpTest#123', 'backup.ftp_secure': false } as any, actor, { confirmCritical: true });
    try {
      const sent = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
      expect(sent.body.data).toMatchObject({ target: 'multiple', uploaded: 2, failed: 0 });
      const rows = await q<any>("SELECT * FROM backup_transfers WHERE backup_id = ? AND status = 'verified' AND remote_path LIKE '%encrypted-offsite%'", [backupId]);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((row) => row.checksum)).size).toBe(1);
      for (const row of rows) {
        const file = path.join(row.target === 'sftp' ? sftpRoot : ftpRoot, row.remote_path);
        expect(row.filename).toMatch(/\.pishkan\.enc$/);
        expect(fs.readFileSync(file).subarray(0, 8).toString()).toBe('PSHBAK01');
        expect(fs.readFileSync(file).includes(Buffer.from(env.encryptionKey))).toBe(false);
        expect(sha256(file)).toBe(row.checksum);
      }
      const destination = path.join(sftpRoot, rows.find((row) => row.target === 'sftp').remote_path);
      const decrypted = path.join(root, 'remote-portable.tar.gz');
      execFileSync(process.execPath, [path.join(repoRoot, 'scripts/lib/backup-crypto-cli.mjs'), 'decrypt', destination, decrypted, recovery]);
      const manifest = JSON.parse(execFileSync('tar', ['-xOzf', decrypted, './manifest.json'], { encoding: 'utf8' }));
      expect(manifest).toMatchObject({ databaseFile: env.dbDriver === 'postgres' ? 'database.dump' : 'database.sqlite', uploadsFile: 'uploads.tar.gz' });
      expect(execFileSync('tar', ['-xOzf', decrypted, './application-key'], { encoding: 'utf8' })).toBe(env.encryptionKey);
      fs.unlinkSync(decrypted);
      if (env.dbDriver === 'sqlite') {
        // Restore the actual remote SFTP file into a separate installation; only systemd is mocked.
        const dest = path.join(root, 'restored'), bin = path.join(dest, 'bin'), tmp = path.join(dest, 'tmp');
        const uploads = path.join(dest, 'uploads'), backups = path.join(dest, 'backups'), database = path.join(dest, 'database.sqlite');
        for (const dir of [bin, tmp, uploads, backups]) fs.mkdirSync(dir, { recursive: true });
        const db = new DatabaseSync(database); db.exec('CREATE TABLE old_data (id INTEGER)'); db.close();
        const envFile = path.join(dest, 'env'); fs.writeFileSync(envFile, `DB_DRIVER=sqlite\nSQLITE_FILE=${database}\nAPP_ENCRYPTION_KEY=${'b'.repeat(64)}\n`, { mode: 0o600 });
        fs.writeFileSync(path.join(bin, 'sqlite3'), `#!/usr/bin/env python3\nimport re,sqlite3,sys\nm=re.fullmatch(r"\\.backup '([^']+)'",sys.argv[2])\nif not m: raise SystemExit(1)\nwith sqlite3.connect(sys.argv[1]) as a, sqlite3.connect(m.group(1)) as b: a.backup(b)\n`, { mode: 0o700 });
        const source = fs.readFileSync(path.join(repoRoot, 'scripts/pishkan'), 'utf8');
        const funcs = source.slice(source.indexOf('backup_helper() {'), source.indexOf('\n# ---------------------------------------------------------------------------\n# update / rollback'));
        const script = `set -Eeuo pipefail\nSCRIPT_DIR="$PWD/scripts"\n. scripts/lib/common.sh\n${funcs}\nrequire_root(){ :; }\nsystemctl(){ if [ "$1" = show ]; then echo inactive; fi; }\nwait_for_health(){ :; }\ncmd_restore "$1" --yes --recovery-file "$2"\n`;
        const group = execFileSync('id', ['-gn'], { encoding: 'utf8' }).trim();
        execFileSync('bash', ['-c', script, 'test', destination, recovery], { cwd: repoRoot, env: { ...process.env, ENV_FILE: envFile, CONFIG_DIR: dest, BACKUP_DIR: backups, UPLOAD_DIR: uploads, TMPDIR: tmp, APP_USER: os.userInfo().username, APP_GROUP: group, PATH: `${bin}:${process.env.PATH}` } });
        const restored = new DatabaseSync(database, { readOnly: true });
        try { expect(restored.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBeGreaterThan(0); } finally { restored.close(); }
        expect(fs.readFileSync(envFile, 'utf8')).toContain(`APP_ENCRYPTION_KEY=${env.encryptionKey}`);
        expect(fs.readFileSync(path.join(uploads, 'external-recovery-test.txt'), 'utf8')).toBe('recovered remote document');
        expect(fs.readdirSync(tmp)).toEqual([]);
      }
      const single = await transferBackup(backupId, 'ftp');
      expect(single).toMatchObject({ uploaded: 1, failed: 0 });
      await updateSettings({ 'backup.sftp_password': 'WrongPassword#1' } as any, actor, { confirmCritical: true });
      const partial = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
      expect(partial.body.data.targets).toEqual(expect.arrayContaining([
        expect.objectContaining({ target: 'sftp', uploaded: 0, failed: 1 }),
        expect.objectContaining({ target: 'ftp', uploaded: 1, failed: 0 }),
      ]));
      await updateSettings({ 'backup.sftp_password': 'SftpTest#123' } as any, actor, { confirmCritical: true });
      const before = fs.readdirSync(path.join(ftpRoot, 'encrypted-offsite'));
      fs.chmodSync(recovery, 0o644);
      await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(400);
      expect(fs.readdirSync(path.join(ftpRoot, 'encrypted-offsite'))).toEqual(before);
      fs.chmodSync(recovery, 0o600);
      const dbOnly = await createBackup(actor, 'encrypted-db-only', { dbOnly: true });
      await request(server).post(`/api/system/backups/${dbOnly.id}/transfer`).set('Cookie', admin.cookie).expect(400);
      expect(fs.readdirSync(path.join(ftpRoot, 'encrypted-offsite'))).toEqual(before);
      process.env.PISHKAN_API_BACKUP_ENCRYPTED_ONLY = 'invalid';
      await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(400);
      expect(fs.readdirSync(path.join(ftpRoot, 'encrypted-offsite'))).toEqual(before);
      process.env.PISHKAN_API_BACKUP_ENCRYPTED_ONLY = 'false';
      await updateSettings({ 'backup.external_encrypted_only': true } as any, actor, { confirmCritical: true });
      fs.unlinkSync(recovery);
      await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(400);
      expect(fs.readdirSync(path.join(ftpRoot, 'encrypted-offsite'))).toEqual(before);
      await updateSettings({ 'backup.external_enabled': true } as any, actor, { confirmCritical: true });
      expect(await maybeTransferBackup(backupId)).toMatchObject({ uploaded: 0, failed: 1 });
      expect(fs.readdirSync(path.join(ftpRoot, 'encrypted-offsite'))).toEqual(before);
    } finally {
      await updateSettings({ 'backup.external_enabled': false } as any, actor, { confirmCritical: true });
      if (previousFile === undefined) delete process.env.PISHKAN_API_BACKUP_RECOVERY_FILE; else process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = previousFile;
      if (previousRequired === undefined) delete process.env.PISHKAN_API_BACKUP_ENCRYPTED_ONLY; else process.env.PISHKAN_API_BACKUP_ENCRYPTED_ONLY = previousRequired;
      await updateSettings({ 'backup.external_encrypted_only': false, 'backup.external_multi_enabled': false,
        'backup.external_sftp_enabled': false, 'backup.external_ftp_enabled': false } as any, actor, { confirmCritical: true });
    }
  }, 90_000);

  it('prunes only recorded complete old sets after both actual destinations succeed and retained copies are re-read', async () => {
    const setting = { 'backup.external_multi_enabled': true, 'backup.external_sftp_enabled': true, 'backup.external_ftp_enabled': true,
      'backup.external_gdrive_enabled': false, 'backup.external_prune_enabled': false, 'backup.external_retention': 2, 'backup.external_retention_days': 1,
      'backup.external_path': 'retention-real', 'backup.sftp_host': '127.0.0.1', 'backup.sftp_port': sftpPort,
      'backup.sftp_username': 'backupuser', 'backup.sftp_password': 'SftpTest#123', 'backup.sftp_private_key': '',
      'backup.ftp_host': '127.0.0.1', 'backup.ftp_port': ftpPort, 'backup.ftp_username': 'backupuser', 'backup.ftp_password': 'FtpTest#123',
      'backup.ftp_secure': false, 'backup.include_uploads': true, 'backup.include_code': false };
    await updateSettings(setting as any, actor, { confirmCritical: true });
    const ids: string[] = [];
    const make = async (ageHours: number) => {
      const backup = await createBackup(actor, 'retention-real-test'); ids.push(backup.id);
      await run('UPDATE backups SET created_at = ? WHERE id = ?', [new Date(Date.now() - ageHours * 3600_000).toISOString(), backup.id]);
      const result = await transferBackupToConfiguredTargets(backup.id);
      expect(result).toMatchObject({ failed: 0, pruned: 0 });
      expect(result.retentionError).toBeUndefined();
      return backup.id;
    };
    try {
      const oldest = await make(240), older = await make(192), young = await make(4), recent = await make(2);
      for (const dir of [sftpRoot, ftpRoot]) fs.writeFileSync(path.join(dir, 'retention-real', 'pishkan-unrelated.txt'), 'do not delete');
      // A failed selected destination must never trigger deletion.
      await updateSettings({ 'backup.external_prune_enabled': true, 'backup.sftp_password': 'WrongPassword#1' } as any, actor, { confirmCritical: true });
      const partial = await transferBackupToConfiguredTargets(recent);
      expect(partial.failed).toBeGreaterThan(0); expect(partial.pruned).toBe(0);
      expect((await q<any>("SELECT status FROM backup_offsite_batches WHERE backup_id = ?", [oldest])).every((b) => b.status === 'verified')).toBe(true);
      await updateSettings({ 'backup.sftp_password': 'SftpTest#123' } as any, actor, { confirmCritical: true });
      const current = await createBackup(actor, 'retention-real-test'); ids.push(current.id);
      const complete = await transferBackupToConfiguredTargets(current.id);
      expect(complete).toMatchObject({ failed: 0, pruned: 8 }); // two backups × db/uploads × two destinations
      expect(complete.retentionError).toBeUndefined();
      for (const old of [oldest, older]) {
        const batch = (await q<any>('SELECT * FROM backup_offsite_batches WHERE backup_id = ?', [old]))[0];
        expect(batch.status).toBe('deleted');
        const parts = await q<any>('SELECT * FROM backup_offsite_parts WHERE batch_id = ?', [batch.id]);
        expect(parts).toHaveLength(4);
        for (const part of parts) {
          expect(part.status).toBe('deleted');
          expect(fs.existsSync(path.join(part.target === 'sftp' ? sftpRoot : ftpRoot, part.remote_path))).toBe(false);
        }
      }
      for (const survivor of [young, recent, current.id]) {
        const batch = (await q<any>("SELECT * FROM backup_offsite_batches WHERE backup_id = ? AND status = 'verified'", [survivor]))[0];
        expect(batch).toBeTruthy();
        for (const part of await q<any>('SELECT * FROM backup_offsite_parts WHERE batch_id = ?', [batch.id])) {
          expect(fs.existsSync(path.join(part.target === 'sftp' ? sftpRoot : ftpRoot, part.remote_path))).toBe(true);
        }
      }
      for (const dir of [sftpRoot, ftpRoot]) expect(fs.readFileSync(path.join(dir, 'retention-real', 'pishkan-unrelated.txt'), 'utf8')).toBe('do not delete');
      expect((await q<any>("SELECT * FROM backup_transfers WHERE backup_id = ? AND status = 'pruned'", [oldest]))).toHaveLength(4);
    } finally {
      await updateSettings({ 'backup.external_prune_enabled': false, 'backup.external_multi_enabled': false,
        'backup.external_sftp_enabled': false, 'backup.external_ftp_enabled': false, 'backup.include_code': true,
        'backup.sftp_password': 'SftpTest#123' } as any, actor, { confirmCritical: true });
    }
  }, 180_000);

  it('preserves all remote files regardless of retention, including unrelated pishkan-prefixed files', async () => {
    // Seed the remote with old pishkan-* files and one foreign file.
    const remoteDir = path.join(sftpRoot, 'offsite/nested');
    for (let i = 0; i < 6; i += 1) {
      const f = path.join(remoteDir, `pishkan-old-${i}.db`);
      fs.writeFileSync(f, `old-${i}`);
      const past = new Date(Date.now() - (100 - i) * 3_600_000);
      fs.utimesSync(f, past, past);
    }
    fs.writeFileSync(path.join(remoteDir, 'important-foreign-file.txt'), 'do not delete');

    await updateSettings({
      'backup.external_target': 'sftp', 'backup.external_retention': 2,
      'backup.external_path': 'offsite/nested',
      'backup.sftp_password': 'SftpTest#123',
    } as any, actor, { confirmCritical: true });
    const res = await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(200);
    expect(res.body.data.uploaded).toBe(3);

    const files = fs.readdirSync(remoteDir);
    expect(files).toContain('important-foreign-file.txt'); // foreign file survives
    const oldRemaining = files.filter((f) => f.startsWith('pishkan-old-'));
    expect(oldRemaining.length).toBe(6); // no automatic remote deletion
    // The freshly transferred parts are always kept.
    const rows = await q<any>("SELECT remote_path FROM backup_transfers WHERE backup_id = ? AND target = 'sftp' AND status = 'verified'", [backupId]);
    for (const row of rows) expect(fs.existsSync(path.join(sftpRoot, row.remote_path))).toBe(true);
  }, 60_000);

  it('auto-transfers after a scheduled-style backup when external storage is enabled', async () => {
    await updateSettings({ 'backup.external_enabled': true, 'backup.external_target': 'ftp', 'backup.external_retention': 14 } as any, actor, { confirmCritical: true });
    const created = await request(server).post('/api/system/backups').set('Cookie', admin.cookie).send({ note: 'external-test' }).expect(200);
    expect(created.body.data.transfer).toBeTruthy();
    expect(created.body.data.transfer.uploaded).toBe(3);
    expect(created.body.data.transfer.failed).toBe(0);

    const history = await request(server).get(`/api/system/backups/transfers?backupId=${created.body.data.id}`).set('Cookie', admin.cookie).expect(200);
    expect(history.body.data.length).toBe(3);
    expect(history.body.data.every((t: any) => t.status === 'verified')).toBe(true);
    await updateSettings({ 'backup.external_enabled': false } as any, actor, { confirmCritical: true });
  }, 90_000);

  it('fails closed when multi-target mode has no selected destination', async () => {
    await updateSettings({ 'backup.external_enabled': true, 'backup.external_multi_enabled': true,
      'backup.external_sftp_enabled': false, 'backup.external_ftp_enabled': false, 'backup.external_gdrive_enabled': false } as any, actor, { confirmCritical: true });
    try {
      await request(server).post(`/api/system/backups/${backupId}/transfer`).set('Cookie', admin.cookie).expect(400);
      const created = await request(server).post('/api/system/backups').set('Cookie', admin.cookie).send({ note: 'external-test' }).expect(200);
      expect(created.body.data.status).toBe('ok');
      expect(created.body.data.transfer.failed).toBeGreaterThan(0);
      expect(created.body.data.message).toContain('ناقص');
    } finally {
      await updateSettings({ 'backup.external_multi_enabled': false, 'backup.external_enabled': false } as any, actor, { confirmCritical: true });
    }
  }, 90_000);

  it('google drive without credentials fails honestly, not silently', async () => {
    await updateSettings({ 'backup.external_target': 'gdrive', 'backup.gdrive_client_id': '', 'backup.gdrive_refresh_token': '' } as any, actor, { confirmCritical: true });
    const res = await request(server).post('/api/system/backups/external/test').set('Cookie', admin.cookie).expect(200);
    expect(res.body.data.ok).toBe(false);
    expect(res.body.data.message).toContain('Google Drive');
    await updateSettings({ 'backup.external_target': 'sftp' } as any, actor, { confirmCritical: true });
  });

  it.each(['sftp', 'ftp'] as const)('runs a real full restore drill through local %s server', async target => {
    const { runBackupDrill } = await import('../src/modules/system/backup-drill.js');
    const recovery = path.join(root, 'recovery');
    fs.writeFileSync(recovery, 'test only independent recovery phrase 0123456789', { mode: 0o600 });
    const previous = process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = recovery;
    await updateSettings({ 'backup.external_path': 'drill', 'backup.include_code': false,
      'backup.sftp_host': '127.0.0.1', 'backup.sftp_port': sftpPort, 'backup.sftp_username': 'backupuser',
      'backup.sftp_password': 'SftpTest#123', 'backup.sftp_host_fingerprint': '',
      'backup.ftp_host': '127.0.0.1', 'backup.ftp_port': ftpPort, 'backup.ftp_username': 'backupuser',
      'backup.ftp_password': 'FtpTest#123', 'backup.ftp_secure': false } as any, actor, { confirmCritical: true });
    const remoteDir = path.join(target === 'sftp' ? sftpRoot : ftpRoot, 'drill');
    fs.mkdirSync(remoteDir, { recursive: true });
    fs.writeFileSync(path.join(remoteDir, 'unrelated'), 'keep me');
    try {
      const result = await runBackupDrill(target, actor);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, target });
      expect(fs.readdirSync(remoteDir)).toEqual(['unrelated']);
      expect(fs.readFileSync(path.join(remoteDir, 'unrelated'), 'utf8')).toBe('keep me');
    } finally {
      if (previous === undefined) delete process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
      else process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = previous;
    }
  }, 120_000);

  it.skipIf(!process.env.PISHKAN_TEST_FTPS_CERT || !process.env.PISHKAN_TEST_FTPS_KEY)('runs a full encrypted drill over actual certificate-validated FTPS', async () => {
    const { runBackupDrill } = await import('../src/modules/system/backup-drill.js');
    const ftpsRoot = path.join(root, 'ftps-root'), port = await freePort();
    await startServer('ftps_server.py', [String(port), ftpsRoot, 'backupuser', 'FtpTest#123', process.env.PISHKAN_TEST_FTPS_CERT!, process.env.PISHKAN_TEST_FTPS_KEY!]);
    const recovery = path.join(root, 'recovery-ftps');
    fs.writeFileSync(recovery, 'test only independent recovery phrase 0123456789', { mode: 0o600 });
    const previous = process.env.PISHKAN_API_BACKUP_RECOVERY_FILE, oldProd = env.isProd;
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = recovery;
    try {
      await updateSettings({ 'backup.external_path': 'ftps-drill', 'backup.include_code': false,
        'backup.ftp_host': '127.0.0.1', 'backup.ftp_port': port, 'backup.ftp_username': 'backupuser',
        'backup.ftp_password': 'FtpTest#123', 'backup.ftp_secure': true } as any, actor, { confirmCritical: true });
      env.isProd = true;
      const result = await runBackupDrill('ftp', actor);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, target: 'ftp' });
      expect(fs.readdirSync(path.join(ftpsRoot, 'ftps-drill'))).toHaveLength(0);
    } finally {
      env.isProd = oldProd;
      if (previous === undefined) delete process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
      else process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = previous;
    }
  }, 120_000);

  it('requires backup permissions for transfer endpoints', async () => {
    await request(server).post('/api/system/backups/external/test').expect(401);
    await request(server).get('/api/system/backups/transfers').expect(401);
  });
});
