#!/usr/bin/env node
/**
 * Pishkan — local Windows installer engine.
 *
 * The PowerShell GUI (windows/lib/installer-gui.ps1) only draws the window; all
 * of the real work happens here, in plain Node, so that it can be run and tested
 * on Linux exactly like it runs on Windows:
 *
 *   node windows/lib/installer.mjs --root C:\Pishkan --port 3000 --json-lines
 *
 * Job input (optional): one JSON line on stdin, used by the GUI so that the admin
 * password never appears in the process list, in a temp file or in the shell
 * history:
 *
 *   {"admin":{"fullName":"…","username":"admin","password":"…","mobile":"…"}}
 *
 * Output: one JSON object per line on stdout (type = log|step|retry|result) plus
 * the same information as readable Persian text when `--json-lines` is absent.
 *
 * Guarantees:
 *  - a step is reported `ok` only when its own verification passed,
 *  - a failure is written to `.data/install-error.json` and the process exits 1,
 *  - an existing database/uploads folder is never deleted or overwritten,
 *  - re-running on an installed folder is safe (idempotent).
 */
import fs from 'node:fs';
import { bi } from './i18n.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  MODULE_DIR, DEFAULT_PORT, DEFAULT_ROOT, backupDir, controlPipePath, dataDir, dbFile, dirSizeBytes,
  envFilePath, errorLogFile, errorReportPath, formatBytes, installReportPath, logFile,
  isPortBusy, findFreePort, legacyWindowsControlPipePath, parseArgs, pidAlive, readJson, sleep, stateFile, uploadDir, writeJson,
} from './common.mjs';
import { readEnvFile, upsertEnvFile } from './envfile.mjs';
import { privateLanUrls, resolveLanAccess } from './lan-access.mjs';
import { runLanFirewall } from './lan-firewall.mjs';
import { stopPishkanServers } from './owned-servers.mjs';
import { ensureDevTunnelCli, ensureTunnel, loginDeviceCode, loginInteractive, loginStatus, startHosting } from './devtunnel-control.mjs';
import { tunnelEnvOverrides } from './devtunnel.mjs';

const args = parseArgs();
const ROOT = path.resolve(args.get('root', DEFAULT_ROOT));
const JSON_LINES = args.has('json-lines');
const DRY_RUN = args.has('dry-run');
const SKIP_DEPS = args.has('skip-deps');
const SKIP_BUILD = args.has('skip-build');
const NO_START = args.has('no-start');
const RUN_WORKFLOW = args.has('verify-workflow');
const SKIP_NETWORK = args.has('skip-network') || DRY_RUN;
const SKIP_CHECKS = args.has('skip-checks') || DRY_RUN;

const startedAt = new Date();
const events = { steps: [], logs: [] };
/** Set when this run skipped admin creation and no admin existed before it. */
let adminMissing = false;
/** Set once this run started the server, so a later failure can stop it again. */
let serverStartedHere = false;

function emit(event) {
  if (JSON_LINES) {
    process.stdout.write(`${JSON.stringify(event)}\n`);
    return;
  }
  if (event.type === 'step') {
    const mark = event.status === 'ok' ? '✓' : event.status === 'fail' ? '✗' : event.status === 'warn' ? '!' : event.status === 'skip' ? '–' : '…';
    process.stdout.write(`[${mark}] ${event.title}${event.message ? ` — ${event.message}` : ''}\n`);
  } else if (event.type === 'result') {
    process.stdout.write(event.ok ? bi('\nنصب با موفقیت پایان یافت.\n', "\nPishkan installed successfully.\n") : bi('\nنصب ناموفق بود.\n', "\nInstall failed.\n"));
  } else if (event.type === 'log') {
    process.stdout.write(`    ${event.message}\n`);
  }
}

function log(message, level = 'info') {
  const entry = { type: 'log', level, message, at: new Date().toISOString() };
  events.logs.push(entry);
  emit(entry);
}

/** Overall progress weights (sum = 100). */
const WEIGHTS = { check: 3, clean: 1, env: 2, lan: 2, tunnel: 4, deps: 36, build: 17, database: 12, admin: 5, start: 6, verify: 9, tunnelhost: 3 };
let completedWeight = 0;

function stepEvent(id, title, status, options = {}) {
  const event = {
    type: 'step',
    id,
    title,
    status,
    message: options.message ?? '',
    detail: options.detail ?? '',
    progress: options.progress ?? completedWeight,
    stepProgress: options.stepProgress ?? 0,
    at: new Date().toISOString(),
  };
  if (status === 'ok' || status === 'skip' || status === 'fail' || status === 'warn') {
    if (!events.steps.some((s) => s.id === id && ['ok', 'fail', 'skip', 'warn'].includes(s.status))) {
      completedWeight += WEIGHTS[id] ?? 0;
      event.progress = Math.min(completedWeight, 100);
    }
  }
  if (options.append !== false) events.steps.push(event);
  emit(event);
  return event;
}

function runProcess(command, commandArgs, options = {}) {
  const { cwd = ROOT, input, onLine, timeoutMs = 30 * 60 * 1000, env = {} } = options;
  // `shell: true` is required for npm.cmd on Windows, but it makes Node join the
  // arguments with spaces without quoting them — so it must never be used for the
  // node executable with an absolute script path (e.g. "C:\My Projects\…").
  const shell = options.shell ?? false;
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    const handle = (chunk, isError) => {
      const text = chunk.toString();
      if (isError) stderr += text; else stdout += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() && onLine) onLine(line, isError);
      }
    };
    child.stdout?.on('data', (chunk) => handle(chunk, false));
    child.stderr?.on('data', (chunk) => handle(chunk, true));
    if (input !== undefined) {
      child.stdin?.end(input);
    } else {
      child.stdin?.end();
    }
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

function tail(text, lines = 25) {
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

/**
 * Read the job JSON from stdin.
 *
 * The sender is PowerShell, and ConvertTo-Json in Windows PowerShell 5.1
 * *pretty-prints* unless -Compress is used — it once sent a JSON object spread
 * over a dozen lines, this function took only the first line ("{") and the
 * installer died with “installer settings input ... is not valid (JSON)” on a real
 * machine. So: never trust the framing. Strip a UTF-8 BOM, try the whole text,
 * then fall back to the first complete JSON object in it.
 */
function parseJobText(raw) {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  const candidates = [text];
  // Windows line endings, a trailing newline, or a log line before the JSON.
  candidates.push(text.split(/\r?\n/).filter((line) => line.trim()).join('\n'));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object') return value;
    } catch { /* try the next shape */ }
  }
  // Last resort: the first balanced {...} block (tolerates extra output around it).
  const start = text.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const char = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const value = JSON.parse(text.slice(start, i + 1));
            if (value && typeof value === 'object') return value;
          } catch { /* fall through */ }
          break;
        }
      }
    }
  }
  return undefined;
}

async function readJobFromStdin() {
  if (!args.has('job-stdin')) return {};
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  const job = parseJobText(raw);
  if (job === undefined) {
    throw new Error(
      bi('ورودی تنظیمات نصب‌کننده معتبر نیست (JSON). ', "The installer settings input is invalid (JSON). ") +
      bi(`طول دریافت‌شده: ${raw.trim().length} کاراکتر، ابتدا: ${JSON.stringify(raw.trim().slice(0, 120))}`, `Received length: ${raw.trim().length} characters; beginning: ${JSON.stringify(raw.trim().slice(0, 120))}`),
    );
  }
  return job ?? {};
}

function randomHex(bytes) {
  const buffer = Buffer.alloc(bytes);
  crypto.getRandomValues(buffer);
  return buffer.toString('hex');
}

/* ------------------------------- the steps -------------------------------- */

/**
 * Pre-flight check, run by the engine itself so that a console install and a
 * scripted install get the same protection as the GUI: Windows build, Node and
 * npm versions, free disk space, write access, network reachability and a free
 * port. `syscheck.mjs` is the single source of truth for the rules.
 */
