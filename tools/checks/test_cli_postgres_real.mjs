// Optional, destructive only to freshly generated test databases/roles on a
// loopback-only PostgreSQL server. Never run with production credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import pg from 'pg';

const repo = process.cwd();
const adminUrl = process.env.PISHKAN_TEST_PG_ADMIN_URL;
const tools = process.env.PISHKAN_TEST_PG_BIN;
const libs = process.env.PISHKAN_TEST_PG_LIB;
const safeHost = adminUrl && ['127.0.0.1', 'localhost', '::1'].includes(new URL(adminUrl).hostname);
const ready = Boolean(safeHost && tools && libs);
const q = (s) => `"${s.replaceAll('"', '""')}"`;

test('CLI backs up and restores a real PostgreSQL into a different database and role', { skip: !ready, timeout: 120_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-pg-cli-'));
  const suffix = crypto.randomBytes(5).toString('hex');
  const src = `pishkan_src_${suffix}`, dst = `pishkan_dst_${suffix}`;
  const srcRole = `pishkan_src_u_${suffix}`, dstRole = `pishkan_dst_u_${suffix}`;
  const srcPassword = `src-${suffix}-@#%:`, dstPassword = `dst-${suffix}-@#%:`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const clients = [];
  const shellText = fs.readFileSync('scripts/pishkan', 'utf8');
  const funcs = shellText.slice(shellText.indexOf('backup_helper() {'), shellText.indexOf('\n# ---------------------------------------------------------------------------\n# update / rollback'));
  const harness = `set -Eeuo pipefail\nSCRIPT_DIR="$PWD/scripts"\n. scripts/lib/common.sh\n${funcs}\nrequire_root() { :; }\nsystemctl() { if [ "$1" = show ]; then echo inactive; fi; return 0; }\nwait_for_health() { :; }\n"$@"\n`;
  const base = new URL(adminUrl);
  const targetUrl = (name, user, pass) => {
    const u = new URL(base);
    u.pathname = `/${name}`; u.username = user; u.password = encodeURIComponent(pass);
    return u.toString();
  };
  const runMigration = (url) => execFileSync(path.join(repo, 'node_modules/.bin/tsx'), ['--experimental-sqlite', 'src/cli/migrate.ts'], {
    cwd: path.join(repo, 'apps/api'), encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', DB_DRIVER: 'postgres', DATABASE_URL: url,
      APP_ENCRYPTION_KEY: 'fixture-encryption-key-0123456789abcdef' },
  });
  const envFile = (name, url) => {
    const f = path.join(root, `${name}.env`);
    const key = name === 'source' ? 'a'.repeat(64) : 'b'.repeat(64);
    fs.writeFileSync(f, `DB_DRIVER=postgres\nDATABASE_URL=${url}\nDB_PASSWORD=wrong-legacy-value\nAPP_ENCRYPTION_KEY=${key}\nAPP_VERSION=1.0.0\n`, { mode: 0o600 });
    return f;
  };
  const backups = path.join(root, 'backups'); fs.mkdirSync(backups);
  const temporary = path.join(root, 'tmp'); fs.mkdirSync(temporary);
  const wrappers = path.join(root, 'wrappers'); fs.mkdirSync(wrappers);
  fs.writeFileSync(path.join(wrappers, 'pg_dump'), `#!/bin/sh\nif [ "\${PISHKAN_TEST_FAIL_DUMP:-0}" = 1 ]; then exit 1; fi\nexec ${JSON.stringify(path.join(tools, 'pg_dump'))} "$@"\n`, { mode: 0o700 });
  const srcUploads = path.join(root, 'src-uploads'); const dstUploads = path.join(root, 'dst-uploads');
  fs.mkdirSync(srcUploads); fs.mkdirSync(dstUploads);
  fs.writeFileSync(path.join(srcUploads, 'evidence.txt'), 'source-document');
  fs.writeFileSync(path.join(dstUploads, 'old.txt'), 'destination-document');
  const group = execFileSync('id', ['-gn'], { encoding: 'utf8' }).trim();
  const runCli = (envPath, uploads, ...args) => execFileSync('bash', ['-c', harness, 'test-cli', ...args], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, SCRIPT_DIR: path.join(repo, 'scripts'), ENV_FILE: envPath, CONFIG_DIR: root,
      BACKUP_DIR: backups, UPLOAD_DIR: uploads, TMPDIR: temporary, APP_USER: os.userInfo().username, APP_GROUP: group,
      PATH: `${wrappers}:${tools}:${process.env.PATH}`, LD_LIBRARY_PATH: libs,
      DB_NAME: 'incorrect_default', DB_USER: 'incorrect_default', DB_HOST: '127.0.0.1', DB_PORT: '1' },
  });
  try {
    await admin.query(`CREATE ROLE ${q(srcRole)} LOGIN PASSWORD '${srcPassword}'`);
    await admin.query(`CREATE ROLE ${q(dstRole)} LOGIN PASSWORD '${dstPassword}'`);
    await admin.query(`CREATE DATABASE ${q(src)} OWNER ${q(srcRole)}`);
    await admin.query(`CREATE DATABASE ${q(dst)} OWNER ${q(dstRole)}`);
    const source = new pg.Client({ connectionString: targetUrl(src, srcRole, srcPassword) });
    const dest = new pg.Client({ connectionString: targetUrl(dst, dstRole, dstPassword) });
    await source.connect(); clients.push(source); await dest.connect(); clients.push(dest);
    for (const [client, value] of [[source, 'source-row'], [dest, 'target-row']]) {
      await client.query('CREATE TABLE recovery_fixture (id integer primary key, value text)');
      await client.query('INSERT INTO recovery_fixture VALUES (1, $1)', [value]);
    }
    // Same AES-GCM format as encryptSecret: verify the recovered app key can
    // decrypt an actual source-encrypted field after moving to the other DB.
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update('a'.repeat(64)).digest(), iv);
    const ciphertext = Buffer.concat([cipher.update('recovered-secret-fixture'), cipher.final()]);
    const sealed = `v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${ciphertext.toString('base64url')}`;
    await source.query('CREATE TABLE encrypted_recovery_fixture (sealed text NOT NULL)');
    await source.query('INSERT INTO encrypted_recovery_fixture VALUES ($1)', [sealed]);
    // Represent an earlier release: every historical migration except the
    // newest is present in the snapshot. The new installation will migrate it.
    runMigration(targetUrl(src, srcRole, srcPassword));
    await source.query('DROP TABLE payam_event_templates');
    await source.query("DELETE FROM schema_migrations WHERE name = '055_payam_event_templates.sql'");
    const sourceEnv = envFile('source', targetUrl(src, srcRole, srcPassword));
    const destEnv = envFile('dest', targetUrl(dst, dstRole, dstPassword));
    const output = runCli(sourceEnv, srcUploads, 'cmd_backup', '--quiet');
    assert(!output.includes(srcPassword));
    const backup = fs.readdirSync(backups).find((f) => f.endsWith('.tar.gz'));
    assert(backup);
    const sourceFile = path.join(backups, backup);
    const before = (await dest.query('SELECT value FROM recovery_fixture')).rows[0].value;
    assert.equal(before, 'target-row');
    // A malformed dump with consistent outer and component checksums must not
    // reach safety backup, service stop or database/file replacement.
    const invalidArchive = path.join(root, 'invalid.tar.gz');
    execFileSync('python3', ['-c', `import hashlib,io,json,sys,tarfile
source,target=sys.argv[1:]
with tarfile.open(source,'r:gz') as tar:
    components={m.name.lstrip('./'):tar.extractfile(m).read() for m in tar.getmembers() if m.isfile()}
components['database.dump']=b'not a postgres dump'
manifest=json.loads(components['manifest.json'])
manifest['databaseChecksum']=hashlib.sha256(components['database.dump']).hexdigest()
components['manifest.json']=json.dumps(manifest).encode()
with tarfile.open(target,'w:gz') as tar:
    for name,data in components.items():
        member=tarfile.TarInfo('./'+name);member.size=len(data);tar.addfile(member,io.BytesIO(data))
`, sourceFile, invalidArchive]);
    fs.writeFileSync(`${invalidArchive}.sha256`, `${crypto.createHash('sha256').update(fs.readFileSync(invalidArchive)).digest('hex')}  ${path.basename(invalidArchive)}\n`);
    assert.throws(() => runCli(destEnv, dstUploads, 'cmd_restore', invalidArchive, '--yes'), /failed/);
    assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'target-row');
    assert.equal(fs.readFileSync(path.join(dstUploads, 'old.txt'), 'utf8'), 'destination-document');
    assert.equal(fs.readdirSync(backups).filter((f) => f.endsWith('.tar.gz')).length, 1);
    assert.deepEqual(fs.readdirSync(temporary), []);
    // Optional staging must fail closed without CREATEDB permission, before a
    // safety backup, service stop or modification of the destination.
    assert.throws(() => runCli(destEnv, dstUploads, 'cmd_restore', sourceFile, '--yes', '--stage-postgres'), /failed/);
    assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'target-row');
    assert.equal(fs.readFileSync(path.join(dstUploads, 'old.txt'), 'utf8'), 'destination-document');
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'pishkan_restore_%'")).rows[0].n, 0);
    await admin.query(`ALTER ROLE ${q(dstRole)} CREATEDB`);
    runCli(destEnv, dstUploads, 'cmd_restore', sourceFile, '--yes', '--stage-postgres');
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'pishkan_restore_%'")).rows[0].n, 0);
    await admin.query(`ALTER ROLE ${q(dstRole)} NOCREATEDB`);
    runMigration(targetUrl(dst, dstRole, dstPassword));
    assert.equal((await dest.query("SELECT name FROM schema_migrations WHERE name = '055_payam_event_templates.sql'")).rows.length, 1);
    assert.equal((await dest.query("SELECT to_regclass('public.payam_event_templates') AS name")).rows[0].name, 'payam_event_templates');
    assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'source-row');
    assert.equal(fs.readFileSync(path.join(dstUploads, 'evidence.txt'), 'utf8'), 'source-document');
    assert(!fs.existsSync(path.join(dstUploads, 'old.txt')));
    assert.equal((await source.query('SELECT value FROM recovery_fixture')).rows[0].value, 'source-row');
    assert(fs.readdirSync(backups).filter((f) => f.endsWith('.tar.gz')).length >= 2); // safety snapshot

    const recovery = path.join(root, 'recovery-key');
    fs.writeFileSync(recovery, 'high-entropy-recovery-fixture-01234567890123456789\n', { mode: 0o600 });
    runCli(sourceEnv, srcUploads, 'cmd_backup', '--quiet', '--recovery-file', recovery);
    const encrypted = fs.readdirSync(backups).find((f) => f.endsWith('.pishkan.enc'));
    assert(encrypted);
    const encryptedBytes = fs.readFileSync(path.join(backups, encrypted));
    assert.equal(encryptedBytes.subarray(0, 8).toString(), 'PSHBAK01');
    assert(!encryptedBytes.includes(Buffer.from('a'.repeat(64))));
    await dest.query("UPDATE recovery_fixture SET value='another-destination-value'");
    fs.writeFileSync(path.join(dstUploads, 'evidence.txt'), 'changed-destination');
    const destBefore = fs.readFileSync(destEnv, 'utf8');
    runCli(destEnv, dstUploads, 'cmd_restore', path.join(backups, encrypted), '--yes', '--recovery-file', recovery);
    runMigration(targetUrl(dst, dstRole, dstPassword));
    assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'source-row');
    assert.equal(fs.readFileSync(path.join(dstUploads, 'evidence.txt'), 'utf8'), 'source-document');
    assert.equal(fs.readFileSync(destEnv, 'utf8'), destBefore.replace('b'.repeat(64), 'a'.repeat(64)));
    const installedKey = /^APP_ENCRYPTION_KEY=(.*)$/m.exec(fs.readFileSync(destEnv, 'utf8'))[1];
    const [, storedIv, storedTag, storedData] = (await dest.query('SELECT sealed FROM encrypted_recovery_fixture')).rows[0].sealed.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', crypto.createHash('sha256').update(installedKey).digest(), Buffer.from(storedIv, 'base64url'));
    decipher.setAuthTag(Buffer.from(storedTag, 'base64url'));
    assert.equal(Buffer.concat([decipher.update(Buffer.from(storedData, 'base64url')), decipher.final()]).toString(), 'recovered-secret-fixture');
    assert(fs.readdirSync(backups).filter((f) => f.endsWith('.pishkan.enc')).length >= 2); // encrypted safety snapshot
    assert.deepEqual(fs.readdirSync(temporary), []);

    // Simulate a broken database snapshot tool. Ordinary restore must stop;
    // the explicitly acknowledged emergency path can still restore to the
    // reachable real destination, after saving encrypted non-DB evidence.
    await dest.query("UPDATE recovery_fixture SET value='emergency-current-row'");
    fs.writeFileSync(path.join(dstUploads, 'evidence.txt'), 'emergency-current-document');
    const emergencyEnv = fs.readFileSync(destEnv, 'utf8');
    process.env.PISHKAN_TEST_FAIL_DUMP = '1';
    try {
      assert.throws(() => runCli(destEnv, dstUploads, 'cmd_restore', path.join(backups, encrypted), '--yes', '--recovery-file', recovery), /failed/);
      assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'emergency-current-row');
      assert.equal(fs.readFileSync(path.join(dstUploads, 'evidence.txt'), 'utf8'), 'emergency-current-document');
      assert(fs.existsSync(path.join(root, 'restore-in-progress')));
      fs.unlinkSync(path.join(root, 'restore-in-progress')); // test operator reviewed the unchanged destination
      runCli(destEnv, dstUploads, 'cmd_restore', path.join(backups, encrypted), '--yes', '--recovery-file', recovery, '--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP');
    } finally { delete process.env.PISHKAN_TEST_FAIL_DUMP; }
    assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'source-row');
    assert.equal(fs.readFileSync(path.join(dstUploads, 'evidence.txt'), 'utf8'), 'source-document');
    const evidenceFile = fs.readdirSync(backups).find((f) => f.startsWith('pishkan-evidence-') && f.endsWith('.pishkan.enc'));
    assert(evidenceFile);
    const evidenceArchive = path.join(root, 'emergency-evidence.tar.gz');
    execFileSync('node', ['scripts/lib/backup-crypto-cli.mjs', 'decrypt', path.join(backups, evidenceFile), evidenceArchive, recovery], { cwd: repo });
    const evidenceManifest = JSON.parse(execFileSync('tar', ['-xOzf', evidenceArchive, './evidence.json'], { encoding: 'utf8' }));
    assert.equal(evidenceManifest.databaseBackup, false);
    assert.equal(evidenceManifest.driver, 'postgres');
    assert.equal(execFileSync('tar', ['-xOzf', evidenceArchive, './environment.env'], { encoding: 'utf8' }), emergencyEnv);
    const uploadEvidence = path.join(root, 'old-uploads.tar.gz');
    fs.writeFileSync(uploadEvidence, execFileSync('tar', ['-xOzf', evidenceArchive, './uploads.tar.gz']));
    assert.equal(execFileSync('tar', ['-xOzf', uploadEvidence, './evidence.txt'], { encoding: 'utf8' }), 'emergency-current-document');
    assert.deepEqual(fs.readdirSync(temporary), []);

    const invalid = envFile('invalid', `${targetUrl(src, srcRole, srcPassword)}?dbname=${dst}`);
    assert.throws(() => runCli(invalid, srcUploads, 'cmd_backup', '--quiet'), /failed/);
    assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'source-row');
  } finally {
    for (const c of clients) await c.end().catch(() => {});
    for (const name of [src, dst]) await admin.query(`DROP DATABASE IF EXISTS ${q(name)} WITH (FORCE)`).catch(() => {});
    for (const role of [srcRole, dstRole]) await admin.query(`DROP ROLE IF EXISTS ${q(role)}`).catch(() => {});
    await admin.end();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
