#!/usr/bin/env node
/**
 * Pishkan — local service manager engine (used by the GUI manager window).
 *
 *   node windows/lib/manager.mjs start   --root C:\Pishkan [--json]
 *   node windows/lib/manager.mjs stop    --root C:\Pishkan
 *   node windows/lib/manager.mjs restart --root C:\Pishkan
 *   node windows/lib/manager.mjs status  --root C:\Pishkan [--json]
 *   node windows/lib/manager.mjs logs    --root C:\Pishkan [--lines 40]
 *   node windows/lib/manager.mjs backup  --root C:\Pishkan
 *   node windows/lib/manager.mjs restore --root C:\Pishkan --file <backup.sqlite>
 *   node windows/lib/manager.mjs update-check --root C:\Pishkan [--json]
 *   node windows/lib/manager.mjs update --root C:\Pishkan [--dry-run true]
 *   node windows/lib/manager.mjs open    --root C:\Pishkan (opens the browser)
 *
 * The server keeps running after this process exits (detached), so the GUI can
 * call `start` and close. Stopping is graceful: the manager connects to the
 * server's local control pipe and sends "shutdown" — the same shutdown path as
 * SIGTERM (close listener, close database, exit 0). It verifies the process
 * and control pipe owner and waits for process exit; it does not force-kill
 * a stale or unverified PID.
 *
 * Only `start`/`stop`/`restart` touch processes; `status`, `logs`, `backup` are
 * read-only. Backups use SQLite's `VACUUM INTO`, which is consistent while the
 * server keeps running.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { bi } from './i18n.mjs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import {
  backupDir, controlPipePath, dataDir, dbFile, envFilePath, errorLogFile, isPortBusy,
  isWindows, logFile, MODULE_DIR, parseArgs, readJson, sleep, stateFile, uploadDir, writeJson,
  pidAlive,
} from './common.mjs';
import { buildChildEnv, readEnvFile, upsertEnvFile } from './envfile.mjs';
import { isSafeWindowsBindConfig, privateLanUrls } from './lan-access.mjs';
import { tunnelStatus, ensureDevTunnelCli, loginInteractive, loginDeviceCode, ensureTunnel, startHosting, stopHosting } from './devtunnel-control.mjs';
import { tunnelEnvOverrides, tunnelIsConfigured, readTunnelState } from './devtunnel.mjs';
import { qrAscii, qrPngBase64 } from './qr.mjs';
import { runLanFirewall } from './lan-firewall.mjs';
import { formatManagerLogLine, sanitizeManagerLogMessage } from './manager-log.mjs';
import { listPishkanServers, stopPishkanServers } from './owned-servers.mjs';
import { checkForUpdate, runUpdate } from './update.mjs';

const args = parseArgs();
const ROOT = path.resolve(args.get('root', process.cwd()));
const JSON_MODE = args.has('json');
const command = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'status';

const env = readEnvFile(envFilePath(ROOT));
const PORT = Number(env.PORT || 3000);
const LAN_ACCESS = String(env.LAN_ACCESS ?? '').toLowerCase() === 'true';
// Strict mode (opt-in): the LAN listener exists only while the firewall rule
// is re-verified by the watchdog within a short lease (fail-closed). Simple
// mode (the default the office always wanted): bind the LAN when the install
// opted in, and treat the firewall rule as a reported best-effort helper.
const LAN_STRICT = String(env.PISHKAN_LAN_STRICT ?? process.env.PISHKAN_LAN_STRICT ?? '').trim().toLowerCase() === 'true';
const BIND_HOST = env.HOST || '127.0.0.1';
const URL_BASE = `http://127.0.0.1:${PORT}`;

function networkConfigError() {
  if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) return bi('پورت برنامه در فایل تنظیمات معتبر نیست.', "The application port in the environment file is invalid.");
  if (!isSafeWindowsBindConfig(BIND_HOST, LAN_ACCESS)) {
    return LAN_ACCESS
      ? bi('تنظیم LAN با HOST سازگار نیست؛ برای LAN باید HOST=0.0.0.0 باشد.', "LAN settings are incompatible with HOST; LAN requires HOST=0.0.0.0.")
      : bi('اتصال عمومی در فایل تنظیمات غیرفعال نیست؛ برای امنیت، HOST را روی 127.0.0.1 بگذارید یا LAN را از نصب‌کننده با فایروال محدود فعال کنید.', "Public access is not disabled in the environment file; for security set HOST=127.0.0.1 or enable LAN from the installer with a restricted firewall.");
  }
  return '';
}

function lanAddresses() {
  return LAN_ACCESS ? privateLanUrls(PORT) : [];
}

function publicAccessDetails() {
  const urls = lanAddresses();
  return urls.length ? bi(` · موبایل (همان Wi‑Fi): ${urls.join('، ')}`, ` · Mobile (same Wi‑Fi): ${urls.join(', ')}`) : bi(' · LAN فعال است ولی آدرس IPv4 خصوصی پیدا نشد؛ این رایانه به شبکهٔ محلی خصوصی وصل نیست؛ آن را به Wi‑Fi دفتر وصل کنید.', " · LAN is enabled but no private IPv4 address was found; this PC is not on a private LAN — connect it to the office Wi‑Fi.");
}
const PIPE = env.PISHKAN_CONTROL_PIPE || controlPipePath(ROOT);
const DB = env.SQLITE_FILE || dbFile(ROOT);
const MANAGER_LOG = path.join(dataDir(ROOT), 'logs', 'pishkan-manager.log');
const FIREWALL_LEASE_FILE = path.join(dataDir(ROOT), 'lan-firewall-lease.json');

function log(message) {
  const line = formatManagerLogLine(message);
  try {
    fs.mkdirSync(path.dirname(MANAGER_LOG), { recursive: true });
    fs.appendFileSync(MANAGER_LOG, line, 'utf8');
  } catch {
    console.error(`[manager] failed to persist diagnostic: ${sanitizeManagerLogMessage(message, 300)}`);
  }
}

function out(payload) {
  if (JSON_MODE) process.stdout.write(`RESULT_JSON:${JSON.stringify(payload)}\n`);
  else process.stdout.write(`${payload.message ?? JSON.stringify(payload)}\n`);
  return payload;
}

function state() {
  return readJson(stateFile(ROOT), null);
}

function firewallLeaseFresh(token) {
  const lease = readJson(FIREWALL_LEASE_FILE, null);
  if (!lease || lease.ok !== true || lease.token !== token || Number(lease.port) !== PORT) return false;
  const checkedAt = Date.parse(lease.checkedAt ?? '');
  return Number.isFinite(checkedAt) && checkedAt <= Date.now() + 2_000 && Date.now() - checkedAt <= 12_000;
}

function lanGuardHealthy(current) {
  return Boolean(current?.lanGuardPid && pidAlive(current.lanGuardPid)
    && current.firewallLeaseToken && firewallLeaseFresh(current.firewallLeaseToken));
}

function launchLanGuard(serverPid, token) {
  const script = path.join(MODULE_DIR, 'lan-guard.mjs');
  const child = spawn(process.execPath, [
    script, '--root', ROOT, '--server-pid', String(serverPid), '--port', String(PORT),
    '--token', token, '--program', process.execPath, '--pipe', PIPE,
    '--lease-file', FIREWALL_LEASE_FILE,
  ], {
    cwd: ROOT,
    env: { ...process.env },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.once('error', (error) => log(`LAN firewall watchdog failed to launch: ${sanitizeManagerLogMessage(error?.message ?? error, 300)}`));
  child.unref();
  if (!child.pid) throw new Error('LAN firewall watchdog process did not start.');
  return child.pid;
}

/**
 * "Is Pishkan running?" must not be answered by "something answers on the port":
 * any other program (or a stale proxy) could reply 200. The health payload has to
 * look like Pishkan's own health document.
 */