async function stepChecks(job = {}) {
  if (SKIP_CHECKS) {
    stepEvent('check', bi('بررسی سیستم', "System check"), 'skip', { message: bi('با درخواست کاربر رد شد', "Skipped at the user’s request") });
    return null;
  }
  stepEvent('check', bi('بررسی سیستم', "System check"), 'running', { stepProgress: 10 });
  const existingConfig = readEnvFile(envFilePath(ROOT));
  const checkPort = Number(job.port || args.get('port', String(existingConfig.PORT || DEFAULT_PORT)));
  const checkArgs = [path.join(MODULE_DIR, 'syscheck.mjs'), '--root', ROOT, '--port', String(checkPort)];
  if (SKIP_NETWORK) checkArgs.push('--skip-network');
  const result = await runProcess(process.execPath, checkArgs, { cwd: ROOT, timeoutMs: 120_000 });
  const line = `${result.stdout}\n${result.stderr}`.split('\n').find((row) => row.startsWith('RESULT_JSON:'));
  let payload = null;
  try { payload = line ? JSON.parse(line.slice(12)) : null; } catch { payload = null; }
  if (!payload) {
    stepEvent('check', bi('بررسی سیستم', "System check"), 'fail', { message: tail(`${result.stdout}\n${result.stderr}`, 6) });
    throw Object.assign(new Error(bi('بررسی سیستم اجرا نشد', "The system check did not run")), {
      step: 'check', command: 'node windows/lib/syscheck.mjs', exitCode: result.code, output: tail(result.stderr || result.stdout, 40),
    });
  }
  for (const item of payload.items ?? []) {
    if (item.status === 'ok') continue;
    log(`${item.status === 'fail' ? '⛔' : '⚠️'} ${item.title} — ${item.detail}${item.remediation ? ` · ${item.remediation}` : ''}`,
      item.status === 'fail' ? 'error' : 'warn');
  }
  if (!payload.ok) {
    stepEvent('check', bi('بررسی سیستم', "System check"), 'fail', {
      message: bi(`موارد مسدودکننده: ${(payload.failures ?? []).join('، ')}`, `Blocking items: ${(payload.failures ?? []).join(', ')}`),
    });
    throw Object.assign(new Error(bi(`پیش‌نیازهای نصب برآورده نشد: ${(payload.failures ?? []).join('، ')}`, `Install prerequisites are not met: ${(payload.failures ?? []).join(', ')}`)), {
      step: 'check', command: 'node windows/lib/syscheck.mjs', exitCode: 1,
      output: tail(JSON.stringify(payload.items ?? [], null, 2), 40),
    });
  }
  const warnings = payload.warnings ?? [];
  stepEvent('check', bi('بررسی سیستم', "System check"), 'ok', {
    message: bi(`${(payload.items ?? []).length} مورد بررسی شد${warnings.length ? ` · ${warnings.length} هشدار` : ''}`, `${(payload.items ?? []).length} item(s) checked${warnings.length ? ` · ${warnings.length} warning(s)` : ''}`),
    stepProgress: 100,
  });
  return payload;
}

/** Fail fast on a structurally invalid job — before anything destructive. */
function validateJobShape(job) {
  if (job.cleanInstall !== undefined && typeof job.cleanInstall !== 'boolean') {
    throw Object.assign(new Error(bi('گزینهٔ نصب تمیز باید روشن/خاموش باشد.', "The clean-install option must be on/off.")), { step: 'job' });
  }
  for (const flag of ['lanAccess', 'tunnel']) {
    if (job[flag] !== undefined && typeof job[flag] !== 'boolean') {
      // PowerShell's ConvertTo-Json sends $false correctly, but a hand-written
      // job with "tunnel": "true" would otherwise enable the tunnel silently.
      throw Object.assign(new Error(bi(`گزینهٔ ${flag === 'tunnel' ? 'انتشار اینترنتی' : 'دسترسی LAN'} باید روشن/خاموش باشد.`, `The ${flag === 'tunnel' ? 'internet publishing' : 'LAN access'} option must be on/off.`)), { step: 'job' });
    }
  }
  if (job.tunnelLogin !== undefined && !['browser', 'device'].includes(job.tunnelLogin)) {
    throw Object.assign(new Error(bi('روش ورود تونل باید browser یا device باشد.', "The tunnel login method must be browser or device.")), { step: 'job' });
  }
  const admin = job.admin;
  if (admin !== undefined && admin !== null) {
    // A string/array here means the launcher serialized the admin block
    // incorrectly (historically: a PowerShell scriptblock `{}` instead of a
    // hashtable `@{}` in the GUI job). Surface that loudly instead of
    // silently installing a system nobody can log into.
    if (typeof admin !== 'object' || Array.isArray(admin)) {
      throw Object.assign(new Error(bi('اطلاعات مدیر کل در درخواست نصب به‌درستی نرسیده است؛ کد پروژه را به‌روز کنید و نصب را دوباره اجرا کنید.', "The install request did not carry the super-admin details correctly; update the project code and run the install again.")), { step: 'job' });
    }
    for (const key of ['username', 'password', 'fullName', 'mobile']) {
      if (admin[key] !== undefined && typeof admin[key] !== 'string') {
        throw Object.assign(new Error(bi(`اطلاعات مدیر کل معتبر نیست (${key}).`, `The super-admin information is invalid (${key}).`)), { step: 'job' });
      }
    }
  }
}

