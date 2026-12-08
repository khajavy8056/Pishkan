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
  const funcs = shellText.slice(shellText.indexOf('cmd_backup() ('), shellText.indexOf('\n# ---------------------------------------------------------------------------\n# update / rollback'));
  const harness = `set -Eeuo pipefail\nSCRIPT_DIR="$PWD/scripts"\n. scripts/lib/common.sh\n${funcs}\nrequire_root() { :; }\nsystemctl() { :; }\nwait_for_health() { :; }\n"$@"\n`;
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
    fs.writeFileSync(f, `DB_DRIVER=postgres\nDATABASE_URL=${url}\nDB_PASSWORD=wrong-legacy-value\nAPP_VERSION=1.0.0\n`, { mode: 0o600 });
    return f;
  };
  const backups = path.join(root, 'backups'); fs.mkdirSync(backups);
  const temporary = path.join(root, 'tmp'); fs.mkdirSync(temporary);
  const srcUploads = path.join(root, 'src-uploads'); const dstUploads = path.join(root, 'dst-uploads');
  fs.mkdirSync(srcUploads); fs.mkdirSync(dstUploads);
  fs.writeFileSync(path.join(srcUploads, 'evidence.txt'), 'source-document');
  fs.writeFileSync(path.join(dstUploads, 'old.txt'), 'destination-document');
  const group = execFileSync('id', ['-gn'], { encoding: 'utf8' }).trim();
  const runCli = (envPath, uploads, ...args) => execFileSync('bash', ['-c', harness, 'test-cli', ...args], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, SCRIPT_DIR: path.join(repo, 'scripts'), ENV_FILE: envPath,
      BACKUP_DIR: backups, UPLOAD_DIR: uploads, TMPDIR: temporary, APP_USER: os.userInfo().username, APP_GROUP: group,
      PATH: `${tools}:${process.env.PATH}`, LD_LIBRARY_PATH: libs,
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
    runCli(destEnv, dstUploads, 'cmd_restore', sourceFile, '--yes');
    runMigration(targetUrl(dst, dstRole, dstPassword));
    assert.equal((await dest.query("SELECT name FROM schema_migrations WHERE name = '055_payam_event_templates.sql'")).rows.length, 1);
    assert.equal((await dest.query("SELECT to_regclass('public.payam_event_templates') AS name")).rows[0].name, 'payam_event_templates');
    assert.equal((await dest.query('SELECT value FROM recovery_fixture')).rows[0].value, 'source-row');
    assert.equal(fs.readFileSync(path.join(dstUploads, 'evidence.txt'), 'utf8'), 'source-document');
    assert(!fs.existsSync(path.join(dstUploads, 'old.txt')));
    assert.equal((await source.query('SELECT value FROM recovery_fixture')).rows[0].value, 'source-row');
    assert(fs.readdirSync(backups).filter((f) => f.endsWith('.tar.gz')).length >= 2); // safety snapshot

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