async function health(ms = 2500) {
  try {
    const response = await fetch(`${URL_BASE}/api/health`, { signal: AbortSignal.timeout(ms) });
    const body = await response.json().catch(() => null);
    const looksLikePishkan = Boolean(body) && (body.status === 'ok' || body.ok === true) && (body.service === 'pishkan' || 'version' in body || 'checks' in body || 'uptime' in body);
    return { up: response.ok && looksLikePishkan, body };
  } catch {
    return { up: false, body: null };
  }
}

function pingControlPipe(ms = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect(PIPE);
    let answered = false;
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(ms);
    socket.once('connect', () => socket.write('ping\n'));
    socket.on('data', (chunk) => {
      if (String(chunk).includes('pong')) {
        answered = true;
        finish(true);
      }
    });
    socket.once('timeout', () => finish(answered));
    socket.once('error', () => finish(false));
  });
}

function closeControlPipe(ms = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect(PIPE);
    let answered = false;
    socket.setTimeout(ms);
    socket.once('connect', () => socket.write('shutdown\n'));
    socket.on('data', (chunk) => {
      if (String(chunk).includes('bye')) answered = true;
    });
    socket.once('close', () => resolve(answered));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(answered);
    });
    socket.once('error', () => resolve(false));
  });
}

/* --------------------------------- start ---------------------------------- */