async function countExistingAdmins(databaseFile) {
  try {
    if (!databaseFile || !fs.existsSync(databaseFile)) return 0;
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(databaseFile, { readOnly: true });
    try {
      const row = db.prepare("SELECT COUNT(*) AS c FROM users WHERE kind = 'admin' AND status = 'active'").get();
      return Number(row?.c ?? 0);
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
}

/**
 * Clean install (explicit opt-in): before any configuration is read, move the
 * previous installation's database + env aside and drop stale build output so
 * this run starts from zero. Files are quarantined under
 * .data/previous-install-<timestamp>/ instead of being hard-deleted — the new
 * install never sees them, but a human can still recover them.
 */
async function stepClean(job) {
  if (job.cleanInstall !== true) return;
  stepEvent('clean', bi('پاک‌سازی نصب قبلی', "Clean previous install"), 'running', { stepProgress: 10 });
  if (DRY_RUN) {
    stepEvent('clean', bi('پاک‌سازی نصب قبلی', "Clean previous install"), 'skip', { message: bi('حالت آزمایشی (dry-run)؛ هیچ داده‌ای جابه‌جا نمی‌شود', "Dry run; no data will be moved"), stepProgress: 100 });
    return;
  }
  // The verified shutdown step already stopped all discoverable installations.

  const envFile = envFilePath(ROOT);
  const existing = readEnvFile(envFile);
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  let quarantine = '';
  const moved = [];
  const ensureQuarantine = () => {
    if (!quarantine) {
      fs.mkdirSync(dataDir(ROOT), { recursive: true });
      quarantine = fs.mkdtempSync(path.join(dataDir(ROOT), `previous-install-${stamp}-`));
    }
    return quarantine;
  };
  const moveAside = (from, group = '') => {
    if (!from || !fs.existsSync(from)) return;
    const parent = path.join(ensureQuarantine(), group);
    fs.mkdirSync(parent, { recursive: true });
    const to = path.join(parent, path.basename(from));
    if (fs.existsSync(to)) throw new Error(bi(`مسیر قرنطینه از قبل وجود دارد: ${to}`, `The quarantine path already exists: ${to}`));
    try {
      fs.renameSync(from, to);
    } catch (error) {
      if (error?.code !== 'EXDEV') throw error;
      // External volumes need a complete copy before the original is removed.
      fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      fs.rmSync(from, { recursive: true, force: false });
    }
    moved.push(from);
  };
  try {
    const dbCandidates = new Set(
      [existing.SQLITE_FILE, dbFile(ROOT)]
        .filter(Boolean)
        .map((candidate) => (path.isAbsolute(candidate) ? candidate : path.join(ROOT, candidate))),
    );
    let index = 0;
    for (const db of dbCandidates) {
      const group = index++ === 0 ? '' : `other-database-${index}`;
      moveAside(db, group);
      moveAside(`${db}-wal`, group);
      moveAside(`${db}-shm`, group);
    }
    moveAside(envFile);
    for (const name of fs.readdirSync(ROOT)) {
      if (name.startsWith('.env.windows.local.bak')) moveAside(path.join(ROOT, name));
    }
    // A clean install must not reuse old uploads, backup listings, logs or
    // stale installation state. Preserve all of them under quarantine.
    if (fs.existsSync(dataDir(ROOT))) {
      for (const name of fs.readdirSync(dataDir(ROOT))) {
        if (name.startsWith('previous-install-')) continue;
        moveAside(path.join(dataDir(ROOT), name), 'previous-data');
      }
    }
    for (const key of ['UPLOAD_DIR', 'BACKUP_DIR']) {
      const external = existing[key];
      if (external && path.isAbsolute(external)) {
        const rel = path.relative(dataDir(ROOT), external);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          log(bi(`مسیر سفارشی ${key} خارج از .data جابه‌جا یا حذف نشد: ${external}`, `The custom path ${key} outside .data was not moved or deleted: ${external}`), 'warn');
        }
      }
    }
    for (const dist of ['apps/api/dist', 'apps/web/dist']) {
      fs.rmSync(path.join(ROOT, dist), { recursive: true, force: true });
    }
  } catch (error) {
    throw Object.assign(new Error(bi(`پاک‌سازی نصب قبلی کامل نشد: ${error?.message ?? error} — اگر سرور Pishkan در حال اجراست ابتدا آن را متوقف کنید (Stop-Pishkan) و دوباره تلاش کنید.`, `Cleaning the previous install did not finish: ${error?.message ?? error} — if the Pishkan server is running, stop it first (Stop-Pishkan) and retry.`)), { step: 'clean' });
  }
  stepEvent('clean', bi('پاک‌سازی نصب قبلی', "Clean previous install"), moved.length ? 'ok' : 'skip', {
    message: moved.length
      ? bi(`داده‌های نصب قبلی به «${quarantine}» منتقل شد (${moved.length} مورد)؛ نصب از صفر آغاز می‌شود`, `The previous install’s data was moved to «${quarantine}» (${moved.length} item(s)); installing from scratch`)
      : bi('داده‌ای از نصب قبلی پیدا نشد؛ نصب از صفر آغاز می‌شود', "No data from a previous install was found; installing from scratch"),
    stepProgress: 100,
  });
}

/** Stop only positively identified Pishkan APIs, never unrelated Node apps. */
async function stepStopExisting() {
  if (DRY_RUN) return;
  try {
    const count = await stopPishkanServers({
      onStop: ({ pid, root }) => log(bi(`سرویس قبلی Pishkan با خاموشی نرم متوقف شد (PID ${pid}، مسیر ${root}).`, `The previous Pishkan service was stopped gracefully (PID ${pid}, path ${root}).`)),
    });
    if (!count) log(bi('سرویس قبلی Pishkan در حال اجرا شناسایی نشد.', "No running previous Pishkan service was detected."));
  } catch (error) {
    throw Object.assign(new Error(error?.message ?? String(error)), { step: 'clean' });
  }
}

/** Read-only integrity gate: never delete, replace or silently reset user data. */
async function checkExistingDatabase(job) {
  if (DRY_RUN || job.cleanInstall === true) return;
  const existing = readEnvFile(envFilePath(ROOT));
  const file = existing.SQLITE_FILE || dbFile(ROOT);
  if (!path.isAbsolute(file)) {
    throw Object.assign(new Error(bi('مسیر SQLITE_FILE نسبی است و بسته به محل اجرای برنامه می‌تواند به دو پایگاه داده متفاوت اشاره کند. ابتدا مسیر مطلق فایل درست را در .env.windows.local تنظیم کنید؛ هیچ داده‌ای تغییر نکرد.', "SQLITE_FILE is relative and can point at two different databases depending on where the app runs. Set the correct absolute file path in .env.windows.local first; no data was changed.")), { step: 'database' });
  }
  if (!fs.existsSync(file)) return;
  let tempDir;
  try {
    if (fs.statSync(file).size === 0) throw new Error(bi('فایل پایگاه داده موجود ولی خالی است', "The database file exists but is empty"));
    // Even a SQLite read-only connection may rewrite SHM or checkpoint a WAL.
    // Inspect a private offline copy of all three files, never the originals.
    tempDir = fs.mkdtempSync(path.join(path.dirname(file), '.pishkan-integrity-'));
    const copy = path.join(tempDir, 'database.sqlite');
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${file}${suffix}`)) fs.copyFileSync(`${file}${suffix}`, `${copy}${suffix}`);
    }
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      const rows = db.prepare('PRAGMA quick_check').all();
      if (rows.length !== 1 || Object.values(rows[0])[0] !== 'ok') throw new Error(rows.map((row) => Object.values(row).join(' ')).join('; '));
    } finally { db.close(); }
    log(bi('سلامت اولیه نسخه‌ای از پایگاه داده موجود بررسی شد.', "A health check of a copy of the existing database passed."));
  } catch (error) {
    throw Object.assign(new Error(bi(`پایگاه داده موجود قابل تأیید نیست (${file}): ${error?.message ?? error}. نصب متوقف شد و فایل‌ها حذف نشدند. پس از توقف همه سرویس‌ها، از فایل پایگاه داده و فایل‌های -wal و -shm همراه با تنظیمات و مدارک کپی بگیرید؛ پشتیبان سالم را بررسی و در صورت نیاز بازیابی کنید. برای شروع از صفر فقط در صورت اطمینان از بی‌نیازی به داده‌ها «نصب تمیز» را انتخاب کنید.`, `The existing database could not be verified (${file}): ${error?.message ?? error}. Installation stopped and no file was deleted. After stopping all services, copy the database file and its -wal/-shm companions together with the settings and uploaded files; verify a good backup and restore it if needed. Only pick “Clean install” to start from zero if you are sure you do not need the data.`)), { step: 'database' });
  } finally {
    if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { log(bi(`پوشه موقت بررسی پایگاه داده پاک نشد: ${tempDir}`, `The temporary database-check folder could not be removed: ${tempDir}`), 'warn'); } }
  }
}

/**
 * Download the Dev Tunnels CLI — early, before dependencies and the build.
 *
 * The operator asked for the tunnel in the installer window, so the tool has
 * to be on disk before anything else can fail slowly. Doing it first also
 * means a blocked download surfaces in the first minute rather than after a
 * ten-minute dependency install.
 *
 * A failure here is a WARNING, never a fatal error: the tunnel is a testing
 * aid, and refusing to install the entire system because Microsoft's CDN is
 * unreachable would be the wrong trade. The manager can install it later.
 */
async function stepTunnelTool(job) {
  const wanted = job.tunnel === true;
  if (!wanted) {
    stepEvent('tunnel', bi('انتشار اینترنتی (اختیاری)', "Internet publishing (optional)"), 'skip', {
      message: bi('خاموش است؛ سامانه فقط روی همین رایانه و شبکهٔ محلی در دسترس خواهد بود.', "Off; the system will only be reachable on this PC and the LAN."),
    });
    return { requested: false, ok: false };
  }
  stepEvent('tunnel', bi('دانلود ابزار انتشار اینترنتی', "Download the internet-publishing tool"), 'running', { stepProgress: 5 });
  if (DRY_RUN) {
    stepEvent('tunnel', bi('دانلود ابزار انتشار اینترنتی', "Download the internet-publishing tool"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return { requested: true, ok: false, dryRun: true };
  }
  if (process.platform !== 'win32') {
    stepEvent('tunnel', bi('دانلود ابزار انتشار اینترنتی', "Download the internet-publishing tool"), 'warn', {
      message: bi('این قابلیت فقط در نصب ویندوز پشتیبانی می‌شود؛ در این سیستم‌عامل نادیده گرفته شد.', "This capability is only supported on Windows installs; ignored on this operating system."),
    });
    return { requested: true, ok: false, unsupported: true };
  }
  log(bi('انتشار اینترنتی درخواست شده است؛ آماده‌سازی Microsoft Dev Tunnels…', "Internet publishing was requested; preparing Microsoft Dev Tunnels…"));
  const result = ensureDevTunnelCli(ROOT, { log: (message) => log(message) });
  if (!result.ok) {
    stepEvent('tunnel', bi('دانلود ابزار انتشار اینترنتی', "Download the internet-publishing tool"), 'warn', {
      message: result.message,
      detail: (result.hints ?? []).join('\n'),
      stepProgress: 100,
    });
    return { requested: true, ok: false, ...result };
  }
  stepEvent('tunnel', bi('دانلود ابزار انتشار اینترنتی', "Download the internet-publishing tool"), 'ok', {
    message: bi(`${result.alreadyInstalled ? 'از قبل نصب بود' : 'دانلود و بررسی شد'} · ${result.version}`, `${result.alreadyInstalled ? 'Already installed' : 'Downloaded and verified'} · ${result.version}`),
    detail: result.path,
    stepProgress: 100,
  });
  return { requested: true, ok: true, version: result.version };
}

async function stepEnv(job) {
  stepEvent('env', bi('آماده‌سازی تنظیمات محلی', "Prepare local settings"), 'running', { stepProgress: 5 });
  const file = envFilePath(ROOT);
  const existing = readEnvFile(file);
  const requestedPort = Number(job.port || args.get('port', String(existing.PORT || DEFAULT_PORT)));
  const reinstall = fs.existsSync(file) && Object.keys(existing).length > 0;
  const database = existing.SQLITE_FILE || dbFile(ROOT);

  let port = requestedPort;
  // If this installation's own server is already running on the configured
  // port, keep that port. Picking a "free" one would silently move a working
  // installation to a new address on every reinstall.
  const runningState = readJson(stateFile(ROOT), null);
  const ourServerRunning = Boolean(runningState?.pid)
    && runningState.root === ROOT
    && Number(runningState.port) === requestedPort
    && pidAlive(runningState.pid)
    && (await isPortBusy(requestedPort));
  if (ourServerRunning) {
    log(bi(`سرور این نصب از قبل روی پورت ${port} در حال اجراست؛ همان پورت حفظ شد.`, `This install’s server is already running on port ${port}; the same port is kept.`));
  } else if (await isPortBusy(port)) {
    const free = await findFreePort(port + 1);
    if (!free) throw new Error(bi(`پورت ${port} در حال استفاده است و پورت آزاد دیگری پیدا نشد.`, `Port ${port} is in use and no other free port was found.`));
    log(bi(`پورت ${port} در حال استفاده بود؛ از پورت آزاد ${free} استفاده می‌شود.`, `Port ${port} was in use; using the free port ${free} instead.`), 'warn');
    port = free;
  }

  if (job.lanAccess !== undefined && typeof job.lanAccess !== 'boolean') {
    throw Object.assign(new Error(bi('گزینهٔ دسترسی LAN باید روشن/خاموش باشد.', "The LAN access option must be on/off.")), { step: 'lan' });
  }
  let lan = resolveLanAccess(job.lanAccess, existing);
  const wasLanEnabled = String(existing.LAN_ACCESS ?? '').toLowerCase() === 'true';
  let firewallWarning = '';
  if (lan.enabled) {
    stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'running', { stepProgress: 10 });
    if (DRY_RUN) {
      stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'skip', { message: bi('dry-run: فقط فایل تنظیمات نمونه ساخته می‌شود و فایروال تغییر نمی‌کند.', "dry-run: only a sample environment file is created; the firewall is not modified.") });
    } else {
      const firewall = runLanFirewall('ensure', { root: ROOT, port, program: process.execPath });
      if (!firewall.ok) {
        // LAN no longer dies with the firewall. The rule is best-effort: the
        // firewall may be off entirely (then phones already connect) or the
        // rule may just need one elevated confirmation later. Keep LAN enabled
        // in the written config and point the operator to the Manager's
        // a one-click “Open firewall for mobile” instead of silently
        // degrading the whole install to loopback-only.
        firewallWarning = firewall.message;
        log(bi(`قانون فایروال LAN ساخته نشد؛ نصب با دسترسی LAN ادامه می‌یابد. دلیل: ${firewall.message}`, `The LAN firewall rule was not created; the install continues with LAN access. Reason: ${firewall.message}`), 'warn');
        stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'warn', {
          message: bi(`قانون فایروال ساخته نشد (${firewall.message}) اما نصب با دسترسی LAN ادامه می‌یابد. اگر گوشی به سامانه وصل نشد، بعد از نصب در «Pishkan Manager» دکمهٔ «📱 باز کردن فایروال برای موبایل» را بزنید (فقط یک تأیید Windows لازم دارد).`, `The firewall rule was not created (${firewall.message}) but the install continues with LAN access. If a phone cannot reach the system, press “📱 Open firewall for mobile” in Pishkan Manager after the install (only one Windows confirmation is needed).`),
          stepProgress: 100,
        });
      } else {
        stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'ok', {
          message: bi('فایروال فقط Private/LocalSubnet را مجاز و Public/Domain را مسدود می‌کند.', "The firewall allows only Private/LocalSubnet and blocks Public/Domain."), stepProgress: 100,
        });
      }
    }
  } else if (wasLanEnabled) {
    stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'running', { stepProgress: 10 });
    if (DRY_RUN) {
      stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'skip', { message: bi('dry-run: قانون فایروال موجود دست‌نخورده می‌ماند.', "dry-run: the existing firewall rule is left untouched.") });
    } else {
      if (ourServerRunning) {
        const stopped = await managerCommand('stop', ['--json']);
        const stopPayload = JSON.parse(stopped.stdout.split('\n').find((line) => line.startsWith('RESULT_JSON:'))?.slice(12) ?? '{}');
        if (stopped.code !== 0 || !stopPayload.ok) {
          const message = stopPayload.message || bi('سرور قبلی LAN پیش از خاموش‌کردن فایروال متوقف نشد.', "The previous LAN server did not stop before the firewall was turned off.");
          stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'fail', { message });
          throw Object.assign(new Error(message), { step: 'lan', output: tail(stopped.stderr || stopped.stdout, 20) });
        }
      }
      const firewall = runLanFirewall('remove', { root: ROOT, port: Number(existing.PORT || port), program: process.execPath });
      if (!firewall.ok) {
        firewallWarning = firewall.message;
        log(bi(`توجه: ${firewall.message} سرویس در تنظیم جدید فقط روی loopback اجرا خواهد شد.`, `Note: ${firewall.message} the service will run on loopback only with the new setting.`), 'warn');
        stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'warn', { message: bi('اتصال LAN خاموش شد؛ حذف قانون فایروال به دسترسی Administrator نیاز دارد.', "LAN access is off; removing the firewall rule requires Administrator privileges.") });
      } else {
        stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), 'ok', { message: firewall.message, stepProgress: 100 });
      }
    }
  } else {
    stepEvent('lan', bi('دسترسی شبکه محلی', "Local network (LAN) access"), DRY_RUN ? 'skip' : 'skip', {
      message: DRY_RUN ? bi('dry-run: دسترسی پیش‌فرض loopback حفظ شد.', "dry-run: the default loopback access is kept.") : bi('پیش‌فرض امن؛ برنامه فقط روی همین رایانه در دسترس است.', "Secure default; the app is only reachable on this PC."),
    });
  }

  const values = {
    NODE_ENV: 'development',
    DB_DRIVER: 'sqlite',
    SQLITE_FILE: database.replace(/\\/g, '/'),
    HOST: lan.host,
    LAN_ACCESS: lan.value,
    PORT: String(port),
    // APP_URL/API_URL stay loopback: browser requests use same-origin relative
    // paths. External Zarinpal callbacks use a separately configured public HTTPS base.
    APP_URL: `http://127.0.0.1:${port}`,
    API_URL: `http://127.0.0.1:${port}`,
    ZARINPAL_CALLBACK_BASE_URL: existing.ZARINPAL_CALLBACK_BASE_URL || '',
    CORS_ORIGINS: `http://127.0.0.1:${port}`,
    COOKIE_SECURE: 'false',
    APP_ENCRYPTION_KEY: existing.APP_ENCRYPTION_KEY || randomHex(32),
    UPLOAD_DIR: (existing.UPLOAD_DIR || uploadDir(ROOT)).replace(/\\/g, '/'),
    BACKUP_DIR: (existing.BACKUP_DIR || backupDir(ROOT)).replace(/\\/g, '/'),
    // Replace the old basename-only default (which collided across copied ZIPs)
    // after stopping it; leave intentionally customised pipes alone.
    PISHKAN_CONTROL_PIPE: process.platform === 'win32' &&
      (existing.PISHKAN_CONTROL_PIPE || '').toLowerCase() === legacyWindowsControlPipePath(ROOT).toLowerCase()
      ? controlPipePath(ROOT) : (existing.PISHKAN_CONTROL_PIPE || controlPipePath(ROOT)),
    DEMO_MODE: existing.DEMO_MODE || 'false',
    LOG_LEVEL: existing.LOG_LEVEL || 'info',
    // The local app is one machine and every automated check (installer verify,
    // Manager “workflow test”) logs in several times per run from the same IP.
    // The shared default of 15 logins / 5 minutes is too tight here: three runs
    // in a row end with “too many login attempts”. 60 keeps brute-force
    // protection meaningful while letting a human retry the checks.
    AUTH_LOGIN_RATE_LIMIT: existing.AUTH_LOGIN_RATE_LIMIT || '60',
  };

  // A dry run still writes the configuration file: it is the cheapest way to
  // prove the generated file is valid, and it creates no database or build.
  {
    upsertEnvFile(file, values, {
      header: [
        bi('# Pishkan — تنظیمات محلی Windows (تولیدشده با نصب‌کننده گرافیکی)', "# Pishkan — local Windows settings (generated by the graphical installer)"),
        bi('# این فایل رازدار است: هرگز آن را در Git یا فضای اشتراکی قرار ندهید.', "# This file is secret: never commit it to Git or share it."),
        bi('# بازنویسی دستی مجاز است؛ نصب‌کننده مقادیر موجود را حفظ می‌کند.', "# Editing by hand is fine; the installer preserves existing values."),
        '',
      ],
    });
  }
  for (const dir of ['uploads/incoming', 'uploads/private/originals', 'uploads/private/optimized', 'uploads/private/previews',
    'uploads/public', 'backups', 'logs']) {
    fs.mkdirSync(path.join(dataDir(ROOT), dir), { recursive: true });
  }
  stepEvent('env', bi('آماده‌سازی تنظیمات محلی', "Prepare local settings"), 'ok', {
    message: bi(`${reinstall ? 'تنظیمات موجود بازبینی شد' : 'فایل تنظیمات ساخته شد'} · پورت ${port} · ${lan.enabled ? 'LAN با فایروال محدود' : 'فقط loopback'}`, `${reinstall ? 'Existing settings reviewed' : 'Environment file created'} · port ${port} · ${lan.enabled ? 'LAN with restricted firewall' : 'loopback only'}`),
    detail: file,
    stepProgress: 100,
  });
  return {
    port, file, values, reinstall, database,
    lanAccess: lan.enabled,
    mobileUrls: process.platform === 'win32' && lan.enabled && !DRY_RUN ? privateLanUrls(port) : [],
    firewallWarning,
  };
}

function countInstalledPackages(nodeModules) {
  let count = 0;
  const read = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === '.bin' || entry.name === '.cache') continue;
      if (entry.name.startsWith('@')) {
        read(path.join(dir, entry.name), depth);
        continue;
      }
      if (fs.existsSync(path.join(dir, entry.name, 'package.json'))) count += 1;
      if (depth < 1 && fs.existsSync(path.join(dir, entry.name, 'node_modules'))) {
        read(path.join(dir, entry.name, 'node_modules'), depth + 1);
      }
    }
  };
  read(nodeModules, 0);
  return count;
}

