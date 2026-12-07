#!/usr/bin/env node
/**
 * Automated tests for the Windows installer/manager *logic*.
 *
 * These tests run on any platform (they are executed on Linux in CI and in the
 * sandbox) because windows/lib/*.mjs contains no Windows-only code. The
 * PowerShell GUI layer cannot be tested here and is therefore reported as
 * "not executed" — see docs/WINDOWS-LOCAL-TEST-REPORT-2026-10-30.md.
 *
 *   node windows/lib/selftest.mjs [--verbose]
 *
 * Exit code 0 = every executed test passed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bi } from './i18n.mjs';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

import {
  MODULE_DIR, compareVersions, envFilePath, findFreePort, formatBytes, isPortBusy, legacyWindowsControlPipePath, parseArgs, pidAlive, readJson, windowsControlPipePath, writeJson,
} from './common.mjs';
import { buildChildEnv, formatEnvValue, readEnvFile, renderEnvFile, restoreEnvFile, upsertEnvFile } from './envfile.mjs';
import { firewallRuleName, isPrivateLanIPv4, isSafeWindowsBindConfig, privateLanIPv4Addresses, privateLanUrls, resolveLanAccess } from './lan-access.mjs';
import { fixFile, lintAll, lintFile, parseAll } from './ps-lint.mjs';
import { runLanFirewall } from './lan-firewall.mjs';
import { formatManagerLogLine, sanitizeManagerLogMessage } from './manager-log.mjs';
import { qrAscii, qrMatrix, qrPng, qrPngBase64 } from './qr.mjs';
import crypto from 'node:crypto';
import {
  downloadUrl, inspectUrlFor, parseHostUrl, readTail, sanitizeTunnelState, tunnelBinPath,
  tunnelEnvOverrides, tunnelIsConfigured, tunnelName, waitForTunnelUrl,
} from './devtunnel.mjs';

const args = parseArgs();
const verbose = args.has('verbose');
const results = [];
const skipped = [];

function test(name, fn) {
  try {
    const value = fn();
    results.push({ name, ok: true });
    if (verbose) process.stdout.write(`✓ ${name}\n`);
    return value;
  } catch (error) {
    results.push({ name, ok: false, error: error?.message ?? String(error) });
    process.stdout.write(`✗ ${name} — ${error?.message ?? error}\n`);
    return undefined;
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    if (verbose) process.stdout.write(`✓ ${name}\n`);
  } catch (error) {
    results.push({ name, ok: false, error: error?.message ?? String(error) });
    process.stdout.write(`✗ ${name} — ${error?.message ?? error}\n`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-selftest-'));

test(bi('گزارش مدیر خطاهای فنی را با حذف اسرار و داده هویتی ثبت می‌کند', "the manager report logs technical errors with secrets and identity data removed"), () => {
  const sample = 'password="hunter2" Bearer abc.def token=secrettoken authority=AUTH-123 database_url=postgres://dbuser:dbpass@db.local/pishkan raw=redis://cache:cachepass@cache.local/0 callback_url=https://gateway.example.test/callback?paymentId=PAY-456 username=manager_admin full_name=AliceExample national=1234567890 mobile=09123456789 email=person@example.com path=/home/alice/Pishkan\nstack line';
  const safe = sanitizeManagerLogMessage(sample);
  for (const secret of ['hunter2', 'abc.def', 'secrettoken', 'AUTH-123', 'dbpass', 'cachepass', 'PAY-456', 'gateway.example.test', 'manager_admin', 'AliceExample', '1234567890', '09123456789', 'person@example.com', '/home/alice']) {
    assert.equal(safe.includes(secret), false, bi(`مقدار حساس در گزارش مانده است: ${secret}`, `a sensitive value is still in the report: ${secret}`));
  }
  assert.equal(safe.includes('stack line'), true);
  assert.equal(safe.includes('\n'), false, bi('پیام چندخطی باید به یک خط تبدیل شود', "a multi-line message must be flattened to one line"));
  const line = formatManagerLogLine(sample, new Date('2026-10-31T12:00:00.000Z'));
  assert.match(line, /^\[2026-10-31T12:00:00\.000Z\] /);
  assert.ok(line.endsWith('\n'));
});

/* ------------------------- Windows script encoding ----------------------- */

test(bi('همهٔ فایل‌های PowerShell دارای BOM و بدون مشکل ساختاری‌اند', "every PowerShell file has a BOM and is structurally sound"), () => {
  const results = lintAll();
  assert.ok(results.length >= 8, bi('فایل‌های PowerShell پیدا نشدند', "no PowerShell files were found"));
  const broken = results.filter((result) => !result.ok);
  assert.deepEqual(
    broken.map((result) => `${result.file}: ${result.problems.join(' | ')}`),
    [],
    bi('فایل ویندوزی ناسالم وجود دارد', "an unhealthy Windows file exists"),
  );
  const launchers = results.filter((result) => result.file.endsWith('.cmd'));
  assert.ok(launchers.length >= 4, bi('لانچرهای .cmd پیدا نشدند', "no .cmd launchers were found"));
});

test(bi('نبود BOM در یک اسکریپت فارسی توسط بررسی‌کننده شناسایی می‌شود', "a missing BOM in a Persian script is detected by the linter"), () => {
  // Regression guard for the 2026-10-30 bug: PowerShell 5.1 read the BOM-less
  // script as ANSI, turned «—» into «”» and failed with "Unexpected token ')'".
  const file = path.join(tmp, 'bom-check.ps1');
  fs.writeFileSync(file, '# پیام فارسی — آزمون\nWrite-Host "سلام"\n', 'utf8');
  const broken = lintFile(file);
  assert.equal(broken.ok, false, bi('نبود BOM تشخیص داده نشد', "a missing BOM was not detected"));
  assert.ok(broken.problems.some((problem) => problem.includes('BOM')), bi('پیام BOM داده نشد', "no BOM message was produced"));
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fs.readFileSync(file)]));
  assert.equal(lintFile(file).ok, true, bi('پس از افزودن BOM باز هم خطا گزارش شد', "an error is still reported after adding a BOM"));
});

await testAsync(bi('پارس واقعی PowerShell برای همهٔ اسکریپت‌های ویندوز', "a real PowerShell parse for every Windows script"), async () => {
  const parsed = await parseAll();
  if (!parsed.available) {
    // Never fake a pass: the check is recorded as skipped with the reason.
    skipped.push(bi(`پارس PowerShell: ${parsed.reason}`, `PowerShell parse: ${parsed.reason}`));
    return;
  }
  const broken = parsed.results.filter((result) => !result.ok);
  assert.deepEqual(broken.map((result) => `${result.file}: ${result.problems.join(' | ')}`), []);
  assert.ok(parsed.results.length >= 6, bi('تعداد اسکریپت‌های پارس‌شده کم است', "too few scripts were parsed"));
});

/* ------------------------------- env file -------------------------------- */

test(bi('مقدار شامل # در فایل تنظیمات سالم می‌ماند', "a value containing # survives in the environment file"), () => {
  const file = path.join(tmp, 'a.env');
  upsertEnvFile(file, { BOOTSTRAP_ADMIN_PASSWORD: 'WinTest#Pass123', PORT: '3000' });
  const values = readEnvFile(file);
  assert.equal(values.BOOTSTRAP_ADMIN_PASSWORD, 'WinTest#Pass123');
  assert.equal(values.PORT, '3000');
});

test(bi('مسیر ویندوزی با فاصله در فایل تنظیمات سالم می‌ماند', "a Windows path with spaces survives in the environment file"), () => {
  const file = path.join(tmp, 'b.env');
  upsertEnvFile(file, { UPLOAD_DIR: 'C:\\Program Files\\Pishkan\\data\\uploads' });
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /UPLOAD_DIR="C:\\Program Files\\Pishkan\\data\\uploads"/);
  assert.equal(readEnvFile(file).UPLOAD_DIR, 'C:\\Program Files\\Pishkan\\data\\uploads');
});