async function discoverListenerPid() {
  try {
    if (isWindows()) {
      const probe = spawnSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`,
      ], { encoding: 'utf8', timeout: 8_000, windowsHide: true });
      const pid = Number(String(probe.stdout ?? '').trim());
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    }
    const probe = spawnSync('sh', ['-c', `lsof -ti tcp:${PORT} -sTCP:LISTEN 2>/dev/null | head -1`], { encoding: 'utf8', timeout: 5_000 });
    const pid = Number(String(probe.stdout ?? '').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

async function start({ lanAllowed = true, lanWarning: inheritedWarning = '', recycled = false } = {}) {
  if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) {
    return out({ ok: false, port: PORT, url: URL_BASE, message: bi('پورت برنامه در فایل تنظیمات معتبر نیست.', "The application port in the environment file is invalid.") });
  }

  // Effective network mode. LAN is an add-on: it must never brick the local
  // service. Whatever the firewall state, the office app always starts —
  // loopback-only with a clear warning beats a perpetual “Manager says stopped” report.
  // Simple mode: when the install opted into LAN, the server always listens on
  // the LAN — the firewall rule is attempted and reported, but a world where
  // a silently-loopback-pinned rule is exactly the “office phone can’t connect”
  // report from the field. Strict mode keeps the old fail-closed gate.
  let effectiveLan = false;
  let lanWarning = inheritedWarning;
  let firewall = null;
  const wantsLan = LAN_ACCESS && BIND_HOST.trim().toLowerCase() === '0.0.0.0';
  if (wantsLan && lanAllowed) {
    firewall = runLanFirewall('ensure', { root: ROOT, port: PORT, program: process.execPath });
    if (LAN_STRICT) {
      if (firewall.ok) effectiveLan = true;
      else lanWarning = lanWarning || bi(`دسترسی LAN در حالت سخت‌گیرانه فعال نشد (${firewall.message})؛ سرویس فقط روی همین رایانه اجرا می‌شود.`, `LAN access was not enabled in strict mode (${firewall.message}); the service runs on this PC only.`);
    } else {
      effectiveLan = true;
      if (!firewall.ok) {
        lanWarning = lanWarning || bi(`سرویس روی شبکهٔ محلی در حال اجراست؛ اگر گوشی وصل نشد، قانون فایروال لازم است (${firewall.message}) — در Pishkan Manager دکمهٔ «📱 باز کردن فایروال برای موبایل» را بزنید.`, `The service is running on the LAN; if a phone cannot connect, a firewall rule is required (${firewall.message}) — press «📱 Open firewall for mobile» in Pishkan Manager.`);
      }
    }
  } else if (LAN_ACCESS || BIND_HOST.trim().toLowerCase() === '0.0.0.0') {
    lanWarning = lanWarning || bi('تنظیم HOST/LAN_ACCESS در فایل تنظیمات ناسازگار است؛ سرویس فقط روی همین رایانه اجرا می‌شود.', "The HOST/LAN_ACCESS settings in the environment file are incompatible; the service runs on this PC only.");
  }
  const bindHost = effectiveLan ? '0.0.0.0' : '127.0.0.1';
  const lanUrlsNow = () => (effectiveLan ? privateLanUrls(PORT) : []);
  const lanDetailsNow = () => {
    const urls = lanUrlsNow();
    return urls.length ? bi(` · موبایل (همان Wi‑Fi): ${urls.join('، ')}`, ` · Mobile (same Wi‑Fi): ${urls.join(', ')}`) : bi(' · LAN فعال است ولی آدرس IPv4 خصوصی پیدا نشد؛ این رایانه به شبکهٔ محلی خصوصی وصل نیست؛ آن را به Wi‑Fi دفتر وصل کنید.', " · LAN is enabled but no private IPv4 address was found; this PC is not on a private LAN — connect it to the office Wi‑Fi.");
  };
  if (lanWarning) log(lanWarning);
  const withLan = (payload) => ({
    ...payload,
    lanAccess: effectiveLan,
    ...(lanWarning ? { lanWarning } : {}),
    ...(firewall ? { firewall } : {}),
  });

  const current = state();
  const owned = Boolean(current?.pid) && current.root === ROOT && pidAlive(current.pid);
  const existing = await health();
  if (existing.up && owned) {
    const previousHost = current?.bindHost || (current?.lanAccess ? '0.0.0.0' : '127.0.0.1');
    const guardMissing = effectiveLan && LAN_STRICT && !lanGuardHealthy(current);
    if (previousHost !== bindHost || Boolean(current?.lanAccess) !== effectiveLan || guardMissing) {
      const stopped = await stop({ quiet: true });
      if (!stopped.ok) return out(withLan({ ok: false, port: PORT, url: URL_BASE, message: bi('پیکربندی شبکه تغییر کرده اما سرویس قبلی متوقف نشد؛ تنظیم جدید اعمال نشد.', "The network configuration changed but the previous service did not stop; the new setting was not applied.") }));
      if (!effectiveLan && current?.lanAccess) {
        const removed = runLanFirewall('remove', { root: ROOT, port: PORT, program: process.execPath });
        if (!removed.ok) log(bi(`قانون فایروال قدیمی حذف نشد؛ سرویس جدید loopback-only خواهد بود: ${removed.message}`, `The old firewall rule was not removed; the new service will be loopback-only: ${removed.message}`));
      }
      await sleep(600);
      return start({ lanAllowed, lanWarning, recycled });
    }
    return out(withLan({
      ok: true, alreadyRunning: true, port: PORT, url: URL_BASE, pid: current.pid, mobileUrls: lanUrlsNow(),
      message: bi(`Pishkan این نصب از قبل در حال اجراست: ${URL_BASE}${effectiveLan ? lanDetailsNow() : ''}${lanWarning ? ` — ${lanWarning}` : ''}`, `Pishkan is already running from this install: ${URL_BASE}${effectiveLan ? lanDetailsNow() : ''}${lanWarning ? ` — ${lanWarning}` : ''}`),
    }));
  }
  if (existing.up) {
    // Something answers on the port. If it also answers on this root's control
    // pipe, it IS this installation's server — its state file was lost (e.g. a
    // clean install quarantined it). Adopt it instead of refusing forever.
    const ours = await pingControlPipe(1_000);
    if (ours && !effectiveLan) {
      const pid = await discoverListenerPid();
      writeJson(stateFile(ROOT), {
        pid, port: PORT, startedAt: current?.startedAt ?? new Date().toISOString(), root: ROOT, log: logFile(ROOT),
        bindHost, lanAccess: false, firewallLeaseToken: null, lanGuardPid: null, adopted: true,
      });
      return out(withLan({
        ok: true, alreadyRunning: true, adopted: true, port: PORT, url: URL_BASE, pid, mobileUrls: [],
        message: bi(`Pishkan این نصب از قبل در حال اجراست: ${URL_BASE}${lanWarning ? ` — ${lanWarning}` : ''}`, `Pishkan is already running from this install: ${URL_BASE}${lanWarning ? ` — ${lanWarning}` : ''}`),
      }));
    }
    if (ours && effectiveLan && !recycled) {
      // Its firewall-lease token belongs to a previous launch; recycle it once.
      await closeControlPipe();
      await sleep(800);
      return start({ lanAllowed, lanWarning, recycled: true });
    }
    return out(withLan({
      ok: false, port: PORT, url: URL_BASE, foreignOccupied: true,
      message: bi(`پورت ${PORT} به یک سرویس دیگر (نصب دیگر Pishkan یا برنامه‌ای دیگر) تعلق دارد. آن را ببندید یا پورت این نصب را در فایل تنظیمات تغییر دهید.`, `Port ${PORT} belongs to another service (another Pishkan install or another application). Stop it, or change this install’s port in the environment file.`),
    }));
  }
  if (owned) {
    // Our recorded process is alive but not answering (hung boot, wedged):
    // stop it ourselves instead of blaming «another program» for the port.
    log(`Owned server pid=${current.pid} is alive but unhealthy; stopping it before a fresh start.`);
    const stopped = await stop({ quiet: true });
    if (!stopped.ok) return out(withLan({ ok: false, port: PORT, url: URL_BASE, message: stopped.message }));
    await sleep(400);
  }
  if (await isPortBusy(PORT)) {
    return out(withLan({
      ok: false, port: PORT, url: URL_BASE,
      message: bi(`پورت ${PORT} توسط برنامه دیگری اشغال است. پورت را در فایل تنظیمات تغییر دهید یا برنامه اشغال‌کننده را ببندید (در Task Manager فرایندهای قدیمی node.exe را هم بررسی کنید).`, `Port ${PORT} is taken by another program. Change the port in the environment file, or close the program holding it (also check for stale node.exe processes in Task Manager).`),
    }));
  }
  const apiEntry = path.join(ROOT, 'apps', 'api', 'dist', 'index.js');
  if (!fs.existsSync(apiEntry)) {
    return out(withLan({ ok: false, message: bi('خروجی ساخت API پیدا نشد (apps/api/dist). ابتدا نصب/ساخت را اجرا کنید.', "API build output not found (apps/api/dist). Run the install/build first.") }));
  }
  if (!fs.existsSync(envFilePath(ROOT))) {
    return out(withLan({ ok: false, message: bi('فایل تنظیمات محلی پیدا نشد. ابتدا نصب‌کننده را اجرا کنید.', "Local environment file not found. Run the installer first.") }));
  }

  // The live firewall lease only exists in strict mode; simple mode never
  // depends on a watchdog file to keep the office service reachable.
  const firewallLeaseToken = effectiveLan && LAN_STRICT ? crypto.randomBytes(24).toString('hex') : null;
  if (firewallLeaseToken) {
    try {
      writeJson(FIREWALL_LEASE_FILE, {
        ok: true, token: firewallLeaseToken, port: PORT, checkedAt: new Date().toISOString(),
      });
    } catch (error) {
      log(`Initial firewall lease could not be written; falling back to loopback: ${sanitizeManagerLogMessage(error?.message ?? error, 300)}`);
      return start({ lanAllowed: false, lanWarning: bi('تأیید زندهٔ فایروال ذخیره نشد؛ سرویس فقط روی همین رایانه اجرا می‌شود.', "The live firewall verification was not saved; the service runs on this PC only."), recycled });
    }
  }

  fs.mkdirSync(path.dirname(logFile(ROOT)), { recursive: true });
  const logStream = fs.openSync(logFile(ROOT), 'a');
  const errorStream = fs.openSync(errorLogFile(ROOT), 'a');
  // The env file is re-read here, at spawn time — never the `env` snapshot above,
  // which was taken when this process started. `tunnel-on` writes
  // COOKIE_SECURE/CORS_ORIGINS and then restarts *within the same process*, so a
  // cached snapshot would relaunch the server with the old values and the public
  // link would reject every login with 403. See buildChildEnv() for the detail.
  const child = spawn(process.execPath, ['--experimental-sqlite', apiEntry], {
    cwd: ROOT,
    env: buildChildEnv(envFilePath(ROOT), {
      // Explicit overrides win over the file: the manager's own view of the
      // bind host and firewall lease is authoritative for this launch.
      PISHKAN_ENV_FILE: envFilePath(ROOT),
      PISHKAN_CONTROL_PIPE: PIPE,
      PORT: String(PORT),
      HOST: bindHost,
      LAN_ACCESS: effectiveLan ? 'true' : 'false',
      PISHKAN_LAN_FIREWALL_VERIFIED: effectiveLan ? 'true' : 'false',
      PISHKAN_LAN_FIREWALL_STATUS_FILE: effectiveLan ? FIREWALL_LEASE_FILE : '',
      PISHKAN_LAN_FIREWALL_TOKEN: firewallLeaseToken ?? '',
      PISHKAN_LAN_FIREWALL_PORT: String(PORT),
    }),
    detached: true,
    stdio: ['ignore', logStream, errorStream],
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(logStream);
  fs.closeSync(errorStream);

  const startedAt = new Date().toISOString();
  const nextState = {
    pid: child.pid, port: PORT, startedAt, root: ROOT, log: logFile(ROOT),
    bindHost, lanAccess: effectiveLan,
    firewallLeaseToken, lanGuardPid: null,
  };
  writeJson(stateFile(ROOT), nextState);
  // Simple mode has no watchdog at all: the LAN listener simply follows the
  // install's LAN opt-in (a crashed guard process must never recycle the
  // office server back to loopback).
  if (effectiveLan && LAN_STRICT && firewallLeaseToken) {
    try {
      nextState.lanGuardPid = launchLanGuard(child.pid, firewallLeaseToken);
      writeJson(stateFile(ROOT), nextState);
    } catch (error) {
      fs.rmSync(FIREWALL_LEASE_FILE, { force: true });
      log(`LAN watchdog did not start; falling back to loopback: ${sanitizeManagerLogMessage(error?.message ?? error, 300)}`);
      await closeControlPipe(1_000);
      for (let attempt = 0; attempt < 12 && pidAlive(child.pid); attempt += 1) await sleep(250);
      if (pidAlive(child.pid)) forceKill(child.pid);
      fs.rmSync(stateFile(ROOT), { force: true });
      return start({ lanAllowed: false, lanWarning: bi('ناظر فایروال اجرا نشد؛ سرویس فقط روی همین رایانه اجرا می‌شود.', "The firewall watchdog did not start; the service runs on this PC only."), recycled });
    }
  }

  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    await sleep(500);
    const probe = await health(1_000);
    if (probe.up) {
      const reachable = await fetch(`${URL_BASE}/`, { signal: AbortSignal.timeout(2_000) })
        .then((r) => r.ok).catch(() => false);
      return out(withLan({
        ok: true, port: PORT, url: URL_BASE, pid: child.pid, startedAt,
        web: reachable, mobileUrls: lanUrlsNow(),
        message: bi(`Pishkan راه‌اندازی شد: ${URL_BASE}${reachable ? '' : ' (رابط کاربری پاسخ نداد)'}${effectiveLan ? lanDetailsNow() : ''}${lanWarning ? ` — ${lanWarning}` : ''}`, `Pishkan started: ${URL_BASE}${reachable ? '' : ' (the UI did not respond)'}${effectiveLan ? lanDetailsNow() : ''}${lanWarning ? ` — ${lanWarning}` : ''}`),
      }));
    }
    if (!pidAlive(child.pid)) break;
  }
  // The server did not become ready. It may still be listening with a failing
  // health check, in which case the reason is in the health payload and in the
  // log — never leave that half-started process behind for the next run.
  const partial = await health(1_500);
  const tailText = readLogTail(20);
  let cleanedUp = false;
  if (pidAlive(child.pid)) {
    await closeControlPipe();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(250);
      if (!pidAlive(child.pid)) break;
    }
    if (pidAlive(child.pid)) forceKill(child.pid);
    cleanedUp = true;
  }
  if (fs.existsSync(stateFile(ROOT))) fs.rmSync(stateFile(ROOT), { force: true });
  const reasons = [];
  if (partial.up) {
    const details = partial.body?.checks ?? partial.body?.services ?? null;
    reasons.push(bi('سرور بالا آمد ولی بررسی آمادگی موفق نبود', "The server came up but the readiness check failed") + (details ? `: ${JSON.stringify(details).slice(0, 400)}` : ''));
  } else {
    reasons.push(bi('سرور در زمان انتظار پاسخ نداد.', "The server did not respond within the timeout."));
  }
  return out(withLan({
    ok: false, port: PORT, pid: child.pid, health: partial.body ?? null, cleanedUp,
    message: bi(`${reasons.join(' ')}${cleanedUp ? ' (فرایند نیمه‌کاره متوقف شد)' : ''}\nگزارش:\n${tailText}`, `${reasons.join(' ')}${cleanedUp ? ' (the partial process was stopped)' : ''}\nReport:\n${tailText}`),
  }));
}

/* ---------------------------------- stop ---------------------------------- */

function forceKill(pid) {
  if (isWindows()) {
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* ignore */ }
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
}

async function stop({ quiet = false } = {}) {
  const respond = (payload) => quiet ? payload : out(payload);
  const current = state();
  try {
    const matches = listPishkanServers().filter((server) =>
      isWindows() ? server.root.toLowerCase() === ROOT.toLowerCase() : server.root === ROOT);
    if (!matches.length && current?.root === ROOT && current?.pid && pidAlive(current.pid)) {
      return respond({ ok: false, message: bi('فرایند ثبت‌شده هنوز فعال است اما مالکیت آن تأیید نشد؛ هیچ فرایندی متوقف نشد.', "The recorded process is still active but ownership could not be verified; no process was stopped.") });
    }
    if (!matches.length && (await health(800)).up) {
      return respond({ ok: false, foreignOccupied: true, message: bi('سرویس روی این پورت به این نصب تعلق ندارد و متوقف نشد.', "The service on this port does not belong to this install and was not stopped.") });
    }
    const count = await stopPishkanServers({ root: ROOT });
    if (current?.root === ROOT) fs.rmSync(stateFile(ROOT), { force: true });
    fs.rmSync(FIREWALL_LEASE_FILE, { force: true });
    return respond({ ok: true, alreadyStopped: count === 0, graceful: count > 0, method: count ? 'control-pipe' : 'none',
      message: count ? bi(`${count} سرویس Pishkan این نصب با خاموشی نرم متوقف شد.`, `${count} Pishkan service(s) of this install were stopped gracefully.`) : bi('Pishkan در حال اجرا نبود.', "Pishkan was not running.") });
  } catch (error) {
    return respond({ ok: false, message: error?.message ?? String(error) });
  }
}

async function restart() {
  const first = await stop({ quiet: true });
  if (!first.ok) return out(first);
  await sleep(600);
  return start();
}

/* --------------------------------- status --------------------------------- */

function processDetail(pid) {
  if (!pid || !pidAlive(pid)) return null;
  try {
    const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    return { pid, command: cmdline.join(' ') };
  } catch {
    return { pid, command: null };
  }
}

function readTailLines(file, lines) {
  try {
    // Sanitize legacy log files too; older versions may have written raw errors.
    return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-lines)
      .map((line) => sanitizeManagerLogMessage(line));
  } catch {
    return [];
  }
}

function readLogTail(lines = 40) {
  const outLines = readTailLines(logFile(ROOT), lines);
  // Boot fatals and crashes go to stderr (pishkan-server-error.log). Without
  // they the manager could only say “no answer” — the actual reason was hidden.
  const errLines = readTailLines(errorLogFile(ROOT), Math.min(15, lines));
  const parts = [...outLines];
  if (errLines.length) parts.push(bi('— گزارش خطا —', "— Error report —"), ...errLines);
  return parts.join('\n');
}

function countFiles(dir) {
  let count = 0;
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(path.join(current, entry.name));
      else count += 1;
    }
  };
  walk(dir);
  return count;
}

async function status() {
  const probe = await health(1500);
  const ready = await fetch(`${URL_BASE}/api/health/ready`, { signal: AbortSignal.timeout(1500) })
    .then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => null) }))
    .catch(() => ({ ok: false, body: null }));
  const web = await fetch(`${URL_BASE}/`, { signal: AbortSignal.timeout(2000) })
    .then(async (r) => ({ ok: r.ok, html: await r.text().catch(() => '') }))
    .catch(() => ({ ok: false, html: '' }));
  const disk = fs.existsSync(DB);
  const current = state();
  const control = probe.up ? await pingControlPipe(800) : false;
  const configError = networkConfigError();
  const candidateMobileUrls = lanAddresses();
  const firewall = LAN_ACCESS && !configError
    ? runLanFirewall('status', { root: ROOT, port: PORT, program: process.execPath })
    : null;
  const guardHealthy = LAN_ACCESS && lanGuardHealthy(current);
  // The strict lease/watchdog gates the LAN claim only in strict mode; in
  // simple mode the listener follows the install opt-in, so the phone
  // addresses and QR must be shown regardless of the firewall rule report
  // (which is still surfaced in the detail line).
  const lanGateHealthy = LAN_STRICT ? (Boolean(firewall?.ok) && (!probe.up || guardHealthy)) : true;
  const lanService = LAN_ACCESS ? {
    id: 'lan',
    title: bi('دسترسی موبایل در شبکه محلی', "Mobile access on the LAN"),
    ok: !configError && candidateMobileUrls.length > 0 && lanGateHealthy,
    detail: configError || (LAN_STRICT && probe.up && !guardHealthy ? bi('ناظر فایروال فعال نیست یا تأیید آن منقضی شده؛ سرویس باید متوقف شود.', "The firewall watchdog is inactive or its verification expired; the service must stop.") : firewall?.message) || bi('فایروال LAN بررسی نشد', "LAN firewall not checked"),
  } : null;

  const services = [
    {
      id: 'backend',
      title: bi('سرویس Backend (Node.js)', "Backend service (Node.js)"),
      ok: probe.up,
      detail: probe.up ? bi(`پاسخ‌گو روی پورت ${PORT}`, `Responding on port ${PORT}`) : bi('پاسخ نمی‌دهد', "Not responding"),
      pid: current?.pid ?? null,
    },
    {
      id: 'api',
      title: 'API',
      ok: probe.up && ready.ok,
      detail: ready.ok ? bi(`وضعیت: ${ready.body?.status ?? 'ready'}`, `Status: ${ready.body?.status ?? 'ready'}`) : bi('بررسی آمادگی ناموفق', "Readiness check failed"),
    },
    {
      id: 'frontend',
      title: bi('رابط کاربری (Frontend)', "Frontend (UI)"),
      ok: web.ok && web.html.includes('id="root"'),
      detail: web.ok ? (web.html.includes('id="root"') ? bi('صفحه اصلی و فایل‌های استاتیک سرو می‌شود', "Home page and static assets are served") : bi('HTML سرو شد ولی ساختار برنامه پیدا نشد', "HTML is served but the app structure was not found")) : bi('در دسترس نیست', "Not reachable"),
    },
    {
      id: 'database',
      title: bi('پایگاه داده (SQLite)', "Database (SQLite)"),
      // A stopped server does not make an intact database file a failure.
      ok: disk && (probe.up ? ready.ok : true),
      detail: disk
        ? bi(`${DB} · ${(fs.statSync(DB).size / 1024 / 1024).toFixed(2)} MB${probe.up ? '' : ' · سرور خاموش است'}`, `${DB} · ${(fs.statSync(DB).size / 1024 / 1024).toFixed(2)} MB${probe.up ? '' : ' · server is down'}`)
        : bi('فایل پایگاه داده پیدا نشد', "Database file not found"),
    },
    {
      id: 'storage',
      title: bi('ذخیره‌سازی فایل‌ها', "File storage"),
      ok: fs.existsSync(uploadDir(ROOT)),
      detail: bi(`${uploadDir(ROOT)} · ${countFiles(uploadDir(ROOT))} فایل`, `${uploadDir(ROOT)} · ${countFiles(uploadDir(ROOT))} file(s)`),
    },
    ...(lanService ? [lanService] : []),
  ];
  const current2 = state();
  const ownedNow = (Boolean(current2?.pid) && current2.root === ROOT && pidAlive(current2.pid)) || (probe.up && control);
  const payload = {
    ok: services.every((service) => service.ok) && (probe.up ? ownedNow : true),
    running: probe.up,
    owned: ownedNow,
    foreignOccupied: probe.up && !ownedNow,
    port: PORT,
    url: URL_BASE,
    lanAccess: {
      enabled: LAN_ACCESS,
      host: BIND_HOST,
      ready: LAN_ACCESS ? Boolean(lanService?.ok) : false,
      mobileUrls: LAN_ACCESS && lanGateHealthy ? candidateMobileUrls : [],
      candidateUrls: candidateMobileUrls,
      // The QR only ever encodes the private LAN URL (no credentials/tokens).
      // In simple mode it is shown whenever LAN was opted into; in strict mode
      // only while the firewall lease and watchdog are healthy.
      qr: LAN_ACCESS && lanGateHealthy
        ? candidateMobileUrls.map((url) => ({ url, pngBase64: qrPngBase64(url) }))
        : [],
      firewall: firewall ?? null,
      watchdog: { running: guardHealthy, pid: current?.lanGuardPid ?? null, leaseFresh: firewallLeaseFresh(current?.firewallLeaseToken) },
      message: LAN_ACCESS ? (configError || firewall?.message || bi('فقط loopback فعال است.', "loopback only.")) : bi('دسترسی LAN خاموش است؛ برنامه فقط روی همین رایانه در دسترس است.', "LAN access is off; the app is only reachable on this PC."),
    },
    // The public tunnel is reported in the same payload as LAN so the manager
    // window can render "who can reach this" from one response. Deliberately
    // cheap: no CLI calls that could block the 1-second status refresh.
    tunnel: tunnelStatusSummary(),
    pid: current?.pid ?? null,
    startedAt: current?.startedAt ?? null,
    uptimeSeconds: current?.startedAt ? Math.round((Date.now() - new Date(current.startedAt).getTime()) / 1000) : 0,
    version: probe.body?.version ?? null,
    controlChannel: control,
    services,
    dataDir: dataDir(ROOT),
    envFile: envFilePath(ROOT),
    logFile: logFile(ROOT),
    errorLogFile: errorLogFile(ROOT),
    lastErrorTail: probe.up ? '' : readTailLines(errorLogFile(ROOT), 8).join('\n'),
    managerLogFile: MANAGER_LOG,
    process: processDetail(current?.pid),
  };
  if (JSON_MODE) {
    process.stdout.write(`RESULT_JSON:${JSON.stringify(payload)}\n`);
  } else {
    const lines = [bi('وضعیت Pishkan:', "Pishkan status:")];
    for (const service of services) lines.push(`  ${service.ok ? '✓' : '✗'} ${service.title} — ${service.detail}`);
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return payload;
}

/* --------------------------------- backup --------------------------------- */

async function backup() {
  const target = path.join(backupDir(ROOT), `pishkan-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
  if (!fs.existsSync(DB)) return out({ ok: false, message: bi('فایل پایگاه داده پیدا نشد؛ پشتیبان‌گیری ممکن نیست.', "Database file not found; backup is not possible.") });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(DB);
  try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
  // Prove the snapshot is readable and complete before reporting success.
  const check = new DatabaseSync(target, { readOnly: true });
  let migrations = 0;
  let users = 0;
  try {
    migrations = Number(check.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c);
    users = Number(check.prepare('SELECT COUNT(*) AS c FROM users').get().c);
  } finally {
    check.close();
  }
  if (migrations <= 0) {
    fs.rmSync(target, { force: true });
    return out({ ok: false, message: bi('پشتیبان معتبر نبود و حذف شد.', "The backup was invalid and was deleted.") });
  }
  return out({
    ok: true, file: target, sizeMb: Number((fs.statSync(target).size / 1024 / 1024).toFixed(2)), migrations, users,
    message: bi(`پشتیبان ساخته شد: ${target} (${migrations} مهاجرت، ${users} کاربر)`, `Backup created: ${target} (${migrations} migration(s), ${users} user(s))`),
  });
}

async function restore() {
  const file = args.get('file', '');
  if (!file || !fs.existsSync(file)) return out({ ok: false, message: bi('فایل پشتیبان پیدا نشد.', "Backup file not found.") });
  const { DatabaseSync } = await import('node:sqlite');
  let migrations = 0;
  try {
    const check = new DatabaseSync(file, { readOnly: true });
    migrations = Number(check.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c);
    check.close();
  } catch (error) {
    return out({ ok: false, message: bi(`فایل انتخابی پشتیبان معتبر Pishkan نیست: ${error?.message ?? error}`, `The selected file is not a valid Pishkan backup: ${error?.message ?? error}`) });
  }
  if (migrations <= 0) return out({ ok: false, message: bi('پشتیبان هیچ مهاجرتی ندارد؛ بازیابی انجام نشد.', "The backup has no migrations; restore was not performed.") });

  // A nonresponsive health endpoint does not mean the database is closed.
  // Always verify shutdown, even for a hung/unhealthy existing server.
  const wasRunning = listPishkanServers().some((server) =>
    isWindows() ? server.root.toLowerCase() === ROOT.toLowerCase() : server.root === ROOT);
  const stopped = await stop({ quiet: true });
  if (!stopped?.ok) {
    return out({
      ok: false,
      message: bi('سرویس با اطمینان متوقف نشد؛ برای حفاظت از پایگاه داده بازیابی انجام نشد. ', "The service could not be stopped reliably; restore was not performed to protect the database. ") + (stopped?.message || ''),
    });
  }
  const safety = `${DB}.before-restore-${Date.now()}`;
  // Copy with retries: antivirus/indexers on Windows can hold the file for a
  // few seconds right after the server closes it.
  const copyWithRetry = async (from, to) => {
    let lastError = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try { fs.copyFileSync(from, to); return; } catch (error) {
        lastError = error;
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) throw error;
        await sleep(700);
      }
    }
    throw lastError;
  };
  try {
    if (fs.existsSync(DB)) await copyWithRetry(DB, safety);
    await copyWithRetry(file, DB);
    fs.rmSync(`${DB}-wal`, { force: true });
    fs.rmSync(`${DB}-shm`, { force: true });
  } catch (error) {
    log(`restore copy failed: ${error?.stack ?? error}`);
    if (wasRunning) { try { await start(); } catch { /* best effort */ } }
    return out({
      ok: false, code: error?.code ?? 'copy_failed',
      message: bi(`کپی فایل پایگاه داده ممکن نشد (${error?.code ?? 'خطای فایل'}): فایل احتمالاً توسط برنامه دیگری (آنتی‌ویروس یا یک سرویس پیشخوان بازمانده) قفل است. نسخه فعلی دست‌نخورده ماند. راه مطمئن‌تر: بازیابی از داخل پنل وب (پنل مدیر ← زیرساخت و پشتیبان‌گیری ← «بازیابی از فایل پشتیبان»).`, `Copying the database file failed (${error?.code ?? 'file error'}): the file is probably locked by another application (antivirus or a leftover desk service). The current copy is untouched. Safer route: restore from the web panel (Admin panel ← Infrastructure & backups ← “Restore from backup file”).`),
    });
  }
  if (wasRunning) {
    const started = await start();
    if (!started?.ok) {
      return out({
        ok: false, file, migrations, previousCopy: safety,
        message: bi('پایگاه داده جایگزین شد اما سرویس دوباره بالا نیامد؛ گزارش را بررسی کنید. نسخه قبلی برای برگشت نگه داشته شده است: ', "The database was replaced but the service did not start again; check the report. The previous version was kept for rollback: ") + safety,
      });
    }
  }
  return out({
    ok: true, file, migrations, previousCopy: safety, restarted: wasRunning,
    message: bi(`پایگاه داده بازیابی شد (${migrations} مهاجرت). نسخه قبلی: ${safety}`, `Database restored (${migrations} migration(s)). Previous version: ${safety}`),
  });
}