function expectedPackageCount() {
  const lock = readJson(path.join(ROOT, 'package-lock.json'), null);
  if (!lock?.packages) return 0;
  // Only top-level packages: nested copies live under node_modules/<pkg>/node_modules/…
  return Object.keys(lock.packages).filter((key) => {
    if (!key.startsWith('node_modules/')) return false;
    const parts = key.split('/').slice(1);
    return parts.length === 1 || (parts.length === 2 && parts[0].startsWith('@'));
  }).length;
}

async function stepDependencies({ forceClean = false, recovery = false } = {}) {
  const nodeModules = path.join(ROOT, 'node_modules');
  const expected = expectedPackageCount();
  if (SKIP_DEPS) {
    stepEvent('deps', bi('دانلود وابستگی‌ها', "Download dependencies"), 'skip', { message: bi('با درخواست کاربر رد شد', "Skipped at the user’s request") });
    return;
  }
  // A package count cannot prove that this version's dependencies are present.
  // Always let npm reconcile the workspace and lockfile, including build-time
  // dependencies; reuse the npm cache/tree on repairs rather than deleting it.
  const installed = countInstalledPackages(nodeModules);
  if (DRY_RUN) {
    stepEvent('deps', bi('دانلود وابستگی‌ها', "Download dependencies"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return;
  }

  const hasLock = fs.existsSync(path.join(ROOT, 'package-lock.json'));
  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  // Home connections drop; npm's default is 2 retries and a 5 minute timeout,
  // which is not enough for 670 packages on a slow line. These flags make npm
  // keep trying instead of failing the whole installation.
  const npmNetwork = [
    '--no-audit', '--no-fund', '--loglevel=error', '--include=dev', '--include=optional', '--ignore-scripts=false',
    '--fetch-retries=5', '--fetch-retry-mintimeout=5000', '--fetch-retry-maxtimeout=120000',
    '--fetch-timeout=300000',
  ];
  // `npm ci` is appropriate on a fresh install (or one explicit recovery);
  // on an existing install, npm install preserves and repairs the tree/cache.
  let mode = hasLock && (forceClean || installed === 0) ? 'ci' : 'install';
  let npmArgs = [mode, ...npmNetwork];
  const attempts = 3;
  stepEvent('deps', bi('دانلود وابستگی‌ها', "Download dependencies"), 'running', {
    message: bi(`${recovery ? 'بازسازی وابستگی‌های ناقص' : 'بررسی و همگام‌سازی وابستگی‌ها'} · npm ${mode} · ${expected || '?'} بسته`, `${recovery ? 'Rebuilding incomplete dependencies' : 'Verifying and syncing dependencies'} · npm ${mode} · ${expected || '?'} package(s)`),
    stepProgress: 1,
  });

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const timer = setInterval(() => {
      const done = countInstalledPackages(nodeModules);
      const ratio = expected ? Math.min(done / expected, 0.98) : 0.5;
      stepEvent('deps', bi('دانلود وابستگی‌ها', "Download dependencies"), 'running', {
        append: false,
        message: bi(`${done}${expected ? ` از ${expected}` : ''} بسته · ${formatBytes(dirSizeBytes(nodeModules))}`, `${done}${expected ? ` of ${expected}` : ''} package(s) · ${formatBytes(dirSizeBytes(nodeModules))}`),
        stepProgress: Math.round(ratio * 100),
        progress: recovery ? completedWeight : Math.round(completedWeight + (WEIGHTS.deps ?? 0) * ratio),
      });
    }, 900);

    const result = await runProcess(npmCommand, npmArgs, {
      shell: process.platform === 'win32',
      timeoutMs: 45 * 60 * 1000,
      onLine: (line) => {
        if (/ERR!|error|warn EBADENGINE/i.test(line)) log(line.slice(0, 300), 'warn');
      },
    });
    clearInterval(timer);
    const extracted = countInstalledPackages(nodeModules);

    if (result.code === 0) {
      // Verify the installed dependency graph instead of assuming a successful
      // npm exit or a large folder means the workspace is complete.
      const validation = await runProcess(npmCommand, ['ls', '--all', '--include=dev', '--include=optional', '--parseable', '--loglevel=error'], {
        shell: process.platform === 'win32', timeoutMs: 5 * 60 * 1000,
      });
      if (validation.code !== 0) {
        throw Object.assign(new Error(bi(`بررسی وابستگی‌ها ناموفق بود: ${tail(validation.stderr || validation.stdout, 12)}`, `Verifying dependencies failed: ${tail(validation.stderr || validation.stdout, 12)}`)), {
          step: 'deps', command: 'npm ls --all --include=dev --include=optional', exitCode: validation.code,
          output: tail(validation.stderr || validation.stdout, 40),
        });
      }
      stepEvent('deps', bi('دانلود وابستگی‌ها', "Download dependencies"), 'ok', {
        message: bi(`${extracted} بسته بررسی و همگام شد · ${formatBytes(dirSizeBytes(nodeModules))}`, `${extracted} package(s) verified and synced · ${formatBytes(dirSizeBytes(nodeModules))}`),
        stepProgress: 100,
      });
      return;
    }
    const hint = result.timedOut
      ? bi('زمان دانلود به پایان رسید', "The download timed out")
      : /ETIMEDOUT|ENOTFOUND|ECONNRESET|network|EAI_AGAIN/i.test(result.stderr + result.stdout)
        ? bi('اتصال شبکه قطع شد', "The network connection dropped")
        : bi('npm با خطا تمام شد', "npm exited with an error");
    // A package-lock.json that does not match package.json makes `npm ci` refuse
    // to run (EUSAGE). That is a package defect, not a network problem: retrying
    // the same command cannot succeed, but `npm install` repairs the tree.
    if (mode === 'ci' && /EUSAGE|can only install with an existing package-lock|npm ci can only/i.test(result.stderr + result.stdout)) {
      log(bi('package-lock.json با package.json هم‌خوان نیست؛ به‌جای npm ci از npm install استفاده می‌شود.', "package-lock.json is out of sync with package.json; using npm install instead of npm ci."), 'warn');
      mode = 'install';
      npmArgs = [mode, ...npmNetwork];
      continue;
    }
    if (attempt < attempts) {
      const waitMs = attempt * 4000;
      log(bi(`${hint}. تلاش ${attempt} از ${attempts} ناموفق بود؛ ${waitMs / 1000} ثانیه بعد دوباره تلاش می‌شود.`, `${hint}. Attempt ${attempt} of ${attempts} failed; retrying in ${waitMs / 1000} second(s).`), 'warn');
      emit({ type: 'retry', id: 'deps', attempt, attempts, waitMs, message: hint });
      stepEvent('deps', bi('دانلود وابستگی‌ها', "Download dependencies"), 'running', {
        append: false, message: bi(`تلاش دوباره ${attempt + 1} از ${attempts}`, `Retry ${attempt + 1} of ${attempts}`), stepProgress: 5,
      });
      await sleep(waitMs);
      continue;
    }
    throw Object.assign(new Error(bi(`${hint}: ${tail(result.stderr || result.stdout, 12) || `کد خروج ${result.code}`}`, `${hint}: ${tail(result.stderr || result.stdout, 12) || `exit code ${result.code}`}`)), {
      step: 'deps',
      command: `${npmCommand} ${npmArgs.join(' ')}`,
      exitCode: result.code,
      output: tail(result.stderr || result.stdout, 40),
    });
  }
}

function buildOutputForError(result) {
  return [result.stderr, result.stdout].filter(Boolean).join('\n');
}

async function stepBuild() {
  if (SKIP_BUILD) {
    stepEvent('build', bi('ساخت نسخه اجرایی', "Build the runnable bundle"), 'skip', { message: bi('با درخواست کاربر رد شد', "Skipped at the user’s request") });
    return;
  }
  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  if (DRY_RUN) {
    stepEvent('build', bi('ساخت نسخه اجرایی', "Build the runnable bundle"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return;
  }
  stepEvent('build', bi('ساخت نسخه اجرایی', "Build the runnable bundle"), 'running', { message: bi('API در حال ساخت است', "Building the API"), stepProgress: 10 });
  let repairedDependencies = false;
  for (const [index, workspace] of ['apps/api', 'apps/web'].entries()) {
    const build = () => runProcess(npmCommand, ['run', 'build', '--workspace', workspace], {
      shell: process.platform === 'win32',
      timeoutMs: 30 * 60 * 1000,
      onLine: (line) => {
        if (/error/i.test(line)) log(line.slice(0, 300), 'warn');
      },
    });
    let result = await build();
    // npm's dependency graph can still look valid when files inside a package
    // are damaged. For missing-module build failures only, do one clean rebuild
    // of node_modules and retry. Never override an explicit --skip-deps.
    const buildOutput = `${result.stdout}\n${result.stderr}`;
    if (result.code !== 0 && !SKIP_DEPS && !repairedDependencies && fs.existsSync(path.join(ROOT, 'package-lock.json')) &&
        /TS2307: Cannot find module|TS7016: Could not find a declaration file|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find package|Could not resolve/i.test(buildOutput)) {
      repairedDependencies = true;
      log(bi('بسته‌ای در زمان ساخت پیدا نشد؛ وابستگی‌ها یک‌بار از نو نصب و ساخت دوباره اجرا می‌شود. داده‌ها و پایگاه داده دست‌نخورده می‌مانند.', "No package was found during the build; installing dependencies once from scratch and rebuilding. Data and the database remain untouched."), 'warn');
      await stepDependencies({ forceClean: true, recovery: true });
      result = await build();
    }
    if (result.code !== 0) {
      throw Object.assign(new Error(bi(`ساخت ${workspace} ناموفق بود: ${tail(buildOutputForError(result), 12)}`, `Building ${workspace} failed: ${tail(buildOutputForError(result), 12)}`)), {
        step: 'build', command: `npm run build --workspace ${workspace}`, exitCode: result.code,
        output: tail(buildOutputForError(result), 40),
      });
    }
    stepEvent('build', bi('ساخت نسخه اجرایی', "Build the runnable bundle"), 'running', {
      append: false,
      message: bi(`${workspace} ساخته شد`, `${workspace} built`),
      stepProgress: (index + 1) * 50,
    });
  }
  const apiIndex = path.join(ROOT, 'apps/api/dist/index.js');
  const webIndex = path.join(ROOT, 'apps/web/dist/index.html');
  if (!fs.existsSync(apiIndex) || !fs.existsSync(webIndex)) {
    throw Object.assign(new Error(bi('خروجی ساخت پیدا نشد (apps/api/dist یا apps/web/dist)', "Build output not found (apps/api/dist or apps/web/dist)")), { step: 'build' });
  }
  stepEvent('build', bi('ساخت نسخه اجرایی', "Build the runnable bundle"), 'ok', {
    message: bi(`API و رابط کاربری ساخته شد · ${formatBytes(dirSizeBytes(path.join(ROOT, 'apps/web/dist')))}`, `API and UI built · ${formatBytes(dirSizeBytes(path.join(ROOT, 'apps/web/dist')))}`),
    stepProgress: 100,
  });
}

async function stepDatabase(config) {
  stepEvent('database', bi('ایجاد و مهاجرت پایگاه داده', "Create and migrate the database"), 'running', { stepProgress: 10 });
  const database = config.database;
  const existed = fs.existsSync(database);
  const sqliteFlag = ['--experimental-sqlite'];
  if (DRY_RUN) {
    stepEvent('database', bi('ایجاد و مهاجرت پایگاه داده', "Create and migrate the database"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return;
  }
  const result = await runProcess(process.execPath, [...sqliteFlag, 'dist/cli/seed.js', '--catalog-only'], {
    cwd: path.join(ROOT, 'apps/api'),
    env: { ...readEnvFile(config.file), PISHKAN_ENV_FILE: config.file },
    timeoutMs: 10 * 60 * 1000,
  });
  if (result.code !== 0) {
    const output = tail(result.stderr || result.stdout, 20);
    const reason = /database disk image is malformed|SQLITE_CORRUPT|file is not a database/i.test(output)
      ? bi('پایگاه داده قابل خواندن یا سالم نیست؛ فایل‌ها را حذف نکنید و پشتیبان سالم را بررسی کنید', "The database is unreadable or unhealthy; do not delete any files, check a good backup")
      : /SQLITE_CANTOPEN|EACCES|permission/i.test(output)
      ? bi('دسترسی به فایل پایگاه داده ممکن نیست', "The database file cannot be accessed")
      : /SQLITE_BUSY|locked/i.test(output)
        ? bi('پایگاه داده در حال استفاده است (سرور دیگری در حال اجراست)', "The database is in use (another server is running)")
        : bi('اجرای مهاجرت‌ها ناموفق بود', "Running the migrations failed");
    throw Object.assign(new Error(`${reason}: ${output}`), {
      step: 'database', command: 'node dist/cli/seed.js --catalog-only', exitCode: result.code, output,
    });
  }
  const applied = (result.stdout.match(/\[migrate\] applying/g) ?? []).length;
  const sizeKb = Math.round(fs.statSync(database).size / 1024);
  stepEvent('database', bi('ایجاد و مهاجرت پایگاه داده', "Create and migrate the database"), 'ok', {
    message: bi(`${existed ? 'پایگاه داده موجود به‌روزرسانی شد' : 'پایگاه داده جدید ساخته شد'} · ${applied} مهاجرت جدید · ${sizeKb} KB`, `${existed ? 'Existing database updated' : 'New database created'} · ${applied} new migration(s) · ${sizeKb} KB`),
    detail: database,
    stepProgress: 100,
  });
}

async function stepAdmin(config, job) {
  stepEvent('admin', bi('ایجاد حساب مدیر کل', "Create the super-admin account"), 'running', { stepProgress: 20 });
  const admin = job.admin ?? {};
  const username = String(admin.username ?? '').trim();
  const password = String(admin.password ?? '');
  if (DRY_RUN) {
    stepEvent('admin', bi('ایجاد حساب مدیر کل', "Create the super-admin account"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return { created: false };
  }
  if (!username || !password) {
    // Never finish a «successful» install that nobody can log into. Skipping
    // is only legitimate when an active admin already exists (e.g. a repair
    // run that intentionally left the account untouched).
    const admins = await countExistingAdmins(config.database);
    if (admins > 0) {
      adminMissing = true;
      stepEvent('admin', bi('ایجاد حساب مدیر کل', "Create the super-admin account"), 'skip', {
        message: bi(`اطلاعات مدیر کل داده نشد؛ ${admins} حساب مدیر فعال از قبل وجود دارد و همان معتبر می‌ماند`, `No super-admin details were given; ${admins} active admin account(s) already exist and remain valid`),
      });
      return { created: false };
    }
    stepEvent('admin', bi('ایجاد حساب مدیر کل', "Create the super-admin account"), 'fail', {
      message: bi('هیچ حساب مدیر کلی وجود ندارد و اطلاعات ساخت آن داده نشده است', "No super-admin account exists and no details were given to create one"),
    });
    throw Object.assign(new Error(bi('هیچ حساب مدیر کلی وجود ندارد و اطلاعات ساخت آن داده نشده است؛ در پنجرهٔ نصب بخش «حساب مدیر کل» (نام، نام کاربری و رمز عبور) را کامل کنید و نصب را دوباره اجرا کنید.', "No super-admin account exists and no details were given to create one; in the install window complete the “Super-admin account” section (name, username and password) and run the install again.")), { step: 'admin' });
  }
  const result = await runProcess(
    process.execPath,
    ['--experimental-sqlite', 'dist/cli/create-admin.js', '--username', username, '--stdin', '--upsert',
      '--full-name', String(admin.fullName ?? bi('مدیر سامانه', "Pishkan Admin")),
      ...(admin.mobile ? ['--mobile', String(admin.mobile)] : [])],
    {
      cwd: path.join(ROOT, 'apps/api'),
      env: { ...readEnvFile(config.file), PISHKAN_ENV_FILE: config.file },
      input: `${password}\n`,
      timeoutMs: 120_000,
    },
  );
  const output = `${result.stdout}\n${result.stderr}`.trim();
  if (result.code !== 0) {
    const reason = /username-taken/.test(output)
      ? bi('این نام کاربری برای حساب دیگری (غیرمدیر) ثبت شده است؛ نام کاربری دیگری برای مدیر کل انتخاب کنید', "This username is registered to another (non-admin) account; choose another username for the super-admin")
      : /حداقل|ترکیبی/.test(output) ? bi('رمز عبور با سیاست امنیتی سازگار نیست', "The password does not meet the security policy") : bi('ایجاد حساب مدیر ناموفق بود', "Creating the admin account failed");
    throw Object.assign(new Error(`${reason}: ${tail(output, 8)}`), {
      step: 'admin', command: 'node dist/cli/create-admin.js --username … --stdin', exitCode: result.code, output: tail(output, 40),
    });
  }
  const updated = /account updated/i.test(output);
  const verified = !updated && /account verified/i.test(output);
  const created = !updated && !verified && /created/i.test(output) && !/already exists/i.test(output);
  stepEvent('admin', bi('ایجاد حساب مدیر کل', "Create the super-admin account"), 'ok', {
    message: updated
      ? bi(`حساب مدیر کل «${username}» از قبل وجود داشت؛ رمز عبور آن به رمز واردشده تغییر کرد تا ورود با همین اطلاعات ممکن باشد`, `The super-admin «${username}» already existed; its password was changed to the one you entered so sign-in with these details works`)
      : verified
        ? bi(`حساب مدیر کل «${username}» از قبل با همین رمز عبور وجود داشت`, `The super-admin «${username}» already existed with the same password`)
        : created
          ? bi(`حساب «${username}» با نقش مدیر کل ساخته شد`, `The account «${username}» was created with the super-admin role`)
          : bi(`حساب مدیر کل «${username}» آمادهٔ ورود است`, `The super-admin «${username}» is ready to sign in`),
    stepProgress: 100,
  });
  return { created, updated, verified, username };
}

async function managerCommand(command, extra = []) {
  return runProcess(process.execPath, [path.join(MODULE_DIR, 'manager.mjs'), command, '--root', ROOT, ...extra], {
    timeoutMs: 180_000,
  });
}

async function stepStart(config) {
  stepEvent('start', bi('راه‌اندازی سرویس‌ها', "Start the services"), 'running', { stepProgress: 10 });
  if (NO_START) {
    stepEvent('start', bi('راه‌اندازی سرویس‌ها', "Start the services"), 'skip', { message: bi('با درخواست کاربر رد شد', "Skipped at the user’s request") });
    return;
  }
  if (DRY_RUN) {
    stepEvent('start', bi('راه‌اندازی سرویس‌ها', "Start the services"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return;
  }
  const result = await managerCommand('start', ['--json']);
  const payload = JSON.parse(result.stdout.split('\n').find((line) => line.startsWith('RESULT_JSON:'))?.slice(12) ?? '{}');
  if (result.code !== 0 || !payload.ok) {
    throw Object.assign(new Error(payload.error || payload.message || bi(`راه‌اندازی ناموفق بود: ${tail(result.stderr || result.stdout, 10)}`, `Start failed: ${tail(result.stderr || result.stdout, 10)}`)), {
      step: 'start', command: 'node windows/lib/manager.mjs start', exitCode: result.code,
      output: tail(result.stderr || result.stdout, 40),
    });
  }
  serverStartedHere = true;
  if (config.lanAccess && Array.isArray(payload.mobileUrls)) config.mobileUrls = payload.mobileUrls;
  const mobileText = config.lanAccess
    ? (payload.mobileUrls?.length ? bi(` · آدرس موبایل: ${payload.mobileUrls.join('، ')}`, ` · Mobile address(es): ${payload.mobileUrls.join(', ')}`) : bi(' · LAN فعال است؛ ابتدا این رایانه را به Wi‑Fi دفتر وصل کنید و Manager را تازه‌سازی کنید.', " · LAN is enabled; first connect this PC to the office Wi‑Fi and refresh the Manager."))
    : bi(' · دسترسی شبکه خاموش و محدود به همین رایانه است.', " · Network access is off and limited to this PC.");
  stepEvent('start', bi('راه‌اندازی سرویس‌ها', "Start the services"), 'ok', {
    message: bi(`سرور روی ${payload.url ?? `http://127.0.0.1:${config.port}`} پاسخ می‌دهد${mobileText}`, `The server answers on ${payload.url ?? `http://127.0.0.1:${config.port}`}${mobileText}`),
    stepProgress: 100,
  });
}

async function stepVerify(config, job) {
  if (DRY_RUN) {
    stepEvent('verify', bi('آزمون نهایی نصب', "Final install verification"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return { checks: [], steps: [] };
  }
  stepEvent('verify', bi('آزمون نهایی نصب', "Final install verification"), 'running', { stepProgress: 5 });
  const url = `http://127.0.0.1:${config.port}`;
  const mode = RUN_WORKFLOW ? 'workflow' : 'core';
  const verifyArgs = [
    path.join(MODULE_DIR, 'verify.mjs'), '--mode', mode, '--url', url, '--env', config.file, '--root', ROOT,
  ];
  // Without an admin account the application is installed but cannot be used.
  // The installer only warns in that case (a human can create the account
  // later); a *wrong* installation still fails on every other check.
  if (adminMissing) verifyArgs.push('--allow-missing-admin');
  // Always prove the installer-entered credentials can actually log in — not
  // only in workflow mode. An install that «succeeds» while the typed admin
  // password does not work is the exact failure this guards against. The
  // password travels via the environment, never the process argv.
  const adminUser = String(job.admin?.username ?? '').trim();
  const adminPass = String(job.admin?.password ?? '');
  const verifyEnv = !adminMissing && adminUser && adminPass
    ? { PISHKAN_ADMIN_USER: adminUser, PISHKAN_ADMIN_PASS: adminPass }
    : {};
  const result = await runProcess(process.execPath, verifyArgs, {
    env: verifyEnv,
    timeoutMs: 10 * 60 * 1000,
    onLine: (line) => {
      if (line.startsWith('[PASS]') || line.startsWith('[FAIL]') || line.startsWith('[STEP]')) {
        stepEvent('verify', bi('آزمون نهایی نصب', "Final install verification"), 'running', {
          append: false, message: line.replace(/^\[\w+\]\s*/, ''), stepProgress: 40,
        });
      }
    },
  });
  const payload = JSON.parse(result.stdout.split('\n').find((line) => line.startsWith('RESULT_JSON:'))?.slice(12) ?? '{}');
  if (result.code !== 0 || !payload.ok) {
    const failed = (payload.failed ?? []).join(' | ') || tail(result.stderr, 10);
    throw Object.assign(new Error(bi(`آزمون نهایی ناموفق بود: ${failed}`, `The final verification failed: ${failed}`)), {
      step: 'verify', command: `node windows/lib/verify.mjs --mode ${mode}`, exitCode: result.code,
      output: tail(result.stderr, 40), details: payload.failed,
    });
  }
  const passed = (payload.checks ?? []).filter((c) => c.ok).length;
  stepEvent('verify', bi('آزمون نهایی نصب', "Final install verification"), 'ok', {
    message: bi(`${passed} بررسی و ${payload.steps?.length ?? 0} گام گردش‌کار تأیید شد`, `${passed} check(s) and ${payload.steps?.length ?? 0} workflow step(s) verified`),
    stepProgress: 100,
  });
  return payload;
}

/**
 * Sign in and open the public link, at the very end of the install.
 *
 * Ordering matters: the server must already be running and verified, because
 * hosting a tunnel to a port nothing listens on produces a link that answers
 * 502. This step therefore runs after `stepVerify`.
 *
 * Sign-in is interactive by design. The browser opens on the operator's own
 * screen and the CLI blocks until they finish; there is nothing to automate
 * here and any attempt to would be storing somebody's Microsoft credentials.
 * If the browser cannot open (a locked-down session), the device-code flow is
 * offered instead.
 */
async function stepTunnelHost(config, job, tool) {
  if (job.tunnel !== true) {
    stepEvent('tunnelhost', bi('لینک عمومی (Dev Tunnel)', "Public link (Dev Tunnel)"), 'skip', { message: bi('انتشار اینترنتی خاموش است.', "Internet publishing is off.") });
    return { enabled: false };
  }
  if (!tool.ok) {
    stepEvent('tunnelhost', bi('لینک عمومی (Dev Tunnel)', "Public link (Dev Tunnel)"), 'warn', {
      message: bi('ابزار تونل آماده نشد؛ نصب بدون لینک عمومی ادامه می‌یابد.', "The tunnel tool was not ready; the install continues without the public link."),
      stepProgress: 100,
    });
    return { enabled: false, reason: 'tool-unavailable' };
  }
  if (DRY_RUN) {
    stepEvent('tunnelhost', bi('لینک عمومی (Dev Tunnel)', "Public link (Dev Tunnel)"), 'skip', { message: bi('حالت آزمایشی (dry-run)', "Dry run") });
    return { enabled: false, dryRun: true };
  }

  // The title and message here are what the operator reads while a browser
  // window is (or should be) opening. They must say what to do, not just that
  // something is happening: this is the only blocking interactive step in the
  // whole install, and it happens after everything else already succeeded.
  stepEvent('tunnelhost', bi('ورود به حساب مایکروسافت', "Sign in to the Microsoft account"), 'running', {
    message: bi('یک پنجرهٔ مرورگر برای ورود باز می‌شود؛ همان‌جا وارد شوید. اگر باز نشد، آدرس چاپ‌شده در گزارش پایین را دستی باز کنید.', "A browser window opens for sign-in; sign in there. If it does not open, open the printed address from the report below manually."),
    stepProgress: 5,
  });
  let login = loginStatus(ROOT);
  if (!login.loggedIn) {
    // A window with no browser cannot complete the default flow; the caller may
    // have asked for the device-code variant explicitly.
    const useDevice = job.tunnelLogin === 'device';
    const attempt = useDevice
      ? await loginDeviceCode(ROOT, { log: (message) => log(message) })
      : await loginInteractive(ROOT, { log: (message) => log(message) });
    if (attempt.ok) {
      login = { loggedIn: true, account: attempt.account };
    } else {
      stepEvent('tunnelhost', bi('ورود به حساب مایکروسافت', "Sign in to the Microsoft account"), 'warn', {
        message: attempt.message,
        detail: bi('بدون ورود، لینک عمومی ساخته نمی‌شود. نصب کامل است و می‌توانید بعداً از Pishkan Manager دکمهٔ «فعال‌سازی لینک عمومی» را بزنید.', "Without sign-in, the public link is not created. The install is complete; you can press “Enable public link” in Pishkan Manager later."),
        stepProgress: 100,
      });
      return { enabled: false, reason: 'login-failed', message: attempt.message };
    }
  }
  stepEvent('tunnelhost', bi('ورود به حساب مایکروسافت', "Sign in to the Microsoft account"), 'ok', {
    message: login.account ? bi(`وارد شد: ${login.account}`, `Signed in as: ${login.account}`) : bi('ورود تأیید شد.', "Sign-in verified."),
    stepProgress: 30,
  });

  stepEvent('tunnelhost', bi('ساخت و راه‌اندازی تونل', "Build and start the tunnel"), 'running', { stepProgress: 40 });
  const ensured = ensureTunnel(ROOT, { port: config.port, log: (message) => log(message) });
  if (!ensured.ok) {
    stepEvent('tunnelhost', bi('ساخت و راه‌اندازی تونل', "Build and start the tunnel"), 'warn', {
      message: ensured.message, stepProgress: 100,
    });
    return { enabled: false, reason: ensured.step, message: ensured.message };
  }
  const hosted = await startHosting(ROOT, { port: config.port, log: (message) => log(message) });
  if (!hosted.ok) {
    // A warning, not a failure. Everything the customer actually needs — the
    // app, the database, the admin account, the LAN address — is installed and
    // verified by this point. Aborting the whole install because a third-party
    // relay did not answer would throw away a working deployment, so the
    // manager is left as the way to retry.
    stepEvent('tunnelhost', bi('ساخت و راه‌اندازی تونل', "Build and start the tunnel"), 'warn', {
      message: hosted.message,
      detail: bi('نصب سامانه کامل و سالم است؛ فقط لینک عمومی ساخته نشد. از Pishkan Manager دوباره تلاش کنید.', "The system install is complete and healthy; only the public link was not created. Retry from Pishkan Manager."),
      stepProgress: 100,
    });
    return { enabled: false, reason: 'host-failed', message: hosted.message };
  }

  // Write the three settings the public origin needs. Doing it here, after the
  // URL exists, is what makes this atomic: there is no window where the app is
  // configured for HTTPS but no URL has been issued yet.
  // Pass whatever the freshly written .env already allowed so a hand-added
  // origin (custom domain, extra LAN address) is not dropped by turning the
  // tunnel on.
  const existingOrigins = String(config.values.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  const overrides = tunnelEnvOverrides({
    publicUrl: hosted.publicUrl,
    port: config.port,
    lanAccess: config.lanAccess,
    enabled: true,
    extraOrigins: [...existingOrigins, ...(config.mobileUrls ?? []).map((url) => url.replace(/\/$/, ''))],
  });
  upsertEnvFile(config.file, { ...config.values, ...overrides }, {
    header: [
      bi('# Pishkan — تنظیمات محلی Windows (تولیدشده با نصب‌کننده گرافیکی)', "# Pishkan — local Windows settings (generated by the graphical installer)"),
      bi('# این فایل رازدار است: هرگز آن را در Git یا فضای اشتراکی قرار ندهید.', "# This file is secret: never commit it to Git or share it."),
      bi('# بازنویسی دستی مجاز است؛ نصب‌کننده مقادیر موجود را حفظ می‌کند.', "# Editing by hand is fine; the installer preserves existing values."),
      bi('# TUNNEL_* فقط برای نمایش/آزمون است؛ برای بهره‌برداری واقعی از دامنهٔ خودتان استفاده کنید.', "# TUNNEL_* is for demo/test only; use your own domain for real production use."),
      '',
    ],
  });
  // COOKIE_SECURE/CORS_ORIGINS are read at boot, so the running server must be
  // recycled once for the tunnel to be usable for login. If that restart fails
  // the install is still usable locally and the link still serves pages, but
  // signing in through it will fail — say so instead of claiming success.
  log(bi('تنظیمات عمومی نوشته شد؛ سرور برای اعمال آن یک بار دوباره راه‌اندازی می‌شود.', "Public settings were written; the server restarts once to apply them."));
  const restarted = await managerCommand('restart', ['--json']);
  const restartPayload = JSON.parse(restarted.stdout.split('\n').find((line) => line.startsWith('RESULT_JSON:'))?.slice(12) ?? '{}');
  if (restarted.code !== 0 || !restartPayload.ok) {
    stepEvent('tunnelhost', bi('ساخت و راه‌اندازی تونل', "Build and start the tunnel"), 'warn', {
      message: bi(`لینک ساخته شد (${hosted.publicUrl}) ولی سرور دوباره راه‌اندازی نشد؛ ورود از لینک تا راه‌اندازی مجدد کار نمی‌کند.`, `The link was created (${hosted.publicUrl}) but the server did not restart; sign-in via the link will not work until a restart.`),
      detail: hosted.publicUrl,
      stepProgress: 100,
    });
    return {
      enabled: true,
      degraded: true,
      publicUrl: hosted.publicUrl,
      inspectUrl: hosted.inspectUrl,
      account: hosted.account,
      tunnelName: hosted.tunnelName,
    };
  }

  stepEvent('tunnelhost', bi('ساخت و راه‌اندازی تونل', "Build and start the tunnel"), 'ok', {
    message: bi(`لینک عمومی آماده است: ${hosted.publicUrl}`, `Public link is ready: ${hosted.publicUrl}`),
    detail: hosted.publicUrl,
    stepProgress: 100,
  });
  return {
    enabled: true,
    publicUrl: hosted.publicUrl,
    inspectUrl: hosted.inspectUrl,
    account: hosted.account,
    tunnelName: hosted.tunnelName,
  };
}

/* ---------------------------------- main ---------------------------------- */

async function main() {
  let job;
  try {
    job = await readJobFromStdin();
  } catch (error) {
    // A malformed job must still end with a machine-readable result: the GUI
    // reads it to show a Persian message instead of a Node stack trace.
    const message = error?.message ?? String(error);
    log(message, 'error');
    const detail = {
      ok: false,
      failedAt: new Date().toISOString(),
      root: ROOT,
      step: 'job',
      stepTitle: bi('تنظیمات نصب', "Install settings"),
      message,
      hints: [bi('تنظیمات را دوباره در پنجرهٔ نصب وارد کنید یا نصب متنی را با PishkanSetup.cmd /console اجرا کنید.', "Re-enter the settings in the install window, or run the text install with PishkanSetup.cmd /console.")],
    };
    if (!DRY_RUN) {
      try { writeJson(errorReportPath(ROOT), detail); } catch { /* ignore */ }
    }
    emit({ type: 'result', ok: false, error: detail, durationMs: Date.now() - startedAt.getTime() });
    process.exit(1);
  }
  log(bi(`نصب Pishkan در «${ROOT}» آغاز شد.`, `Pishkan install started in «${ROOT}».`));

  let config;
  let checks = null;
  try {
    validateJobShape(job);
    checks = await stepChecks(job);
    await stepStopExisting();
    await checkExistingDatabase(job);
    await stepClean(job);
    config = await stepEnv(job);
    // The tunnel tool is fetched here — after the config, before the slow
    // dependency install — so a blocked download surfaces in the first minute
    // instead of after ten minutes of npm. The order also matches the sidebar
    // numbering the operator is watching.
    const tunnelTool = await stepTunnelTool(job);
    await stepDependencies();
    await stepBuild();
    // A different copy could have started while dependencies were installed.
    await stepStopExisting();
    await checkExistingDatabase(job);
    await stepDatabase(config);
    await stepAdmin(config, job);
    await stepStart(config);
    const verification = await stepVerify(config, job);
    // Last, because a tunnel to a port nothing listens on is a link that 502s.
    const tunnel = await stepTunnelHost(config, job, tunnelTool);

    const report = {
      ok: true,
      installedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      root: ROOT,
      url: `http://127.0.0.1:${config.port}`,
      adminLoginUrl: `http://127.0.0.1:${config.port}/login-admin`,
      port: config.port,
      lanAccess: config.lanAccess,
      mobileUrls: config.mobileUrls,
      firewallWarning: config.firewallWarning || null,
      envFile: config.file,
      database: config.database,
      databaseDriver: 'sqlite',
      dataDir: dataDir(ROOT),
      admin: job.admin?.username ? { username: job.admin.username, createdByInstaller: true } : null,
      steps: events.steps.filter((s) => ['ok', 'skip', 'warn'].includes(s.status)),
      verification: { checks: verification.checks?.length ?? 0, steps: verification.steps?.length ?? 0 },
      preflight: checks ? { items: checks.items?.length ?? 0, warnings: checks.warnings ?? [] } : null,
      // The public link, when the operator asked for one. Present only after a
      // successful sign-in and host; absent (not null) otherwise so the GUI's
      // finish page can simply test for it.
      ...(tunnel?.enabled ? {
        tunnel: {
          publicUrl: tunnel.publicUrl,
          inspectUrl: tunnel.inspectUrl,
          account: tunnel.account,
          tunnelName: tunnel.tunnelName,
          degraded: Boolean(tunnel.degraded),
          note: bi('این لینک برای نمایش و آزمایش است. مایکروسافت SLA نمی‌دهد و سقف ماهانه دارد.', "This link is for demo and test. Microsoft gives no SLA and enforces monthly caps."),
        },
      } : {}),
      node: process.versions.node,
      platform: process.platform,
      artifacts: {
        log: logFile(ROOT),
        errorLog: errorLogFile(ROOT),
        credentialsNote: bi('گذرواژه مدیر کل در هیچ فایلی ذخیره نمی‌شود.', "The super-admin password is not stored in any file."),
      },
    };
    if (!DRY_RUN) writeJson(installReportPath(ROOT), report);
    emit({ type: 'result', ok: true, report, durationMs: report.durationMs });
    process.exit(0);
  } catch (error) {
    // A half-finished installation must not leave a server running: otherwise the
    // next attempt finds the port busy, silently moves to another port and the
    // user ends up with two servers and a report that says “success”.
    let stoppedServer = false;
    if (serverStartedHere && !DRY_RUN) {
      try {
        const result = await managerCommand('stop', ['--json']);
        stoppedServer = result.code === 0;
        if (stoppedServer) log(bi('سرور نیمه‌کارهٔ این نصب پس از خطا متوقف شد.', "This install’s half-finished server was stopped after the error."));
      } catch { /* best effort: the report below still explains the failure */ }
    }
    const detail = {
      ok: false,
      failedAt: new Date().toISOString(),
      root: ROOT,
      stoppedServer,
      step: error?.step ?? events.steps.at(-1)?.id ?? 'unknown',
      stepTitle: [...events.steps].reverse().find((entry) => entry.id === error?.step)?.title
        ?? ({ clean: bi('توقف سرویس‌ها و پاک‌سازی', "Stop services and clean up"), database: bi('بررسی پایگاه داده', "Database check") }[error?.step])
        ?? events.steps.at(-1)?.title ?? '',
      message: error?.message ?? String(error),
      command: error?.command ?? null,
      exitCode: error?.exitCode ?? null,
      output: error?.output ?? null,
      hints: [
        bi('اتصال شبکه و دسترسی به registry.npmjs.org را بررسی کنید.', "Check the network connection and access to registry.npmjs.org."),
        bi('اگر پورت اشغال است، پورت دیگری در صفحه نصب انتخاب کنید.', "If the port is taken, pick another port on the install page."),
        bi('برای جزئیات کامل، فایل گزارش خطا را باز کنید.', "Open the error report file for full details."),
      ],
      durationMs: Date.now() - startedAt.getTime(),
    };
    if (!DRY_RUN) {
      try { writeJson(errorReportPath(ROOT), detail); } catch { /* disk full etc. */ }
    }
    stepEvent(detail.step, detail.stepTitle || bi('خطا', "Error"), 'fail', { message: detail.message });
    emit({ type: 'result', ok: false, error: detail, durationMs: detail.durationMs });
    process.exit(1);
  }
}

main().catch((error) => {
  process.stderr.write(`fatal: ${error?.stack ?? error}\n`);
  process.exit(2);
});
