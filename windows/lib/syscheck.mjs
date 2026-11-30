/**
 * System check for the Pishkan local Windows installation.
 *
 * Emits a JSON document on stdout (prefixed with RESULT_JSON:) that the GUI
 * renders as a checklist. Every item carries a Persian title, a status
 * (`ok` | `warn` | `fail`), a human detail and — when something must be fixed —
 * a `remediation` string with the exact action.
 *
 * Nothing here is Windows-only: on Linux/macOS the platform item says so, which
 * is how the automated tests exercise this file.
 */
import fs from 'node:fs';
import os from 'node:os';
import { bi } from './i18n.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  MIN_NODE_VERSION, compareVersions, dataDir, dirSizeBytes, envFilePath,
  findFreePort, formatBytes, freeSpaceKb, isPortBusy, parseArgs, DEFAULT_ROOT,
} from './common.mjs';

const args = parseArgs();
const root = path.resolve(args.get('root', DEFAULT_ROOT));
const port = Number(args.get('port', '3000'));
const skipNetwork = args.has('skip-network');

const items = [];
function add(id, title, status, detail, remediation = '') {
  items.push({ id, title, status, detail, remediation });
  process.stderr.write(`[${status.toUpperCase()}] ${title} — ${detail}\n`);
}

function commandVersion(command, commandArgs) {
  try {
    return String(execFileSync(command, commandArgs, { encoding: 'utf8', timeout: 15000, shell: process.platform === 'win32' })).trim();
  } catch {
    return '';
  }
}

/* ------------------------------- platform -------------------------------- */

add(
  'platform',
  bi('سیستم‌عامل', "Operating system"),
  process.platform === 'win32' ? 'ok' : 'warn',
  `${os.type()} ${os.release()} · ${os.arch()}`,
  process.platform === 'win32' ? '' : bi('این اجرا برای آزمون روی لینوکس است؛ نصب واقعی باید روی Windows 10/11 انجام شود.', "This run is for testing on Linux; the real install must happen on Windows 10/11."),
);

if (process.platform === 'win32') {
  const build = Number.parseInt(os.release().split('.')[2] ?? '0', 10);
  const supported = build >= 19041;
  add(
    'windows-version',
    bi('نسخه Windows', "Windows version"),
    supported ? 'ok' : 'fail',
    `Build ${build}${build >= 22000 ? ' (Windows 11)' : build >= 19041 ? ' (Windows 10 2004+)' : ''}`,
    supported ? '' : bi('Windows 10 نسخه 2004 (Build 19041) یا جدیدتر لازم است.', "Windows 10 version 2004 (Build 19041) or later is required."),
  );
  add('arch', bi('معماری پردازنده', "Processor architecture"), ['x64', 'arm64'].includes(os.arch()) ? 'ok' : 'warn',
    os.arch() === 'x64' ? bi('64 بیتی (x64)', "64-bit (x64)") : os.arch(), os.arch() === 'x64' ? '' : bi('نسخه 64 بیتی Windows توصیه می‌شود.', "A 64-bit Windows edition is recommended."));
} else {
  add('windows-version', bi('نسخه Windows', "Windows version"), 'warn', bi('قابل بررسی نیست (اجرای غیر Windows)', "Not checkable (non-Windows run)"), bi('بررسی واقعی پس از نصب روی Windows انجام می‌شود.', "The real check runs after installation on Windows."));
}

/* --------------------------------- node ---------------------------------- */

const nodeVersion = process.versions.node;
add(
  'node',
  'Node.js',
  compareVersions(nodeVersion, MIN_NODE_VERSION) >= 0 ? 'ok' : 'fail',
  bi(`نسخه ${nodeVersion} (حداقل ${MIN_NODE_VERSION})`, `Version ${nodeVersion} (minimum ${MIN_NODE_VERSION})`),
  compareVersions(nodeVersion, MIN_NODE_VERSION) >= 0 ? '' : bi(`نصب Node.js نسخه ${MIN_NODE_VERSION} یا جدیدتر لازم است.`, `Node.js ${MIN_NODE_VERSION} or later must be installed.`),
);