function openApp() {
  const url = URL_BASE;
  if (isWindows()) spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, stdio: 'ignore' }).unref();
  else spawn('xdg-open', [url], { stdio: 'ignore' }).unref();
  return out({ ok: true, url, message: bi(`مرورگر باز شد: ${url}`, `Browser opened: ${url}`) });
}

function openData() {
  const dir = dataDir(ROOT);
  if (isWindows()) spawn('explorer.exe', [dir], { stdio: 'ignore' }).unref();
  else if (process.platform === 'darwin') spawn('open', [dir], { stdio: 'ignore' }).unref();
  else spawn('xdg-open', [dir], { stdio: 'ignore' }).unref();
  return out({ ok: true, path: dir, message: bi(`پوشه داده باز شد: ${dir}`, `Data folder opened: ${dir}`) });
}

function removeLanFirewall() {
  const result = runLanFirewall('remove', { root: ROOT, port: PORT, program: process.execPath });
  log(`Firewall cleanup ${result.ok ? 'completed' : 'failed'}: ${result.message}`);
  return out(result);
}

/**
 * One-click "Open firewall for mobile": creates this install's narrow LAN
 * firewall rule, elevating through a single Windows UAC prompt when needed,
 * then confirms the phone-reachable addresses (with scannable QR payloads) so
 * the GUI can show them right after the operator clicks Yes.
 */
