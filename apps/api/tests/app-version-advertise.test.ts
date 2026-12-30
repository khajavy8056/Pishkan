import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { app, adminSession } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { getString, updateSettings } from '../src/modules/settings/service.js';
import {
  advertiseInstalledAppVersion,
  apkDirectory,
  installedApk,
  isNewerVersion,
  resetAdvertiseCache,
  versionParts,
} from '../src/modules/mobile/installed-release.js';

/**
 * "Publish an APK" and "the panel advertises that APK" must be one action, not two.
 *
 * Twice this year the first half happened and the second did not: 1.0.1273 and
 * 1.0.1274 were built, signed, published and downloaded onto the server while the
 * panel still said 1.0.1270 — so nothing was ever offered an update. The release
 * was real, downloadable and, for practical purposes, invisible.
 *
 * These tests pin the fix: the version a phone would actually install (the summary
 * the downloader writes next to the APK) is what the settings row becomes, and the
 * row never moves backwards.
 */

const SYSTEM = { id: 'system:android-release-sync', name: 'همگام‌سازی نسخهٔ اپ (سرور)' };
let dir = '';

async function writeSummary(payload: unknown) {
  await fs.writeFile(path.join(dir, 'pishkan-android-latest.json'), JSON.stringify(payload), 'utf8');
}

async function setStoredVersion(value: string) {
  await updateSettings({ 'app.latest_version': value }, SYSTEM);
}

beforeEach(async () => {
  await app();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pishkan-apk-'));
  process.env.PISHKAN_ANDROID_APK_DIR = dir;
  resetAdvertiseCache();
});