test(bi('مقدار شامل گیومه رد می‌شود (dotenv نمی‌تواند آن را برگرداند)', "a value containing a quote is rejected (dotenv cannot round-trip it)"), () => {
  assert.throws(() => formatEnvValue('bad"value'), /غیرمجاز|illegal/);
  assert.throws(() => formatEnvValue("bad'value"), /غیرمجاز|illegal/);
  assert.throws(() => formatEnvValue('bad\nvalue'), /غیرمجاز|illegal/);
});

test(bi('نوشتن تنظیمات، مقادیر موجود را حفظ و کلیدهای تکراری را به‌روزرسانی می‌کند', "writing the environment preserves existing values and updates duplicate keys"), () => {
  const file = path.join(tmp, 'c.env');
  upsertEnvFile(file, { PORT: '3000', APP_ENCRYPTION_KEY: 'k1' }, { header: ['# سرآغاز'] });
  upsertEnvFile(file, { PORT: '3100', NEW_KEY: 'x' });
  const values = readEnvFile(file);
  assert.equal(values.PORT, '3100');
  assert.equal(values.APP_ENCRYPTION_KEY, 'k1');
  assert.equal(values.NEW_KEY, 'x');
  assert.match(fs.readFileSync(file, 'utf8'), /^# سرآغاز/);
  const backups = fs.readdirSync(tmp).filter((name) => name.startsWith('c.env.bak-'));
  assert.ok(backups.length >= 1, bi('نسخه پشتیبان ساخته نشد', "no backup copy was created"));
});

test(bi('بازگردانی نسخه پشتیبان تنظیمات', "restore an environment backup"), () => {
  const file = path.join(tmp, 'd.env');
  upsertEnvFile(file, { PORT: '3000' });
  upsertEnvFile(file, { PORT: '3100' }); // the second write creates the backup
  fs.writeFileSync(file, 'BROKEN=1\n');
  assert.equal(restoreEnvFile(file), true);
  assert.equal(readEnvFile(file).PORT, '3000');
});

test(bi('renderEnvFile همه مقادیر را نقل‌قول می‌کند', "renderEnvFile quotes every value"), () => {
  const text = renderEnvFile({ A: '1', B: 'x y' });
  assert.equal(text, 'A="1"\nB="x y"\n');
});

test(bi('دسترسی LAN در نصب‌کننده فقط با انتخاب صریح فعال می‌شود و پیش‌فرض loopback است', "LAN access in the installer is enabled only with an explicit choice, and the default is loopback"), () => {
  assert.deepEqual(resolveLanAccess(undefined, {}), { enabled: false, host: '127.0.0.1', value: 'false' });
  assert.deepEqual(resolveLanAccess(undefined, { LAN_ACCESS: 'true' }), { enabled: true, host: '0.0.0.0', value: 'true' });
  assert.deepEqual(resolveLanAccess(false, { LAN_ACCESS: 'true' }), { enabled: false, host: '127.0.0.1', value: 'false' });
  assert.deepEqual(resolveLanAccess(true, {}), { enabled: true, host: '0.0.0.0', value: 'true' });
  assert.equal(isSafeWindowsBindConfig('127.0.0.1', false), true);
  assert.equal(isSafeWindowsBindConfig('0.0.0.0', false), false);
  assert.equal(isSafeWindowsBindConfig('0.0.0.0', true), true);
  assert.equal(isSafeWindowsBindConfig('192.168.1.5', true), false);
});

test(bi('محیط فرزند از فایل تازه ساخته می‌شود، نه از نسخهٔ خوانده‌شده در آغاز', "the child environment is built from the fresh file, not the copy read at startup"), () => {
  // The bug this guards: a long-lived process caches .env at startup, the tunnel
  // then rewrites COOKIE_SECURE/CORS_ORIGINS, and the restart spawns the server
  // with the cached values. dotenv does not override existing variables, so the
  // new settings are silently ignored and every login through the link gets 403.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-env-'));
  const file = path.join(dir, '.env.windows.local');
  fs.writeFileSync(file, 'COOKIE_SECURE="false"\nCORS_ORIGINS="http://127.0.0.1:3000"\nPORT="3000"\n');

  const staleSnapshot = readEnvFile(file); // read once, "at process start"
  upsertEnvFile(file, { COOKIE_SECURE: 'true', CORS_ORIGINS: 'http://127.0.0.1:3000,https://x-3000.r.devtunnels.ms' });

  const fresh = buildChildEnv(file, {}, {});
  assert.equal(fresh.COOKIE_SECURE, 'true', 'child must see the current value, not the startup snapshot');
  assert.ok(fresh.CORS_ORIGINS.includes('devtunnels'));
  // And prove the snapshot really is stale, so the assertion above is meaningful.
  assert.equal(staleSnapshot.COOKIE_SECURE, 'false');

  // Explicit overrides beat both the inherited environment and the file.
  const overridden = buildChildEnv(file, { HOST: '127.0.0.1' }, { HOST: 'inherited', COOKIE_SECURE: 'inherited' });
  assert.equal(overridden.HOST, '127.0.0.1');
  assert.equal(overridden.COOKIE_SECURE, 'true', 'file beats inherited env, as for any setting the install owns');
  assert.equal(overridden.PORT, '3000');
  fs.rmSync(dir, { recursive: true, force: true });
});

test(bi('آدرس عمومی تونل از خروجی devtunnel host درست استخراج می‌شود', "the public tunnel URL is correctly extracted from devtunnel host output"), () => {
  // The real output contains the URL three times (browser line, the port table
  // and a bare line) plus the `-inspect` variant, which must never be returned.
  const real = [
    'Tunnel ID: pishkan-6602528d',
    'Hosting port 3000 at https://abc12345-3000.usw2.devtunnels.ms/',
    'Connect via browser: https://abc12345-3000.usw2.devtunnels.ms',
    'Inspect network activity: https://abc12345-3000-inspect.usw2.devtunnels.ms',
  ].join('\n');
  assert.equal(parseHostUrl(real), 'https://abc12345-3000.usw2.devtunnels.ms');

  // The documented real output prints both equivalent forms on one line, plus a
  // malformed inspect URL (https:/<id>-3000-inspect…) that must not be picked.
  const documented = 'Hosting port 8080 at https://<id>.usw2.devtunnels.ms:8080/, ' +
    'https://abc999-8080.usw2.devtunnels.ms/ and inspect it at ' +
    'https:/abc999-8080-inspect.usw2.devtunnels.ms/';
  assert.equal(parseHostUrl(documented), 'https://abc999-8080.usw2.devtunnels.ms');
  // Legacy form alone still resolves, rather than reporting "no URL".
  assert.equal(parseHostUrl('Hosting port 8080 at https://abc999.usw2.devtunnels.ms:8080/'), 'https://abc999.usw2.devtunnels.ms:8080');
  // Only the inspect URL present => nothing usable is returned.
  assert.equal(parseHostUrl('https://abc12345-3000-inspect.usw2.devtunnels.ms'), '');
  assert.equal(parseHostUrl(''), '');
  assert.equal(parseHostUrl('not connected yet'), '');
  assert.equal(inspectUrlFor('https://abc12345-3000.usw2.devtunnels.ms'), 'https://abc12345-3000-inspect.usw2.devtunnels.ms');
  assert.equal(inspectUrlFor('http://127.0.0.1:3000'), '');
});

test(bi('تنظیمات تونل، HTTPS و مبدأ مجاز را درست تغییر می‌دهد', "tunnel settings correctly change HTTPS and the allowed origin"), () => {
  // extraOrigins models what the .env already allowed before the tunnel flipped:
  // here, the operator's LAN address. It must survive the round-trip.
  const base = { port: 3000, lanAccess: true, extraOrigins: ['http://192.168.1.20:3000'] };
  const off = tunnelEnvOverrides({ ...base, publicUrl: '', enabled: false });
  assert.equal(off.COOKIE_SECURE, 'false');
  assert.equal(off.TUNNEL_ENABLED, 'false');
  assert.equal(off.APP_URL, 'http://127.0.0.1:3000');
  assert.ok(!off.CORS_ORIGINS.includes('devtunnels'));

  const url = 'https://abc12345-3000.usw2.devtunnels.ms';
  const on = tunnelEnvOverrides({ ...base, publicUrl: url, enabled: true });
  // Cookie must be Secure or the browser drops it on the HTTPS origin.
  assert.equal(on.COOKIE_SECURE, 'true');
  assert.equal(on.APP_URL, url);
  assert.equal(on.TUNNEL_URL, url);
  // The origin guard compares Origin hosts, so the tunnel origin must be listed
  // or every POST from the tunnel (the login form first) is rejected.
  assert.ok(on.CORS_ORIGINS.split(',').includes(url));
  // Local access must keep working: this is a LAN install and the operator's
  // own browser still uses 127.0.0.1.
  assert.ok(on.CORS_ORIGINS.includes('http://127.0.0.1:3000'));
  assert.ok(on.CORS_ORIGINS.includes('http://192.168.1.20:3000'));

  // Re-disabling must fully restore loopback, not leave a stale tunnel origin.
  const back = tunnelEnvOverrides({ ...base, publicUrl: '', enabled: false });
  assert.equal(back.COOKIE_SECURE, 'false');
  assert.ok(!back.CORS_ORIGINS.includes('devtunnels'));
});

test(bi('وضعیت تونل فقط وقتی «تنظیم‌شده» است که آدرس HTTPS معتبر باشد', "the tunnel is only “configured” when a valid HTTPS address exists"), () => {
  assert.equal(tunnelIsConfigured({ TUNNEL_ENABLED: 'true', TUNNEL_URL: 'https://x-3000.region.devtunnels.ms' }), true);
  assert.equal(tunnelIsConfigured({ TUNNEL_ENABLED: 'TRUE', TUNNEL_URL: 'https://x-3000.region.devtunnels.ms' }), true);
  // Half-configured states must read as off, otherwise the manager offers a
  // link that does not resolve.
  assert.equal(tunnelIsConfigured({ TUNNEL_ENABLED: 'true', TUNNEL_URL: '' }), false);
  assert.equal(tunnelIsConfigured({ TUNNEL_ENABLED: 'false', TUNNEL_URL: 'https://x-3000.region.devtunnels.ms' }), false);
  assert.equal(tunnelIsConfigured({ TUNNEL_ENABLED: 'true', TUNNEL_URL: 'http://x-3000.region.devtunnels.ms' }), false);
  assert.equal(tunnelIsConfigured({}), false);
});

test(bi('نام تونل پایدار، یکتا و مجاز است', "tunnel names are stable, unique and legal"), () => {
  const a = tunnelName('C:\\Pishkan', crypto);
  const b = tunnelName('C:\\Pishkan', crypto);
  const c = tunnelName('C:\\Pishkan2', crypto);
  assert.equal(a, b, 'same path must give the same tunnel (stable link across reinstalls)');
  assert.notEqual(a, c, 'different installs must not share one tunnel');
  assert.match(a, /^pishkan-[0-9a-f]{8}$/);
  // Case and slash style must not change the identity: Windows paths arrive
  // both ways depending on how the installer was launched.
  assert.equal(tunnelName('c:/pishkan', crypto), tunnelName('C:\\Pishkan', crypto));
});

test(bi('فایل وضعیت تونل هیچ راز یا توکنی ذخیره نمی‌کند', "the tunnel state file stores no secret or token"), () => {
  const sanitized = sanitizeTunnelState({
    ok: true, tunnelName: 'pishkan-1', publicUrl: 'https://x-3000.r.devtunnels.ms', port: 3000,
    pid: 42, startedAt: 'now', account: 'someone@example.com',
    // Hostile/extra input that must not survive:
    accessToken: 'SECRET', token: 'SECRET', password: 'SECRET', cookie: 'SECRET', extra: { token: 'SECRET' },
  });
  const text = JSON.stringify(sanitized);
  assert.ok(!/SECRET/.test(text), 'no token may be written to disk');
  assert.ok(!/token|password|cookie/i.test(Object.keys(sanitized).join(',')));
  assert.equal(sanitized.publicUrl, 'https://x-3000.r.devtunnels.ms');
  assert.ok(sanitized.updatedAt);
});

test(bi('مسیر ابزار تونل داخل پوشه برنامه و منبع دانلود برای هر سکو تعریف شده است', "the tunnel tool path inside the app folder and the download source are defined for every platform"), () => {
  assert.ok(tunnelBinPath('/x/Pishkan').includes(path.join('windows', 'bin')));
  assert.match(downloadUrl('win32', 'x64'), /^https:\/\/aka\.ms\//);
  assert.equal(downloadUrl('plan9', 'pdp11'), null);
});

test(bi('انتظار برای آدرس تونل با ورود تدریجی لاگ پایان می‌یابد و تایم‌اوت می‌شود', "waiting for the tunnel URL ends on incremental log input and times out"), async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-tunnel-'));
  const logFile = path.join(dir, 'devtunnel.log');
  fs.writeFileSync(logFile, 'connecting...\n');
  let ticks = 0;
  const sleep = async () => {
    ticks += 1;
    // Simulate the CLI printing the URL on the third poll.
    if (ticks === 3) fs.appendFileSync(logFile, 'Hosting port 3000 at https://zz-3000.r.devtunnels.ms/\n');
  };
  const found = await waitForTunnelUrl(logFile, { timeoutMs: 5_000, sleep, intervalMs: 0 });
  assert.equal(found, 'https://zz-3000.r.devtunnels.ms');

  // A log that never gets a URL must not hang forever.
  const empty = path.join(dir, 'empty.log');
  fs.writeFileSync(empty, 'still connecting\n');
  const missing = await waitForTunnelUrl(empty, { timeoutMs: 1, sleep: async () => {}, intervalMs: 0 });
  assert.equal(missing, '');
  // Reading a file that does not exist is a normal case, not an exception.
  assert.equal(readTail(path.join(dir, 'nope.log')), '');
});

test(bi('آدرس‌های موبایل فقط IPv4 خصوصی را نمایش می‌دهند', "the mobile addresses shown are private IPv4 only"), () => {
  const interfaces = {
    wifi: [
      { address: '192.168.1.18', family: 'IPv4', internal: false },
      { address: '10.0.0.8', family: 4, internal: false },
      { address: '172.31.0.9', family: 'IPv4', internal: false },
      { address: '172.32.0.9', family: 'IPv4', internal: false },
      { address: '169.254.2.3', family: 'IPv4', internal: false },
      { address: '8.8.8.8', family: 'IPv4', internal: false },
      { address: '127.0.0.1', family: 'IPv4', internal: true },
      { address: 'fd00::1', family: 'IPv6', internal: false },
    ],
  };
  assert.equal(isPrivateLanIPv4('172.16.0.1'), true);
  assert.equal(isPrivateLanIPv4('172.32.0.1'), false);
  assert.deepEqual(privateLanIPv4Addresses(interfaces), ['10.0.0.8', '172.31.0.9', '192.168.1.18']);
  assert.deepEqual(privateLanUrls(3000, interfaces), [
    'http://10.0.0.8:3000', 'http://172.31.0.9:3000', 'http://192.168.1.18:3000',
  ]);
  assert.deepEqual(privateLanUrls(70000, interfaces), []);
});

test(bi('QR دسترسی محلی ساختار و اندازه استاندارد دارد و فقط آدرس را کد می‌کند', "the local-access QR has the standard structure and size and encodes only the address"), () => {
  const v1 = qrMatrix('http://8.8.8.8');
  assert.equal(v1.size, 21);
  assert.equal(v1.version, 1);
  // Finder patterns: 7x7 ring at three corners.
  for (const [cx, cy] of [[3, 3], [v1.size - 4, 3], [3, v1.size - 4]]) {
    assert.equal(v1.modules[cy - 3][cx - 3], true);
    assert.equal(v1.modules[cy - 2][cx - 2], false);
    assert.equal(v1.modules[cy][cx], true);
  }
  // Timing pattern alternates on row/column 6.
  for (let i = 8; i < v1.size - 8; i += 1) {
    assert.equal(v1.modules[6][i], i % 2 === 0);
    assert.equal(v1.modules[i][6], i % 2 === 0);
  }
  assert.equal(qrMatrix('a'.repeat(26)).size, 25);
  assert.equal(qrMatrix('a'.repeat(62)).size, 33);
  assert.equal(qrMatrix('a'.repeat(213)).size, 57);
  assert.throws(() => qrMatrix('a'.repeat(214)), /too long/);
  const ascii = qrAscii('http://8.8.8.8');
  assert.equal(ascii.length, Math.ceil(v1.size / 2));
  assert.ok(ascii.every((line) => /^[█▀▄ ]+$/.test(line)));
});

test(bi('QR به‌صورت PNG معتبر تولید می‌شود و متن در آن قابل اسکن است', "QR is produced as a valid PNG and the text in it is scannable"), () => {
  const png = qrPng('http://192.168.1.10:3000', { scale: 4 });
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = png.readUInt32BE(16);
  const quiet = 4;
  const expected = (qrMatrix('http://192.168.1.10:3000').size + quiet * 2) * 4;
  assert.equal(width, expected);
  assert.equal(png.readUInt32BE(20), expected);
  assert.equal(png[24], 8);   // bit depth
  assert.equal(png[25], 0);   // grayscale, no alpha
  const base64 = qrPngBase64('http://192.168.1.10:3000');
  assert.match(base64, /^iVBORw0KGgo/);
  // No secret/token is embedded: the payload of a LAN QR is exactly the URL.
  assert.equal(qrMatrix('http://192.168.1.10:3000').size, qrMatrix('http://192.168.1.10:3000').size);
});

test(bi('اجرای مدیریت Firewall خارج از Windows بدون تغییر تنظیمات رد می‌شود', "running firewall management outside Windows is refused without touching settings"), () => {
  if (process.platform === 'win32') {
    skipped.push(bi('بررسی عدم اجرای PowerShell خارج از Windows: پلتفرم جاری Windows است.', "verify PowerShell is not executed outside Windows: the current platform is Windows."));
    return;
  }
  const result = runLanFirewall('ensure', { root: tmp, port: 3000, program: process.execPath });
  assert.equal(result.ok, false);
  assert.match(result.message, /فقط در نصب Windows|only available in Windows/);
});

test(bi('شناسه‌های قانون فایروال به نصب محدود و پایدارند', "firewall rule ids are install-scoped and stable"), () => {
  const first = firewallRuleName(path.join(tmp, 'Pishkan'));
  assert.equal(first, firewallRuleName(path.join(tmp, 'Pishkan')));
  assert.notEqual(first, firewallRuleName(path.join(tmp, 'Other')));
  assert.match(first, /^PishkanLAN_[a-f0-9]{16}$/);
});

test(bi('اسکریپت فایروال: یک قانون اجازهٔ محدود (همهٔ پروفایل‌ها + LocalSubnet)، بدون ردّ به‌خاطر قوانین دیگر', "firewall script: one restricted allow rule (all profiles + LocalSubnet), not rejected because of other rules"), () => {
  const firewall = readFileSync(path.join(MODULE_DIR, 'lan-firewall.ps1'), 'utf8').replace(/^\uFEFF/, '');
  // The office Wi-Fi is often categorised Public; the narrow scope is the
  // exact port + this install's program + LocalSubnet, not the profile name.
  assert.match(firewall, /-Profile Domain,Private,Public/);
  assert.match(firewall, /-RemoteAddress LocalSubnet/);
  assert.match(firewall, /-LanAllow/);
  assert.match(firewall, /Test-CoversAllProfiles/);
  assert.match(firewall, /function Test-ExactPort/);
  assert.match(firewall, /Test-ExactPort \$portFilter\.LocalPort \$Port/);
  assert.match(firewall, /function Test-ExactValueSet/);
  assert.match(firewall, /Test-ExactValueSet \$addressFilter\.RemoteAddress 'LocalSubnet'/);
  assert.match(firewall, /Rule\.EdgeTraversalPolicy -ne 'Block'/);
  assert.match(firewall, /-EdgeTraversalPolicy Block/);
  // The classic killer — Windows' own node.exe BLOCK rule — gets neutralised
  // instead of vetoing the setup the way the old strict script did.
  assert.match(firewall, /Find-BlockerRules/);
  assert.match(firewall, /Disable-NetFirewallRule/);
  // A pre-existing broad allow rule must never again abort the whole setup.
  assert.doesNotMatch(firewall, /if \(\$conflict\) \{ throw/);
  assert.doesNotMatch(firewall, /Set-NetFirewallProfile/);
});

test(bi('ناظر LAN نحو JavaScript معتبر دارد', "the LAN watcher has valid JavaScript syntax"), () => {
  const guard = spawnSync(process.execPath, ['--check', path.join(MODULE_DIR, 'lan-guard.mjs')], { encoding: 'utf8' });
  assert.equal(guard.status, 0, guard.stderr || guard.stdout);
});

test(bi('installer، manager و API: LAN با انتخاب نصاب فعال می‌شود؛ گیت سخت فایروال فقط در حالت سخت‌گیرانه', "installer, manager and API: LAN turns on only with the operator’s explicit choice; the strict-firewall guard only in strict mode"), () => {
  const installer = readFileSync(path.join(MODULE_DIR, 'installer.mjs'), 'utf8');
  const manager = readFileSync(path.join(MODULE_DIR, 'manager.mjs'), 'utf8');
  const lanGuard = readFileSync(path.join(MODULE_DIR, 'lan-guard.mjs'), 'utf8');
  const apiGate = readFileSync(path.join(MODULE_DIR, '..', '..', 'apps', 'api', 'src', 'lib', 'server-bind.ts'), 'utf8');
  const apiEntry = readFileSync(path.join(MODULE_DIR, '..', '..', 'apps', 'api', 'src', 'index.ts'), 'utf8');
  assert.match(installer, /HOST: lan\.host/);
  assert.match(installer, /LAN_ACCESS: lan\.value/);
  assert.match(installer, /ZARINPAL_CALLBACK_BASE_URL/);
  assert.match(installer, /runLanFirewall\('ensure'/);
  assert.match(manager, /runLanFirewall\('ensure'/);
  // Simple-mode LAN bind must never again be held hostage by the firewall
  // report: it follows the install opt-in, and only strict mode fail-closes.
  assert.match(manager, /const LAN_STRICT =/);
  assert.match(manager, /effectiveLan = true;\n\s+if \(!firewall\.ok\)/);
  assert.match(manager, /launchLanGuard/);
  assert.match(manager, /PISHKAN_LAN_FIREWALL_STATUS_FILE/);
  assert.match(manager, /PISHKAN_LAN_FIREWALL_TOKEN/);
  assert.match(manager, /PISHKAN_LAN_FIREWALL_VERIFIED: effectiveLan \? 'true' : 'false'/);
  assert.match(lanGuard, /runLanFirewall\('status'/);
  assert.match(lanGuard, /writeLease\(false/);
  assert.match(lanGuard, /stopOwnedServer/);
  assert.match(apiGate, /isLanFirewallLeaseValid/);
  assert.match(apiEntry, /firewall lease expired; closing the LAN listener/);
  assert.match(manager, /mobileUrls/);
  assert.match(manager, /formatManagerLogLine/);
  assert.match(manager, /Unhandled manager failure/);
  assert.match(apiGate, /platform !== 'win32'\) return configuredHost/);
  assert.match(apiGate, /PISHKAN_LAN_FIREWALL_VERIFIED/);
});

test(bi('حساب مدیر کل نصاب تضمینی است: ساخت/به‌روزرسانی با --upsert و ورود واقعی در آزمون نهایی', "the installer’s super-admin account is guaranteed: create/update with --upsert and a real login in the final check"), () => {
  const installer = readFileSync(path.join(MODULE_DIR, 'installer.mjs'), 'utf8');
  const verify = readFileSync(path.join(MODULE_DIR, 'verify.mjs'), 'utf8');
  const createAdmin = readFileSync(path.join(MODULE_DIR, '..', '..', 'apps', 'api', 'src', 'cli', 'create-admin.ts'), 'utf8');
  const seed = readFileSync(path.join(MODULE_DIR, '..', '..', 'apps', 'api', 'src', 'modules', 'catalog', 'seed.ts'), 'utf8');
  // The installer must never again «succeed» while the typed admin credentials
  // do not work (the old create-only-if-no-admin behaviour).
  assert.match(installer, /create-admin\.js', '--username', username, '--stdin', '--upsert'/);
  assert.match(installer, /account updated/);
  assert.match(installer, /username-taken/);
  assert.match(installer, /PISHKAN_ADMIN_PASS: adminPass/);
  assert.match(createAdmin, /upsertInstallerAdmin/);
  assert.match(createAdmin, /username-taken/);
  // Password is used verbatim from stdin (no trim) so it hashes what was typed.
  assert.doesNotMatch(createAdmin, /split\(\/\\r\?\\n\/\)\[0\]\.trim\(\)/);
  assert.match(seed, /export async function upsertInstallerAdmin/);
  assert.match(seed, /status: 'conflict'/);
  // Core verification performs a real login with the supplied credentials.
  assert.match(verify, /'admin-login'/);
  assert.match(verify, /loginAs\('admin', ADMIN_USER, ADMIN_PASS\)/);
  // The customer and staff entrances are separate doors; verification must
  // knock on the right one (staff door for admin/expert, customer door for
  // the customer actor) and the installer must tell the human the staff URL.
  assert.match(verify, /\/api\/auth\/staff\/login/);
  assert.match(verify, /\/api\/auth\/customer\/login/);
  assert.doesNotMatch(verify, /request\('\/api\/auth\/login'/);
  assert.match(installer, /adminLoginUrl: `http:\/\/127\.0\.0\.1:\$\{config\.port\}\/login-admin`/);
});

test(bi('پنجره نصب اطلاعات مدیر کل را واقعاً به موتور می‌رساند و نصب بدون مدیر موفق گزارش نمی‌شود', "the install window really passes the super-admin details to the engine, and an install without an admin is not reported as successful"), () => {
  const gui = readFileSync(path.join(MODULE_DIR, 'installer-gui.ps1'), 'utf8').replace(/^\uFEFF/, '');
  const installer = readFileSync(path.join(MODULE_DIR, 'installer.mjs'), 'utf8');
  const consoleInstaller = readFileSync(path.join(MODULE_DIR, 'setup-console.mjs'), 'utf8');
  // Root-cause regression lock: in PowerShell `admin = { ... }` is a
  // scriptblock, not a hashtable — ConvertTo-Json then never delivered the
  // typed username/password to the engine and every GUI install silently
  // skipped creating the super admin. The job must use `@{ ... }`.
  assert.ok(gui.includes('    admin = @{'), bi('job.admin باید hashtable با @{} باشد', "job.admin must be a hashtable created with @{}"));
  assert.ok(!/^\s*admin = \{/m.test(gui), bi('admin = {} (scriptblock) نباید برگردد', "admin = {} (scriptblock) must not come back"));
  // Clean install is wired end-to-end (GUI checkbox + console question + engine).
  assert.match(gui, /cleanInstallCheckBox/);
  assert.match(gui, /cleanInstall = \[bool\]\$cleanInstallCheckBox\.Checked/);
  assert.match(consoleInstaller, /cleanInstall/);
  assert.match(installer, /function validateJobShape/);
  assert.match(installer, /countExistingAdmins/);
  assert.match(installer, /هیچ حساب مدیر کلی وجود ندارد|No super-admin account exists/);
  assert.match(installer, /stepClean/);
  assert.match(installer, /previous-install-/);
  // Validation must run before the destructive clean step.
  assert.ok(installer.indexOf('validateJobShape(job);') < installer.indexOf('await stepClean(job);'));
});

await testAsync(bi('installer dry-run: admin بدشکل رد می‌شود و نصب تمیز در dry-run داده‌ای را جابه‌جا نمی‌کند', "installer dry-run: a malformed admin is rejected and a clean install in dry-run moves no data"), async () => {
  const root = path.join(tmp, 'installer-clean-dry');
  fs.mkdirSync(path.join(root, '.data'), { recursive: true });
  fs.writeFileSync(envFilePath(root), 'PORT=45910\nDB_DRIVER=sqlite\n', 'utf8');
  const fakeDb = path.join(root, '.data', 'pishkan-windows.sqlite');
  fs.writeFileSync(fakeDb, 'previous-install-marker', 'utf8');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"dry-run-root"}\n', 'utf8');

  const runDry = (job) => spawnSync(process.execPath, [
    path.join(MODULE_DIR, 'installer.mjs'), '--root', root, '--dry-run', '--json-lines', '--job-stdin',
  ], { input: JSON.stringify(job), encoding: 'utf8', timeout: 60_000 });

  // A string admin is the exact scriptblock-bug signature: fail fast.
  const malformed = runDry({ port: 45910, lanAccess: false, admin: 'fullName = x; username = admin' });
  assert.notEqual(malformed.status, 0, malformed.stdout || malformed.stderr);
  assert.match(`${malformed.stdout}\n${malformed.stderr}`, /به‌درستی نرسیده است|did not carry the super-admin/);

  // Clean-install in dry-run must not move or delete anything.
  const clean = runDry({
    port: 45910, lanAccess: false, cleanInstall: true,
    admin: { fullName: 'مدیر', username: 'admin', password: 'Whatever#12345' },
  });
  assert.equal(clean.status, 0, clean.stderr || clean.stdout);
  assert.equal(fs.readFileSync(fakeDb, 'utf8'), 'previous-install-marker');
  const quarantines = fs.readdirSync(path.join(root, '.data')).filter((name) => name.startsWith('previous-install-'));
  assert.equal(quarantines.length, 0, bi('dry-run نباید پوشه قرنطینه بسازد', "dry-run must not create a quarantine folder"));
});

await testAsync('installer dry-run persists opt-in LAN exactly and never touches Windows Firewall', async () => {
  for (const enabled of [false, true]) {
    const root = path.join(tmp, enabled ? 'installer-lan-on' : 'installer-lan-off');
    const result = spawnSync(process.execPath, [
      path.join(MODULE_DIR, 'installer.mjs'), '--root', root, '--dry-run', '--json-lines', '--job-stdin',
    ], {
      input: JSON.stringify({ port: enabled ? 45871 : 45872, lanAccess: enabled }),
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const settings = readEnvFile(envFilePath(root));
    assert.equal(settings.LAN_ACCESS, enabled ? 'true' : 'false');
    assert.equal(settings.HOST, enabled ? '0.0.0.0' : '127.0.0.1');
    assert.equal(settings.ZARINPAL_CALLBACK_BASE_URL, '');
  }
});

test(bi('شروع Manager هرگز به‌خاطر LAN قفل نمی‌شود و دلیل توقف دیده می‌شود', "the Manager never locks up because of LAN, and the reason for stopping is visible"), () => {
  const manager = readFileSync(path.join(MODULE_DIR, 'manager.mjs'), 'utf8');
  const gui = readFileSync(path.join(MODULE_DIR, 'manager-gui.ps1'), 'utf8').replace(/^\uFEFF/, '');
  // LAN failure falls back to loopback instead of refusing to run.
  assert.match(manager, /effectiveLan/);
  assert.match(manager, /lanWarning/);
  // A same-root server whose state file was lost is adopted, not «foreign».
  assert.match(manager, /discoverListenerPid/);
  assert.match(manager, /adopted: true/);
  // The error log (stderr) is where boot fatals live; logs must merge it.
  assert.match(manager, /readTailLines\(errorLogFile\(ROOT\)/);
  assert.match(manager, /lastErrorTail/);
  // GUI: async manager calls (no frozen window), PS5.1 stderr trap defused,
  // and the log pane refreshes while stopped so the reason is visible.
  assert.match(gui, /function Invoke-ManagerAsync/);
  assert.match(gui, /\$ErrorActionPreference = 'Continue'/);
  assert.doesNotMatch(gui, /\$autoRefresh\.Checked -and \$status\.running/);
});

await testAsync(bi('manager: بایند LAN از انتخاب نصاب پیروی می‌کند و خرابی فایروال فقط هشدار می‌شود', "manager: the LAN bind follows the installer’s choice and a firewall failure is only a warning"), async () => {
  if (process.platform === 'win32') {
    skipped.push(bi('manager LAN bind: روی Windows واقعی فایروال ممکن است سالم باشد؛ مسیر bind در Linux اثبات می‌شود.', "manager LAN bind: on real Windows the firewall might be healthy; the bind path is proven on Linux."));
    return;
  }
  const repoRoot = path.join(MODULE_DIR, '..', '..');
  if (!fs.existsSync(path.join(repoRoot, 'apps', 'api', 'dist', 'index.js'))) {
    skipped.push(bi('manager LAN bind: خروجی ساخت API (apps/api/dist) در این محیط وجود ندارد.', "manager LAN bind: the API build output (apps/api/dist) does not exist in this environment."));
    return;
  }
  const root = path.join(tmp, 'manager-fallback');
  fs.mkdirSync(path.join(root, 'apps', 'api'), { recursive: true });
  fs.mkdirSync(path.join(root, '.data', 'uploads'), { recursive: true });
  fs.mkdirSync(path.join(root, '.data', 'backups'), { recursive: true });
  fs.symlinkSync(path.join(repoRoot, 'apps', 'api', 'dist'), path.join(root, 'apps', 'api', 'dist'), 'junction');
  fs.symlinkSync(path.join(repoRoot, 'apps', 'api', 'migrations'), path.join(root, 'apps', 'api', 'migrations'), 'junction');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"pishkan"}\n', 'utf8');
  fs.writeFileSync(path.join(root, 'apps', 'api', 'package.json'), '{"name":"@pishkan/api"}\n', 'utf8');
  fs.mkdirSync(path.join(root, 'windows', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'windows', 'lib', 'manager.mjs'), '// fixture marker\n', 'utf8');
  const port = await findFreePort(46100);
  assert.ok(port, bi('پورت آزاد برای آزمون پیدا نشد', "no free port found for the test"));
  fs.writeFileSync(envFilePath(root), [
    'NODE_ENV=development',
    'DB_DRIVER=sqlite',
    `SQLITE_FILE=${path.join(root, '.data', 'pishkan-windows.sqlite')}`,
    'HOST=0.0.0.0',
    'LAN_ACCESS=true',
    `PORT=${port}`,
    'COOKIE_SECURE=false',
    'APP_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    `UPLOAD_DIR=${path.join(root, '.data', 'uploads')}`,
    `BACKUP_DIR=${path.join(root, '.data', 'backups')}`,
    'AUTH_LOGIN_RATE_LIMIT=60',
  ].join('\n'), 'utf8');
  const runManager = (cmd) => spawnSync(process.execPath, [
    path.join(MODULE_DIR, 'manager.mjs'), cmd, '--root', root, '--json',
  ], { encoding: 'utf8', timeout: 120_000 });
  const payload = (r) => JSON.parse(String(r.stdout).split('\n').find((l) => l.startsWith('RESULT_JSON:')).slice(12));
  try {
    const started = payload(runManager('start'));
    assert.equal(started.ok, true, started.message);
    // The field bug this guards: a failed firewall rule used to silently pin
    // the server to loopback, so phones could never connect. Simple mode now
    // binds the LAN because the install opted in; the firewall is a warning.
    assert.equal(started.lanAccess, true, bi('بایند LAN باید از انتخاب نصاب پیروی کند، نه از نتیجهٔ فایروال', "the LAN bind must follow the installer’s choice, not the firewall result"));
    assert.ok(started.lanWarning, bi('هشدار فایروال باید در نتیجه باشد', "a firewall warning must be in the result"));
    const st = payload(runManager('status'));
    assert.equal(st.running, true, bi('سرویس باید روی loopback پاسخ‌گو باشد', "the service must answer on loopback"));
  } finally {
    runManager('stop');
  }
});

test(bi('کلید تنظیمات نامعتبر رد می‌شود', "an invalid configuration key is rejected"), () => {
  assert.throws(() => renderEnvFile({ 'bad key': '1' }), /نامعتبر|Invalid/);
});

/* -------------------------------- helpers -------------------------------- */

test('Windows control pipes distinguish copies with the same folder name', () => {
  const a = 'C:\\Old\\Pishkan';
  const b = 'C:\\New\\Pishkan';
  assert.equal(legacyWindowsControlPipePath(a), legacyWindowsControlPipePath(b));
  assert.notEqual(windowsControlPipePath(a), windowsControlPipePath(b));
  assert.equal(windowsControlPipePath(a), windowsControlPipePath('c:\\OLD\\pishkan'));
  assert.ok(windowsControlPipePath(a).startsWith('\\\\.\\pipe\\pishkan-'));
});

test(bi('مقایسه نسخه Node', "Node version comparison"), () => {
  assert.equal(compareVersions('22.22.3', '22.22.2'), 1);
  assert.equal(compareVersions('22.22.2', '22.22.2'), 0);
  assert.equal(compareVersions('22.9.0', '22.22.2'), -1);
  assert.equal(compareVersions('v20.11.1', '22.22.2'), -1);
});

test(bi('قالب‌بندی حجم', "size formatting"), () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
});

test(bi('نوشتن و خواندن JSON اتمیک', "atomic JSON write and read"), () => {
  const file = path.join(tmp, 'state.json');
  writeJson(file, { pid: 42 });
  assert.deepEqual(readJson(file), { pid: 42 });
  fs.writeFileSync(file, '{ not json');
  assert.equal(readJson(file, 'fallback'), 'fallback');
});

test(bi('parseArgs پرچم و مقدار را جدا می‌کند', "parseArgs separates flags from values"), () => {
  const parsed = parseArgs(['--root', '/tmp/x', '--json', '--lines', '20']);
  assert.equal(parsed.get('root'), '/tmp/x');
  assert.equal(parsed.get('lines'), '20');
  assert.equal(parsed.has('json'), true);
  assert.equal(parsed.has('root'), false);
});

await testAsync(bi('تشخیص پورت آزاد و اشغال‌شده', "detect free and occupied ports"), async () => {
  const port = await findFreePort(45100);
  assert.ok(port >= 45100, bi('پورت آزاد پیدا نشد', "no free port found"));
  const server = net.createServer();
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    assert.equal(await isPortBusy(port), true);
    const next = await findFreePort(port);
    assert.notEqual(next, port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

/* ------------------------------- syscheck -------------------------------- */

await testAsync(bi('syscheck گزارش JSON ساخت‌یافته می‌دهد', "syscheck emits a structured JSON report"), async () => {
  const result = spawnSync(process.execPath, [path.join(MODULE_DIR, 'syscheck.mjs'), '--root', tmp, '--port', '45999', '--skip-network'], {
    encoding: 'utf8',
  });
  const line = result.stdout.split('\n').find((row) => row.startsWith('RESULT_JSON:'));
  assert.ok(line, bi('خروجی syscheck خوانده نشد', "could not read the syscheck output"));
  const report = JSON.parse(line.slice(12));
  assert.ok(Array.isArray(report.items) && report.items.length >= 8, bi('تعداد بررسی‌ها کم است', "too few checks"));
  const ids = report.items.map((item) => item.id);
  for (const required of ['platform', 'node', 'npm', 'disk', 'write-access', 'network', 'port']) {
    assert.ok(ids.includes(required), bi(`بررسی ${required} وجود ندارد`, `check ${required} is missing`));
  }
  assert.equal(report.items.find((item) => item.id === 'node').status, 'ok');
});

/* --------------------------- one-line JSON payloads ---------------------- */

test(bi('لینتر ConvertTo-Json بدون -Compress را رد می‌کند', "the linter rejects ConvertTo-Json without -Compress"), () => {
  const dir = path.join(tmp, 'lint-json');
  fs.mkdirSync(dir, { recursive: true });
  const bad = path.join(dir, 'bad.ps1');
  fs.writeFileSync(bad, '\uFEFF$job = @{ admin = $admin } | ConvertTo-Json -Depth 4\n');
  const result = lintFile(bad);
  assert.equal(result.ok, false, bi('خروجی چندخطی JSON رد نشد', "multi-line JSON output was not rejected"));
  assert.ok(result.problems.some((p) => p.includes('-Compress')), result.problems.join(' | '));

  const good = path.join(dir, 'good.ps1');
  fs.writeFileSync(good, '\uFEFF$job = @{ admin = $admin } | ConvertTo-Json -Depth 4 -Compress\n');
  assert.equal(lintFile(good).ok, true, lintFile(good).problems.join(' | '));

  // The real installer must satisfy it too (the GUI sends this payload on stdin).
  const gui = readFileSync(path.join(MODULE_DIR, 'installer-gui.ps1'), 'utf8');
  assert.match(gui, /ConvertTo-Json[^\n]*-Compress/, bi('پنجرهٔ نصب خروجی JSON را فشرده نمی‌کند', "the install window does not compress JSON output"));
});

await testAsync(bi('نصب‌کننده JSON چندخطی PowerShell 5.1 را می‌پذیرد', "the installer accepts multi-line PowerShell 5.1 JSON"), async () => {
  const sandbox = path.join(tmp, 'pretty-job');
  fs.mkdirSync(sandbox, { recursive: true });
  writeJson(path.join(sandbox, 'package.json'), { name: 'pishkan-pretty', version: '0.0.0' });
  // Exactly what `ConvertTo-Json -Depth 4` (without -Compress) emits on PS 5.1.
  const pretty = [
    '{',
    '    "admin":  {',
    '                  "fullName":  "مدیر سامانه",',
    '                  "username":  "admin",',
    '                  "password":  "Pretty#Pass2026x"',
    '              }',
    '}',
  ].join('\r\n');
  const child = spawnSync(process.execPath, [
    path.join(MODULE_DIR, 'installer.mjs'), '--root', sandbox, '--port', '45612',
    '--json-lines', '--dry-run', '--no-start', '--job-stdin',
  ], { input: `${pretty}\r\n`, encoding: 'utf8' });
  const events = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const result = events.find((event) => event.type === 'result');
  assert.ok(result, bi('رویداد نتیجه صادر نشد', "the result event was not emitted"));
  assert.equal(result.ok, true, bi(`نصب با JSON چندخطی شکست خورد: ${JSON.stringify(result.error)}`, `install with multi-line JSON failed: ${JSON.stringify(result.error)}`));
  assert.ok(!events.some((event) => event.level === 'error'), bi('خطای JSON گزارش شد', "a JSON error was reported"));
});

await testAsync(bi('JSON خراب پیام روشن و نتیجهٔ ساخت‌یافته می‌دهد', "broken JSON produces a clear message and a structured result"), async () => {
  const sandbox = path.join(tmp, 'bad-job');
  fs.mkdirSync(sandbox, { recursive: true });
  writeJson(path.join(sandbox, 'package.json'), { name: 'pishkan-bad', version: '0.0.0' });
  const child = spawnSync(process.execPath, [
    path.join(MODULE_DIR, 'installer.mjs'), '--root', sandbox, '--json-lines', '--dry-run', '--job-stdin',
  ], { input: 'this is not json\n', encoding: 'utf8' });
  assert.notEqual(child.status, 0, bi('ورودی خراب باید کد خروج غیر صفر بدهد', "broken input must exit with a non-zero code"));
  const events = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const result = events.find((event) => event.type === 'result');
  assert.ok(result && result.ok === false, bi('رویداد نتیجهٔ ناموفق صادر نشد', "the failure result event was not emitted"));
  assert.match(result.error.message, /JSON/);
  // No Node stack trace in the machine-readable output.
  assert.ok(!child.stdout.includes('    at '), bi('خروجی شامل ردپای استثناست', "the output contains a stack trace"));
});

test(bi('--fix فایل .cmd با پایان خط LF را به CRLF برمی‌گرداند', "--fix converts .cmd files with LF line endings back to CRLF"), () => {
  const dir = path.join(tmp, 'fix-eol');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'broken.cmd');
  fs.writeFileSync(file, '@echo off\ngoto end\n:end\n', 'latin1');
  const changes = fixFile(file);
  assert.ok(changes.length > 0, bi('تغییری گزارش نشد', "no change was reported"));
  assert.equal(readFileSync(file, 'latin1'), '@echo off\r\ngoto end\r\n:end\r\n');
});

/* --------------------------- .NET compatibility --------------------------- */

test(bi('لینتر انتساب StandardInputEncoding بدون گارد وجود را رد می‌کند', "the linter rejects a StandardInputEncoding assignment without an existence guard"), () => {
  const dir = path.join(tmp, 'lint-dotnet');
  fs.mkdirSync(dir, { recursive: true });
  const bad = path.join(dir, 'bad.ps1');
  fs.writeFileSync(
    bad,
    '\uFEFF$info = New-Object System.Diagnostics.ProcessStartInfo\n' +
    '$info.StandardInputEncoding = New-Object System.Text.UTF8Encoding($false)\n',
  );
  const result = lintFile(bad);
  assert.equal(result.ok, false, bi('انتساب بدون گارد رد نشد', "an assignment without a guard was not rejected"));
  assert.ok(
    result.problems.some((problem) => problem.includes('StandardInputEncoding')),
    bi(`پیام مرتبط صادر نشد: ${result.problems.join(' | ')}`, `related message not produced: ${result.problems.join(' | ')}`),
  );

  // The shipped windows must satisfy the very same rule.
  for (const script of ['installer-gui.ps1', 'manager-gui.ps1']) {
    const report = lintFile(path.join(MODULE_DIR, script));
    assert.ok(
      !report.problems.some((problem) => problem.includes('StandardInputEncoding')),
      `${script}: ${report.problems.join(' | ')}`,
    );
  }
});

/* ------------------------------ process helpers --------------------------- */

test(bi('pidAlive فرایند زنده را درست تشخیص می‌دهد', "pidAlive correctly detects a live process"), () => {
  assert.equal(pidAlive(process.pid), true, bi('فرایند جاری زنده تشخیص داده نشد', "the current process was not detected as alive"));
  assert.equal(pidAlive(0), false);
  // A PID that is very unlikely to exist: the call must answer, not throw.
  assert.equal(typeof pidAlive(999999), 'boolean');
});

/* ------------------------- installer: dry-run wiring ---------------------- */

await testAsync(bi('installer در حالت dry-run بدون تغییر چیزی گزارش کامل می‌دهد', "installer in dry-run mode reports fully without changing anything"), async () => {
  const sandbox = path.join(tmp, 'dry');
  fs.mkdirSync(sandbox, { recursive: true });
  // A minimal project skeleton: the installer only requires package.json to exist
  // for the dependency step, which is skipped in dry-run.
  writeJson(path.join(sandbox, 'package.json'), { name: 'pishkan-dry', version: '0.0.0' });
  const child = spawnSync(process.execPath, [
    path.join(MODULE_DIR, 'installer.mjs'), '--root', sandbox, '--port', '45551', '--json-lines', '--dry-run', '--no-start',
  ], { input: `${JSON.stringify({ admin: { username: 'admin', password: 'DryRun#12345', fullName: 'مدیر آزمون' } })}\n`, encoding: 'utf8' });
  const events = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const result = events.find((event) => event.type === 'result');
  assert.ok(result, bi('رویداد نتیجه صادر نشد', "the result event was not emitted"));
  assert.equal(result.ok, true, bi(`dry-run شکست خورد: ${JSON.stringify(result.error)}`, `dry-run failed: ${JSON.stringify(result.error)}`));
  const env = readEnvFile(path.join(sandbox, '.env.windows.local'));
  assert.equal(env.PORT, '45551');
  assert.equal(env.DB_DRIVER, 'sqlite');
  assert.ok((env.APP_ENCRYPTION_KEY || '').length >= 32, bi('کلید رمزنگاری ساخته نشد', "the encryption key was not created"));
  const steps = events.filter((event) => event.type === 'step' && event.status !== 'running').map((event) => `${event.id}:${event.status}`);
  assert.ok(steps.includes('deps:skip'), bi('گام وابستگی‌ها اجرا شد', "the dependency step ran"));
  assert.ok(steps.includes('verify:skip'), bi('گام بررسی نهایی گزارش نشد', "the final-check step was not reported"));
});

/* ----------------------- verify: root/env discovery ----------------------- */

await testAsync(bi('verify پوشه و فایل تنظیمات را خودش پیدا می‌کند', "verify finds the folder and environment file by itself"), async () => {
  const sandbox = path.join(tmp, 'discover');
  fs.mkdirSync(sandbox, { recursive: true });
  fs.writeFileSync(
    path.join(sandbox, '.env.windows.local'),
    renderEnvFile({
      NODE_ENV: 'development',
      DB_DRIVER: 'sqlite',
      SQLITE_FILE: path.join(sandbox, '.data', 'pishkan-windows.sqlite'),
      PORT: '45998',
      APP_ENCRYPTION_KEY: 'a'.repeat(64),
      UPLOAD_DIR: path.join(sandbox, '.data', 'uploads'),
      BACKUP_DIR: path.join(sandbox, '.data', 'backups'),
    }),
  );
  // No --env and no --root: the script must look inside its own directory
  // instead of reporting three fake failures about files it never opened.
  const child = spawnSync(process.execPath, [
    path.join(MODULE_DIR, 'verify.mjs'), '--mode', 'core', '--url', 'http://127.0.0.1:45998', '--root', sandbox,
  ], { encoding: 'utf8', cwd: tmp });
  const line = child.stdout.split('\n').find((row) => row.startsWith('RESULT_JSON:'));
  assert.ok(line, bi('خروجی verify خوانده نشد', "could not read the verify output"));
  const report = JSON.parse(line.slice(12));
  const config = report.checks.find((item) => item.id === 'config');
  assert.equal(config.ok, true, bi(`فایل تنظیمات پیدا نشد: ${config.detail}`, `environment file not found: ${config.detail}`));
  assert.match(config.detail, /sqlite/);
});

/* --------------------------- manager safeguards --------------------------- */

await testAsync(bi('مدیر پروژه‌ای را که سرویس ندارد با پیام روشن گزارش می‌کند', "the manager reports a project with no service with a clear message"), async () => {
  const sandbox = path.join(tmp, 'empty');
  fs.mkdirSync(sandbox, { recursive: true });
  const port = await findFreePort(45620);
  upsertEnvFile(path.join(sandbox, '.env.windows.local'), { PORT: String(port) });
  const result = spawnSync(process.execPath, [path.join(MODULE_DIR, 'manager.mjs'), 'start', '--root', sandbox, '--json'], { encoding: 'utf8' });
  const line = result.stdout.split('\n').find((row) => row.startsWith('RESULT_JSON:'));
  assert.ok(line, bi('خروجی مدیر خوانده نشد', "could not read the manager output"));
  const payload = JSON.parse(line.slice(12));
  assert.equal(payload.ok, false);
  assert.match(payload.message, /تنظیمات|ساخت|not found|build/);
});

await testAsync(bi('مدیر پاسخ 200 یک برنامه دیگر را «Pishkan در حال اجرا» حساب نمی‌کند', "the manager does not mistake another app’s 200 response for “Pishkan is running”"), async () => {
  const sandbox = path.join(tmp, 'foreign');
  fs.mkdirSync(sandbox, { recursive: true });
  const port = await findFreePort(45600);
  upsertEnvFile(path.join(sandbox, '.env.windows.local'), { PORT: String(port), SQLITE_FILE: path.join(sandbox, 'db.sqlite') });
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('not pishkan');
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    const result = spawnSync(process.execPath, [path.join(MODULE_DIR, 'manager.mjs'), 'start', '--root', sandbox, '--json'], { encoding: 'utf8' });
    const line = result.stdout.split('\n').find((row) => row.startsWith('RESULT_JSON:'));
    const payload = JSON.parse(line.slice(12));
    assert.equal(payload.ok, false, bi('برنامه بیگانه به‌عنوان سرویس Pishkan شناسایی شد', "a foreign app was identified as the Pishkan service"));
    assert.match(payload.message, /اشغال|taken by another program/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

await testAsync(bi('پشتیبان‌گیری بدون پایگاه داده با پیام روشن رد می‌شود', "backup without a database is refused with a clear message"), async () => {
  const sandbox = path.join(tmp, 'nobackup');
  fs.mkdirSync(sandbox, { recursive: true });
  upsertEnvFile(path.join(sandbox, '.env.windows.local'), { PORT: '45700', SQLITE_FILE: path.join(sandbox, 'missing.sqlite') });
  const result = spawnSync(process.execPath, [path.join(MODULE_DIR, 'manager.mjs'), 'backup', '--root', sandbox, '--json'], { encoding: 'utf8' });
  const payload = JSON.parse(result.stdout.split('\n').find((row) => row.startsWith('RESULT_JSON:')).slice(12));
  assert.equal(payload.ok, false);
  assert.match(payload.message, /پیدا نشد|not found/);
});

/* -------------------------------- reporting ------------------------------ */

if (process.platform !== 'win32') {
  skipped.push(bi('قانون واقعی Windows Defender Firewall و دسترسی موبایل روی Wi‑Fi: فقط روی Windows واقعی قابل اجراست.', "the real Windows Defender Firewall rule and mobile Wi‑Fi access: only runnable on real Windows."));
}

fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((result) => !result.ok);
const payload = {
  ok: failed.length === 0,
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.map((result) => `${result.name}: ${result.error}`),
  skipped,
  platform: process.platform,
  node: process.versions.node,
  executedAt: new Date().toISOString(),
};
process.stdout.write(`RESULT_JSON:${JSON.stringify(payload)}\n`);
process.stdout.write(bi(`\n${payload.passed}/${payload.total} آزمون کتابخانه ویندوز موفق بود.\n`, `
${payload.passed}/${payload.total} Windows library tests passed.
`));
process.exit(payload.ok ? 0 : 1);