function fixLanFirewall() {
  const result = ensureLanFirewallElevated({ root: ROOT, port: PORT, program: process.execPath });
  log(`Firewall fix ${result.ok ? 'completed' : 'failed'}: ${result.message}`);
  if (!result.ok) return out(result);
  const urls = privateLanUrls(PORT);
  const qr = urls.map((url) => ({ url, pngBase64: qrPngBase64(url), ascii: qrAscii(url) }));
  return out({
    ...result,
    urls,
    qr,
    message: urls.length
      ? bi(`فایروال برای اتصال گوشی باز شد. حالا در اپ پیشخوان یکی از این آدرس‌ها را وارد کنید یا QR را اسکن کنید: ${urls.join('، ')}`, `The firewall was opened for phones. Enter one of these addresses in the Pishkan app, or scan the QR code: ${urls.join(', ')}`)
      : bi('قانون فایروال ساخته شد، اما آدرس IPv4 خصوصی روی این رایانه پیدا نشد؛ این رایانه را به Wi‑Fi/شبکهٔ دفتر وصل کنید و دوباره تلاش کنید.', "The firewall rule was created, but no private IPv4 address was found on this PC; connect it to the office Wi‑Fi/LAN and try again."),
  });
}

/* ---------------------------------- main ---------------------------------- */