afterEach(async () => {
  delete process.env.PISHKAN_ANDROID_APK_DIR;
  resetAdvertiseCache();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe('the advertised app version follows the APK on the server', () => {
  it('raises the setting to the version the downloader installed', async () => {
    await setStoredVersion('1.0.1270');
    await writeSummary({ version: '1.0.1275', versionCode: 1275, applicationId: 'ir.takpishkhan.app' });

    const result = await advertiseInstalledAppVersion({ force: true });

    expect(result).toMatchObject({ changed: true, installed: '1.0.1275', previous: '1.0.1270', reason: 'raised' });
    expect(await getString('app.latest_version')).toBe('1.0.1275');

    // The public config a phone reads at startup must carry the same number —
    // that is the whole point: an update the app is actually told about.
    const config = await request(await app()).get('/api/app/config').expect(200);
    expect(config.body.data.version.latest).toBe('1.0.1275');
  });

  it('never moves the setting backwards, and does nothing when it already matches', async () => {
    await setStoredVersion('1.0.1275');
    await writeSummary({ version: '1.0.1200', versionCode: 1200 });
    let result = await advertiseInstalledAppVersion({ force: true });
    expect(result).toMatchObject({ changed: false, reason: 'older' });
    expect(await getString('app.latest_version')).toBe('1.0.1275');

    await writeSummary({ version: '1.0.1275', versionCode: 1275 });
    result = await advertiseInstalledAppVersion({ force: true });
    expect(result).toMatchObject({ changed: false, reason: 'up-to-date' });
    expect(await getString('app.latest_version')).toBe('1.0.1275');
  });

  it('leaves everything alone when there is no summary (Windows install, fresh host)', async () => {
    await setStoredVersion('1.0.1270');
    const result = await advertiseInstalledAppVersion({ force: true });
    expect(result).toMatchObject({ changed: false, reason: 'no-summary', installed: null });
    expect(await getString('app.latest_version')).toBe('1.0.1270');
  });

  it('ignores a corrupt or half-written summary instead of advertising garbage', async () => {
    await setStoredVersion('1.0.1270');
    await fs.writeFile(path.join(dir, 'pishkan-android-latest.json'), '{"version":"1.0.1', 'utf8');
    expect(await installedApk()).toBeNull();
    let result = await advertiseInstalledAppVersion({ force: true });
    expect(result.changed).toBe(false);
    expect(await getString('app.latest_version')).toBe('1.0.1270');

    await writeSummary({ version: 'latest', versionCode: 1 });
    result = await advertiseInstalledAppVersion({ force: true });
    expect(result.changed).toBe(false);
    expect(await getString('app.latest_version')).toBe('1.0.1270');
  });

  it('fills an empty or hand-typed value from the file on disk', async () => {
    await run("UPDATE settings SET value = '' WHERE key = 'app.latest_version'");
    resetAdvertiseCache();
    await writeSummary({ version: '1.0.1275', versionCode: 1275 });
    const result = await advertiseInstalledAppVersion({ force: true });
    expect(result).toMatchObject({ changed: true, reason: 'raised' });
    expect(await getString('app.latest_version')).toBe('1.0.1275');
  });

  it('records who changed it, so a version that moved by itself is explainable', async () => {
    await setStoredVersion('1.0.1270');
    await writeSummary({ version: '1.0.1275', versionCode: 1275 });
    await advertiseInstalledAppVersion({ force: true });

    const audit = await one<any>(
      "SELECT actor_id, actor_name, before_data, after_data FROM audit_logs WHERE action = 'settings.update' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    );
    expect(audit.actor_id).toBe('system:android-release-sync');
    expect(String(audit.after_data)).toContain('1.0.1275');
    expect(String(audit.before_data)).toContain('1.0.1270');
  });

  it('is visible in the admin settings view the operator actually opens', async () => {
    const admin = await adminSession();
    await writeSummary({ version: '1.0.1276', versionCode: 1276 });
    await advertiseInstalledAppVersion({ force: true });
    const res = await request(await app()).get('/api/settings/admin').set('Cookie', admin.cookie).expect(200);
    const row = res.body.data.settings.find((item: any) => item.key === 'app.latest_version');
    expect(row.value).toBe('1.0.1276');
  });
});

describe('the app is handed a resumable, verifiable download', () => {
  const SHA = 'a'.repeat(64);

  it('prefers the immutable version-named URL and publishes hash + size', async () => {
    await setStoredVersion('1.0.1270');
    await writeSummary({
      version: '1.0.1275',
      versionCode: 1275,
      apkSha256: SHA,
      sizeBytes: 31_457_280,
      downloadPath: '/downloads/pishkan-android-1.0.1275.apk',
    });

    const config = await request(await app()).get('/api/app/config').expect(200);
    expect(config.body.data.version.latest).toBe('1.0.1275');
    // A versioned name can never be replaced mid-transfer, so a paused download
    // resumes onto exactly the bytes it already holds.
    expect(config.body.data.version.updateUrl).toBe('/downloads/pishkan-android-1.0.1275.apk');
    expect(config.body.data.version.apkSha256).toBe(SHA);
    expect(config.body.data.version.apkSizeBytes).toBe(31_457_280);
  });

  it('never turns the summary into a link to somewhere else', async () => {
    await writeSummary({
      version: '1.0.1275',
      versionCode: 1275,
      downloadPath: 'https://evil.example/app.apk',
      apkSha256: 'not-a-hash',
      sizeBytes: -5,
    });
    const config = await request(await app()).get('/api/app/config').expect(200);
    expect(config.body.data.version.updateUrl).toBe('/downloads/pishkan-android-latest.apk');
    expect(config.body.data.version.apkSha256).toBeNull();
    expect(config.body.data.version.apkSizeBytes).toBeNull();
  });

  it('publishes the versioned copy and prunes older ones (downloader)', async () => {
    // The Python downloader is the only writer of this directory; exercise its
    // publication rules directly so a resume never straddles two builds.
    const script = new URL('../../../scripts/lib/sync_android_release.py', import.meta.url).pathname;
    const probe = [
      'import sys, pathlib, tempfile',
      `sys.path.insert(0, ${JSON.stringify(new URL('../../../scripts/lib/', import.meta.url).pathname)})`,
      'import sync_android_release as sync',
      'd = pathlib.Path(tempfile.mkdtemp())',
      'stable = d / sync.STABLE_APK_NAME',
      'stable.write_bytes(b"apk-payload")',
      'kept = sync._publish_versioned_copy(stable, "1.0.1275")',
      'assert kept and kept.read_bytes() == b"apk-payload", "versioned copy must match"',
      'assert kept.name == "pishkan-android-1.0.1275.apk"',
      '# replacing the stable name must not disturb the versioned bytes',
      'stable.write_bytes(b"apk-payload")',
      'for v in ("1.0.1276", "1.0.1277", "1.0.1278"):',
      '    (d / sync.VERSIONED_APK_TEMPLATE.format(version=v)).write_bytes(b"x")',
      'sync._publish_versioned_copy(stable, "1.0.1279")',
      'names = sorted(p.name for p in d.glob("pishkan-android-*.apk"))',
      'assert "pishkan-android-1.0.1275.apk" not in names, names',
      'assert "pishkan-android-1.0.1279.apk" in names, names',
      'assert "pishkan-android-latest.apk" in names, "the stable name must survive"',
      'assert len([n for n in names if n[16:17].isdigit()]) <= sync.KEEP_VERSIONED_APKS, names',
      'print("ok")',
    ].join('\n');
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(process.env.PYTHON ?? 'python3', ['-c', probe], { encoding: 'utf8' });
    expect(out.trim()).toBe('ok');
    expect(script).toContain('sync_android_release.py');
  });
});

describe('version comparison', () => {
  it('compares numerically, not as text', () => {
    expect(versionParts('1.0.1275')).toEqual([1, 0, 1275]);
    expect(versionParts('v1.0.9')).toEqual([1, 0, 9]);
    expect(versionParts('1.0')).toBeNull();
    expect(versionParts('')).toBeNull();
    // The bug a string compare would introduce: '1.0.9' > '1.0.10' as text.
    expect(isNewerVersion('1.0.10', '1.0.9')).toBe(true);
    expect(isNewerVersion('1.0.9', '1.0.10')).toBe(false);
    expect(isNewerVersion('1.0.9', '1.0.9')).toBe(false);
    expect(isNewerVersion('garbage', '1.0.9')).toBe(false);
  });

  it('reads the APK directory from the environment, defaulting to the server layout', () => {
    delete process.env.PISHKAN_ANDROID_APK_DIR;
    delete process.env.STATE_DIR;
    expect(apkDirectory()).toBe('/var/lib/pishkan/downloads');
    process.env.STATE_DIR = '/srv/pishkan-state';
    expect(apkDirectory()).toBe('/srv/pishkan-state/downloads');
    delete process.env.STATE_DIR;
  });
});