const npmVersion = commandVersion(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version']);
add('npm', 'npm', npmVersion ? 'ok' : 'fail', npmVersion ? bi(`نسخه ${npmVersion}`, `Version ${npmVersion}`) : bi('پیدا نشد', "Not found"), npmVersion ? '' : bi('npm همراه Node.js نصب می‌شود؛ Node.js را دوباره نصب کنید.', "npm is bundled with Node.js; reinstall Node.js."));

/* --------------------------------- disk ---------------------------------- */

const freeKb = freeSpaceKb(root);
const freeMb = freeKb === null ? null : Math.floor(freeKb / 1024);
const requiredMb = 3000;
add(
  'disk',
  bi('فضای آزاد دیسک', "Free disk space"),
  freeMb === null ? 'warn' : freeMb >= requiredMb ? 'ok' : 'fail',
  freeMb === null ? bi('قابل محاسبه نیست', "Not computable") : bi(`${freeMb} MB آزاد`, `${freeMb} MB free`),
  freeMb !== null && freeMb < requiredMb ? bi('حداقل ۳ گیگابایت فضای آزاد لازم است (node_modules و build).', "At least 3 GB of free disk space is required (node_modules and build).") : '',
);

/* ----------------------------- write access ------------------------------ */

function canWrite(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.pishkan-write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

const writableRoot = canWrite(root);
add(
  'write-access',
  bi('اجازه نوشتن در مسیر نصب', "Write permission in the install path"),
  writableRoot ? 'ok' : 'fail',
  writableRoot ? root : bi(`بدون دسترسی: ${root}`, `Not writable: ${root}`),
  writableRoot ? '' : bi('پوشهٔ دیگری انتخاب کنید یا نصب‌کننده را با دسترسی Administrator اجرا کنید.', "Choose another folder or run the installer as Administrator."),
);
const writableData = canWrite(dataDir(root));
add('write-data', bi('اجازه نوشتن در پوشه داده', "Write permission in the data folder"), writableData ? 'ok' : 'fail', dataDir(root),
  writableData ? '' : bi('پوشه داده باید قابل نوشتن باشد؛ مسیر نصب را تغییر دهید.', "The data folder must be writable; change the install path."));

/* -------------------------------- network -------------------------------- */

if (skipNetwork) {
  add('network', bi('اتصال شبکه', "Network connection"), 'warn', bi('بررسی شبکه رد شد (--skip-network)', "Network check skipped (--skip-network)"), '');
} else {
  const started = Date.now();
  let networkOk = false;
  let detail = '';
  try {
    const response = await fetch('https://registry.npmjs.org/-/ping', { signal: AbortSignal.timeout(6000) });
    networkOk = response.ok;
    detail = `registry.npmjs.org · ${Date.now() - started} ms`;
  } catch (error) {
    detail = bi(`اتصال برقرار نشد: ${error?.message ?? error}`, `Connection failed: ${error?.message ?? error}`);
  }
  add('network', bi('اتصال شبکه', "Network connection"), networkOk ? 'ok' : 'fail', detail,
    networkOk ? '' : bi('اینترنت (یا دسترسی به registry.npmjs.org) برای دانلود وابستگی‌ها لازم است.', "Internet (or access to registry.npmjs.org) is required to download dependencies."));
}

/* ---------------------------------- port --------------------------------- */

const busy = await isPortBusy(port);
if (busy) {
  const fallback = await findFreePort(port + 1);
  add('port', bi('پورت برنامه', "Application port"), 'warn', bi(`پورت ${port} در حال استفاده است`, `Port ${port} is in use`),
    fallback ? bi(`پورت آزاد پیشنهادی: ${fallback}`, `Suggested free port: ${fallback}`) : bi('پورت دیگری انتخاب کنید.', "Choose another port."));
} else {
  add('port', bi('پورت برنامه', "Application port"), 'ok', bi(`پورت ${port} آزاد است`, `Port ${port} is free`));
}

/* --------------------------------- extras -------------------------------- */

const gitVersion = commandVersion('git', ['--version']);
add('git', bi('Git (اختیاری)', "Git (optional)"), gitVersion ? 'ok' : 'warn', gitVersion || bi('نصب نیست', "Not installed"),
  gitVersion ? '' : bi('برای دریافت به‌روزرسانی از GitHub لازم است؛ نصب برنامه بدون آن ممکن است.', "Required to fetch updates from GitHub; installing without it works too."));

if (process.platform === 'win32') {
  const psVersion = commandVersion('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
  add('powershell', 'PowerShell', psVersion ? 'ok' : 'warn', psVersion || bi('پیدا نشد', "Not found"), '');
}

/* --------------------------------- report -------------------------------- */

const hasFailure = items.some((item) => item.status === 'fail');
const payload = {
  ok: !hasFailure,
  root,
  port,
  node: nodeVersion,
  npm: npmVersion || null,
  platform: process.platform,
  arch: os.arch(),
  envFile: envFilePath(root),
  freeMb,
  generatedAt: new Date().toISOString(),
  items,
  failures: items.filter((item) => item.status === 'fail').map((item) => item.title),
  warnings: items.filter((item) => item.status === 'warn').map((item) => item.title),
};

if (args.has('pretty')) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
} else {
  process.stdout.write(`RESULT_JSON:${JSON.stringify(payload)}\n`);
}
process.exit(hasFailure ? 1 : 0);