function lanInfo() {
  const urls = lanAddresses();
  const enabled = LAN_ACCESS && urls.length > 0;
  const qr = urls.map((url) => ({ url, pngBase64: qrPngBase64(url), ascii: qrAscii(url) }));
  const message = enabled
    ? bi(`آدرس دسترسی موبایل (فقط روی همان Wi‑Fi): ${urls.join('، ')}`, `Mobile access address (same Wi‑Fi only): ${urls.join(', ')}`)
    : LAN_ACCESS
      ? bi('LAN فعال است ولی آدرس IPv4 خصوصی پیدا نشد؛ این رایانه به شبکهٔ محلی خصوصی وصل نیست؛ آن را به Wi‑Fi دفتر وصل کنید.', "LAN is enabled but no private IPv4 address was found; this PC is not on a private LAN — connect it to the office Wi-Fi.")
      : bi('دسترسی LAN خاموش است؛ برنامه فقط روی همین رایانه در دسترس است.', "LAN access is off; the app is only reachable on this PC.");
  if (!JSON_MODE && enabled) {
    for (const item of qr) {
      process.stdout.write(`${item.url}\n${item.ascii.join('\n')}\n\n`);
    }
  }
  return out({ ok: true, enabled, urls, qr, host: BIND_HOST, port: PORT, message });
}

