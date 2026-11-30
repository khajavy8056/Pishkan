#!/usr/bin/env node
// Slow integration regression: copies the repository AND node_modules to an
// isolated temp directory, runs the real installer/npm/build/SQLite/server, and
// stops the server afterwards. Requires Node 22, an installed tree, and npm
// registry access (or a warm cache). Run: node windows/lib/installer-deps-integration.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findFreePort } from './common.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
assert.ok(fs.existsSync(path.join(source, 'node_modules/adm-zip/package.json')) || fs.existsSync(path.join(source, 'apps/api/node_modules/adm-zip/package.json')), 'Install dependencies before running this test');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-deps-integration-'));
const port = await findFreePort(45170);
assert.ok(port, 'No free test port');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
function execute(command, args, options = {}) {
  return spawnSync(command, args, { cwd: fixture, encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 20 * 1024 * 1024,
    shell: process.platform === 'win32' && command === npm, ...options });
}
function installer(extra = [], env = {}) {
  const result = execute(process.execPath, ['windows/lib/installer.mjs', '--root', fixture, '--skip-checks', '--skip-network', '--json-lines', '--job-stdin', ...extra], {
    input: JSON.stringify({ port, admin: { username: 'integrationadmin', password: 'TestPass1234!', fullName: 'Test Admin' } }),
    env: { ...process.env, ...env },
  });
  const events = (result.stdout || '').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const final = events.findLast((event) => event.type === 'result');
  assert.ok(final, `Installer did not report a result: ${result.error || result.stderr}`);
  return { result, events, final };
}
function assertSuccess(run) {
  assert.equal(run.result.status, 0, JSON.stringify(run.final));
  assert.equal(run.final.ok, true, JSON.stringify(run.final));
  for (const id of ['deps', 'build', 'database', 'start', 'verify']) {
    assert.ok(run.events.some((event) => event.type === 'step' && event.id === id && event.status === 'ok'), `Missing successful ${id} step`);
  }
}
function stop() {
  const result = execute(process.execPath, ['windows/lib/manager.mjs', 'stop', '--root', fixture, '--json']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
}
const workspaceNodeModules = () => ['node_modules', 'apps/api/node_modules', 'apps/web/node_modules'].map((dir) => path.join(fixture, dir));
function packagePath(name) {
  for (const dir of workspaceNodeModules()) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(fixture, 'node_modules', name);
}
function removePackageEverywhere(name) {
  for (const dir of workspaceNodeModules()) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
}
try {
  const exclude = new Set(['.git', 'node_modules', '.data', 'dist', 'build', 'coverage', '.next', '.dart_tool', '.gradle']);
  fs.cpSync(source, fixture, { recursive: true, verbatimSymlinks: true, filter: (src) => {
    if (src === source) return true;
    const name = path.basename(src);
    return !exclude.has(name) && !name.startsWith('.env');
  } });
  fs.cpSync(path.join(source, 'node_modules'), path.join(fixture, 'node_modules'), { recursive: true, verbatimSymlinks: true });
  for (const workspace of ['apps/api', 'apps/web']) {
    const nested = path.join(source, workspace, 'node_modules');
    if (fs.existsSync(nested)) fs.cpSync(nested, path.join(fixture, workspace, 'node_modules'), { recursive: true, verbatimSymlinks: true });
  }
  fs.mkdirSync(path.join(fixture, '.data/uploads/public'), { recursive: true });
  fs.mkdirSync(path.join(fixture, '.data/backups'), { recursive: true });
  fs.writeFileSync(path.join(fixture, '.data/uploads/public/user-sentinel.txt'), 'keep upload');
  fs.writeFileSync(path.join(fixture, '.data/backups/user-sentinel.txt'), 'keep backup');
  fs.writeFileSync(path.join(fixture, '.env.windows.local'), 'CUSTOM_SENTINEL=keep-setting\n');
  removePackageEverywhere('adm-zip');
  removePackageEverywhere('@types/adm-zip');
  assert.ok(fs.readdirSync(path.join(fixture, 'node_modules')).length > 500, 'Fixture must contain a large but incomplete tree');
  let run = installer();
  assertSuccess(run);
  assert.ok(run.events.some((e) => e.id === 'deps' && e.status === 'running' && /npm install/.test(e.message)));
  assert.ok(fs.existsSync(packagePath('adm-zip/adm-zip.js')));
  assert.ok(fs.existsSync(packagePath('@types/adm-zip/index.d.ts')));
  assert.ok(fs.existsSync(path.join(fixture, 'apps/api/dist/index.js')));
  assert.ok(fs.existsSync(path.join(fixture, 'apps/web/dist/index.html')));
  stop();
  console.log('PASS: incomplete large tree repaired; both workspaces built and real server verified');
  const seedDb = execute(process.execPath, ['--experimental-sqlite', '-e', `const db = new (require('node:sqlite').DatabaseSync)('.data/pishkan-windows.sqlite'); db.exec("CREATE TABLE integration_sentinel(value TEXT); INSERT INTO integration_sentinel VALUES ('keep row')"); db.close();`]);
  assert.equal(seedDb.status, 0, seedDb.stderr);

  // A present package.json can fool both npm install and npm ls even though its
  // type declarations are gone. adm-zip 0.6 bundles types.d.ts; delete that and
  // @types/adm-zip's index.d.ts, but leave both packages intact so npm sees a
  // healthy tree and restores nothing. The build must trigger one clean npm ci
  // recovery.
  for (const dir of workspaceNodeModules()) {
    fs.rmSync(path.join(dir, 'adm-zip/types.d.ts'), { force: true });
    fs.rmSync(path.join(dir, '@types/adm-zip/index.d.ts'), { force: true });
  }
  const skipped = installer(['--skip-deps', '--no-start']);
  assert.equal(skipped.final.ok, false);
  assert.equal(skipped.final.error.step, 'build');
  assert.ok(skipped.events.some((e) => e.id === 'deps' && e.status === 'skip'));
  assert.ok(!fs.existsSync(packagePath('adm-zip/types.d.ts')), '--skip-deps must not repair the tree');
  console.log('PASS: explicit --skip-deps does not trigger automatic recovery');
  run = installer();
  assertSuccess(run);
  assert.ok(run.events.some((e) => e.id === 'deps' && e.status === 'running' && /Rebuilding|بازسازی/.test(e.message) && /npm ci/.test(e.message)), 'Missing clean recovery');
  assert.ok(fs.existsSync(packagePath('@types/adm-zip/index.d.ts')));
  stop();
  console.log('PASS: damaged file triggers one clean dependency rebuild and successful retry');

  // NODE_ENV=production must not omit build dependencies. A changed manifest is
  // reconciled with the lockfile for an existing tree. Local runtime settings
  // must override the inherited NODE_ENV; --no-start then causes verify to fail.
  // The manifest bumps a devDependency instead of downgrading a dependency: npm
  // cannot reify a downgrade of a nested workspace package recorded in the lock
  // (it rewrites the lock spec but leaves the installed tree untouched), so a
  // downgrade would never reconcile no matter how often install runs.
  const manifestFile = path.join(fixture, 'apps/api/package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.devDependencies['@types/adm-zip'] = '^0.5.8';
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  removePackageEverywhere('@types/adm-zip');
  run = installer(['--skip-build', '--no-start'], { NODE_ENV: 'production' });
  assert.ok(run.events.some((e) => e.id === 'deps' && e.status === 'ok'), JSON.stringify(run.final));
  assert.ok(fs.existsSync(packagePath('@types/adm-zip/index.d.ts')), 'dev dependency omitted in production environment');
  const lock = JSON.parse(fs.readFileSync(path.join(fixture, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages['apps/api'].devDependencies['@types/adm-zip'], '^0.5.8');
  assert.equal(run.final.ok, false);
  assert.equal(run.final.error.step, 'verify', JSON.stringify(run.final));
  assert.ok(run.events.some((e) => e.id === 'database' && e.status === 'ok'));
  console.log('PASS: production shell includes dev dependencies and local SQLite config overrides it; manifest and lock reconciled');

  // Exercise the fresh-tree npm ci path using the real lockfile as well.
  for (const dir of workspaceNodeModules()) fs.rmSync(dir, { recursive: true, force: true });
  run = installer(['--skip-build', '--no-start']);
  assert.ok(run.events.some((e) => e.id === 'deps' && e.status === 'running' && /npm ci/.test(e.message)));
  assert.ok(run.events.some((e) => e.id === 'deps' && e.status === 'ok'), JSON.stringify(run.final));
  assert.equal(run.final.ok, false);
  assert.equal(run.final.error.step, 'verify'); // --no-start deliberately leaves the service down
  assert.ok(fs.existsSync(packagePath('adm-zip/adm-zip.js')));
  console.log('PASS: fresh tree is installed and validated with npm ci');

  assert.equal(fs.readFileSync(path.join(fixture, '.data/uploads/public/user-sentinel.txt'), 'utf8'), 'keep upload');
  assert.equal(fs.readFileSync(path.join(fixture, '.data/backups/user-sentinel.txt'), 'utf8'), 'keep backup');
  assert.match(fs.readFileSync(path.join(fixture, '.env.windows.local'), 'utf8'), /CUSTOM_SENTINEL=keep-setting/);
  const checkDb = execute(process.execPath, ['--experimental-sqlite', '-e', `const db = new (require('node:sqlite').DatabaseSync)('.data/pishkan-windows.sqlite'); console.log(db.prepare('SELECT value FROM integration_sentinel').get().value); db.close();`]);
  assert.equal(checkDb.status, 0, checkDb.stderr);
  assert.equal(checkDb.stdout.trim(), 'keep row');
  console.log('PASS: existing database row, upload, backup and custom setting preserved');
} finally {
  // Never leave the test server running, even if an assertion fails.
  execute(process.execPath, ['windows/lib/manager.mjs', 'stop', '--root', fixture, '--json']);
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