/**
 * Status-payload view of the tunnel.
 *
 * `tunnelStatus()` in devtunnel-control spawns the CLI to ask for a version and
 * a login state; that is fine once per dialog but far too slow for a status
 * refresh that runs on every window tick. This reads only the state file and
 * the .env, which is what the manager window actually displays.
 */
function tunnelStatusSummary() {
  const state = readTunnelState(ROOT);
  const enabled = tunnelIsConfigured(env);
  const running = Boolean(state?.pid) && pidAlive(state.pid);
  return {
    enabled,
    running,
    configured: enabled,
    publicUrl: running ? (state?.publicUrl ?? '') : '',
    lastKnownUrl: state?.publicUrl ?? '',
    account: state?.account ?? '',
    pid: running ? state.pid : null,
    installed: fs.existsSync(path.join(ROOT, 'windows', 'bin', 'devtunnel.exe')),
    message: !enabled && !running
      ? bi('لینک عمومی خاموش است.', "Public link is off.")
      : running
        ? bi('لینک عمومی فعال است.', "Public link is on.")
        : bi('لینک عمومی تنظیم شده ولی اجرا نمی‌شود؛ «لینک عمومی» را باز کنید و دوباره فعال کنید.', "The public link is configured but not running; open “Public link” and enable it again."),
  };
}

/* --------------------------------- dev tunnel ------------------------------ */

/**
 * Everything the manager needs about the tunnel, without starting anything.
 *
 * `configured` is separate from `running` on purpose: the .env can already
 * point at a tunnel URL while the host process is stopped (machine rebooted,
 * operator pressed stop). The UI needs to distinguish "off" from "was on and
 * the link is stale".
 */
function tunnelInfo() {
  const info = tunnelStatus(ROOT);
  const enabled = tunnelIsConfigured(env);
  return out({
    ok: true,
    ...info,
    configured: enabled,
    envUrl: String(env.TUNNEL_URL ?? ''),
    port: PORT,
    message: info.message,
    // The QR is the same helper the LAN dialog uses, so a phone can scan the
    // customer-facing link instead of typing a 40-character hostname.
    qr: info.running && info.publicUrl
      ? [{ url: info.publicUrl, pngBase64: qrPngBase64(info.publicUrl), ascii: qrAscii(info.publicUrl) }]
      : [],
  });
}

/**
 * Turn the tunnel on.
 *
 * Four things must happen in order and each can fail for a different reason,
 * so each is reported separately rather than collapsing into one boolean:
 * install the CLI, sign in, create+host, then point the app's own settings at
 * the public origin and restart so the cookie/CORS changes take effect.
 */
async function tunnelOn() {
  if (!isWindows()) {
    return out({ ok: false, message: bi('انتشار اینترنتی فقط در نسخهٔ ویندوز پشتیبانی می‌شود.', "Internet publishing is only supported on the Windows edition.") });
  }
  const tlog = (message) => log(`[tunnel] ${message}`);

  const cli = ensureDevTunnelCli(ROOT, { log: tlog });
  if (!cli.ok) {
    return out({
      ok: false, stage: 'install', message: cli.message, hints: cli.hints ?? [],
    });
  }

  let status = tunnelStatus(ROOT);
  if (!status.loggedIn) {
    const useDevice = String(args.get('device', '')) === '1';
    const login = useDevice
      ? await loginDeviceCode(ROOT, { log: tlog })
      : await loginInteractive(ROOT, { log: tlog });
    if (!login.ok) {
      return out({ ok: false, stage: 'login', message: login.message, output: login.output ?? '' });
    }
    status = tunnelStatus(ROOT);
  }

  const ensured = ensureTunnel(ROOT, { port: PORT, log: tlog });
  if (!ensured.ok) {
    return out({ ok: false, stage: 'host', message: ensured.message });
  }
  const hosted = await startHosting(ROOT, { port: PORT, log: tlog });
  if (!hosted.ok) {
    return out({ ok: false, stage: 'host', message: hosted.message, output: hosted.output ?? '' });
  }

  // Persist the public origin, then recycle the server: COOKIE_SECURE and
  // CORS_ORIGINS are read at boot, so without the restart the link would load
  // the page but reject the login form.
  // Merge with what the file already allows: the LAN address, a custom domain,
  // anything the operator added by hand. Only the tunnel origin is new.
  const overrides = tunnelEnvOverrides({
    publicUrl: hosted.publicUrl,
    port: PORT,
    lanAccess: LAN_ACCESS,
    enabled: true,
    extraOrigins: String(env.CORS_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean),
  });
  try {
    upsertEnvFile(envFilePath(ROOT), overrides);
  } catch (error) {
    tlog(`Could not write tunnel settings: ${error?.message ?? error}`);
    return out({
      ok: false, stage: 'config', publicUrl: hosted.publicUrl,
      message: bi(`لینک ساخته شد (${hosted.publicUrl}) ولی نوشتن تنظیمات ناموفق بود؛ ورود از این لینک کار نمی‌کند.`, `The link was created (${hosted.publicUrl}) but writing the settings failed; signing in via this link will not work.`),
    });
  }
  tlog(`Tunnel is up: ${hosted.publicUrl}; restarting server to apply cookie/CORS settings.`);
  const restarted = await restart();

  return out({
    ok: true,
    stage: 'done',
    publicUrl: hosted.publicUrl,
    inspectUrl: hosted.inspectUrl,
    account: hosted.account,
    restarted: Boolean(restarted?.ok),
    qr: [{ url: hosted.publicUrl, pngBase64: qrPngBase64(hosted.publicUrl), ascii: qrAscii(hosted.publicUrl) }],
    message: restarted?.ok
      ? bi(`لینک عمومی فعال شد: ${hosted.publicUrl}`, `Public link enabled: ${hosted.publicUrl}`)
      : bi(`تونل فعال شد (${hosted.publicUrl}) ولی سرور دوباره راه‌اندازی نشد؛ دکمهٔ «راه‌اندازی دوباره» را بزنید.`, `The tunnel is up (${hosted.publicUrl}) but the server did not restart; press “Restart”.`),
  });
}

/**
 * Turn it off: stop hosting, restore the loopback settings, restart.
 *
 * The settings must be restored even if stopping the host fails, otherwise the
 * app is left configured for a public HTTPS origin that no longer exists —
 * which is the state where "the site is up but login does nothing" happens.
 */
async function tunnelOff() {
  const stopped = stopHosting(ROOT, { log: (message) => log(`[tunnel] ${message}`) });
  // Disabling drops only the tunnel origin; the previous list minus the
  // devtunnels entry is what should remain.
  const remaining = String(env.CORS_ORIGINS ?? '')
    .split(',').map((origin) => origin.trim())
    .filter((origin) => origin && !/devtunnels\.ms/i.test(origin));
  const overrides = tunnelEnvOverrides({
    publicUrl: '', port: PORT, lanAccess: LAN_ACCESS, enabled: false, extraOrigins: remaining,
  });
  let configOk = true;
  try {
    upsertEnvFile(envFilePath(ROOT), overrides);
  } catch (error) {
    configOk = false;
    log(`[tunnel] could not restore loopback settings: ${error?.message ?? error}`);
  }
  const restarted = await restart();
  return out({
    ok: stopped.ok && configOk,
    publicUrl: '',
    restarted: Boolean(restarted?.ok),
    message: !configOk
      ? bi('تونل خاموش شد ولی فایل تنظیمات به حالت محلی برنگشت؛ COOKIE_SECURE و CORS_ORIGINS را دستی بررسی کنید.', "The tunnel was stopped but the environment file did not revert to local mode; check COOKIE_SECURE and CORS_ORIGINS manually.")
      : restarted?.ok
        ? bi('تونل خاموش شد و سامانه به حالت محلی برگشت.', "The tunnel was stopped and the system returned to local mode.")
        : bi('تونل خاموش شد؛ برای اعمال کامل، سرویس را دوباره راه‌اندازی کنید.', "The tunnel was stopped; restart the service to apply fully."),
  });
}

// `update-check` is read-only and safe to press any time; `update` is the one that
// moves code, and it takes its own backup first (see windows/lib/update.mjs for
// why neither is configurable).
async function updateCheck() {
  const result = await checkForUpdate({ root: ROOT });
  return out({ ok: true, ...result });
}

async function updateNow() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = await runUpdate({
    root: ROOT,
    // `--dry-run` on its own means yes; only an explicit false/0 says no.
    dryRun: args.has('dry-run') && !['false', '0'].includes(String(args.get('dry-run') ?? '')),
    deps: {
      backup,
      stop: () => stop({ quiet: true }),
      start: () => start(),
      verify: async () => ((await health(20_000)) ? { ok: true } : { ok: false, message: bi('سرویس پس از به‌روزرسانی به /api/health پاسخ نداد.', "The service did not answer /api/health after the update.") }),
      install: async () => {
        const child = spawn(npm, ['ci', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'ignore', shell: isWindows() });
        const code = await new Promise((resolve) => child.on('exit', resolve));
        return code === 0 ? { ok: true } : { ok: false, message: bi('npm ci ناموفق بود؛ به نسخهٔ قبل بازگشته می‌شود.', "npm ci failed; rolling back to the previous version.") };
      },
      migrate: async () => {
        const child = spawn(npm, ['run', 'migrate', '--workspace', 'apps/api'], { cwd: ROOT, stdio: 'ignore', shell: isWindows() });
        const code = await new Promise((resolve) => child.on('exit', resolve));
        return code === 0 ? { ok: true } : { ok: false, message: bi('مهاجرت پایگاه داده ناموفق بود؛ به نسخهٔ قبل بازگشته می‌شود.', "Database migration failed; rolling back to the previous version.") };
      },
    },
  });
  return out(result);
}

const commands = { start, stop, restart, status, backup, restore, open: openApp, 'open-data': openData, 'firewall-remove': removeLanFirewall, lan: lanInfo, tunnel: tunnelInfo, 'tunnel-on': tunnelOn, 'tunnel-off': tunnelOff, 'update-check': updateCheck, update: updateNow };

async function main() {
  if (command === 'logs') {
    const lines = Number(args.get('lines', '40'));
    const text = readLogTail(lines);
    return out({ ok: true, lines: text.split('\n'), file: logFile(ROOT), message: text || bi('(گزارش خالی است)', "(report is empty)") });
  }
  const handler = commands[command];
  if (!handler) {
    return out({ ok: false, message: bi(`دستور ناشناخته: ${command}`, `Unknown command: ${command}`) });
  }
  const payload = await handler();
  process.exit(payload?.ok === false ? 1 : 0);
}

main().catch((error) => {
  const diagnostic = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
  log(`Unhandled manager failure; command=${command}; ${diagnostic}`);
  out({ ok: false, message: bi('اجرای عملیات مدیر محلی ناموفق بود. جزئیات فنیِ پاک‌سازی‌شده در گزارش مدیر ثبت شد.', "The local manager operation failed. Sanitised technical details were recorded in the manager report.") });
  process.exit(2);
});
