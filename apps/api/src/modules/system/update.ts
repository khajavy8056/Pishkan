import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { env } from '../../env.js';
import { conflict } from '../../http/errors.js';

/**
 * The server updating itself from the repository.
 *
 * ## Why this is a thin wrapper and not an implementation
 *
 * The whole lifecycle already lives in `scripts/pishkan` (backup → verified
 * clone of one commit → `npm ci` + build → migrations → atomic `current`
 * symlink swap → health check → automatic rollback). Re-implementing any of that
 * here would create a second path that can be right while the first is wrong, and
 * an updater is exactly the place where a silent divergence is measured in lost
 * data. So this module does three things only: ask the script what is available,
 * start it, and keep the transcript readable for whoever is watching the panel.
 *
 * ## The three rules that make "update from the web panel" defensible
 *
 *  1. **Root comes from a sudoers grant, never from a password the operator
 *     types.** The installer drops a file that allows the service user to run
 *     exactly three argument-fixed commands as root — `check-update --json`,
 *     `update --json`, and `schedule-update --json`. Scheduling writes the
 *     reviewed SHA to stdin; the root script verifies that it is still the
 *     configured branch tip before creating a persistent timer for that SHA.
 *     The grant does not permit `--no-backup`, `--ref`, or arbitrary arguments.
 *  2. **No URL, no token, nothing to fill in.** The repository address and its
 *     credentials are read from `deploy.conf`/git config by the script. If the
 *     panel ever asks for them, this module is wrong.
 *  3. **The panel survives its own success.** A successful update restarts the
 *     API process, which is the process holding the job. `readJob` therefore
 *     re-derives the outcome from the *release that is live now* rather than
 *     trusting the in-memory state — see `settleAgainstInstall`.
 *
 * On a development checkout (or an install that did not add the sudoers grant)
 * the check still runs — the script is executable without root — but starting is
 * refused with the command to run once by hand. Falling back to a fake "updated"
 * outcome, on the other hand, is the one failure mode worth engineering against: a
 * panel that claims success while nothing moved is worse than a panel that says
 * "not permitted here, run this command".
 */

export type UpdateMode = 'privileged' | 'read-only' | 'unavailable';

export type UpdateCheck = {
  ok: boolean;
  mode: UpdateMode;
  installed?: { version: string; release: string; commit: string };
  target?: { repo: string; branch: string; commit: string; pinnedCommit: string };
  available?: boolean;
  latestVersion?: string;
  safety?: { backupEnabled: boolean; keepReleases: number; freeMb: number; rootRequired: boolean };
  error?: string;
  /** What to do about a non-privileged mode, in one sentence the admin can act on. */
  hint?: string;
};

export type UpdateJob = {
  id: string;
  status: 'scheduled' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';
  startedAt: string;
  scheduledAt?: string;
  finishedAt?: string;
  exitCode?: number | null;
  /** The release we started from — how a restarted server tells success from having been killed. */
  fromCommit: string;
  /** Full SHA approved when a delayed update was scheduled. */
  targetCommit?: string;
  actor: string;
  lines: string[];
};

/** Immediate update transcripts are writable by the unprivileged API process.
 *  They are separate from the root-owned scheduled-update control plane. */
const jobDir = () => path.join(path.dirname(env.uploadDir), 'update-jobs');
const scheduledJobDir = () => path.join(process.env.PISHKAN_CONFIG_DIR || '/etc/pishkan', 'update-jobs');
const JOB_ID_PATTERN = /^update-[0-9]{14}(?:-[a-f0-9]{8})?$/i;
const isUpdateJobId = (id: string) => JOB_ID_PATTERN.test(id);

/** After this long, add an operator hint but never kill an update: it may be
 *  waiting for a real request to drain during the API restart. */
const UPDATE_LONG_RUNNING_WARNING_MS = 20 * 60 * 1000;

let cachedHelper: { bin: string; viaSudo: boolean } | null = null;
const jobs = new Map<string, UpdateJob>();

function runCapture(file: string, args: string[], timeoutMs = 30_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? 1 : 0;
      resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

/** Run the exact sudoers command while sending its reviewed SHA through stdin,
 *  not as an argument (the grant stays argument-exact and permits no --ref). */
function runCaptureInput(
  file: string,
  args: string[],
  input: string,
  timeoutMs = 60_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => { child.kill('SIGTERM'); }, timeoutMs);
    timer.unref();
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-4 * 1024 * 1024); });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4 * 1024 * 1024); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

/**
 * Find the lifecycle script. Installed servers have `/usr/local/bin/pishkan`;
 * a checkout has `scripts/pishkan` a couple of levels up, which is also what a
 * source install symlinked there points at. Searching upward from the cwd keeps
 * both working without a config key nobody would set correctly.
 */
function findHelper(): string | null {
  const candidates = [process.env.PISHKAN_BIN, '/usr/local/bin/pishkan'].filter(Boolean) as string[];
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  let dir = process.cwd();
  for (let depth = 0; depth < 6; depth += 1) {
    const script = path.join(dir, 'scripts', 'pishkan');
    if (fs.existsSync(script)) return script;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Prefer `sudo -n` (the only mode that can restart the service), fall back to
 *  running the script directly so a developer box still gets a real check. */
async function resolveHelper(): Promise<{ bin: string; viaSudo: boolean } | null> {
  if (cachedHelper) return cachedHelper;
  const bin = findHelper();
  if (!bin) return null;
  const privileged = await runCapture('sudo', ['-n', bin, 'check-update', '--json']);
  if (privileged.code === 0 && privileged.stdout.trim().startsWith('{')) {
    cachedHelper = { bin, viaSudo: true };
    return cachedHelper;
  }
  const direct = bin.endsWith('scripts/pishkan')
    ? await runCapture('bash', [bin, 'check-update', '--json'])
    : { code: 1, stdout: '', stderr: '' };
  if (direct.code === 0 && direct.stdout.trim().startsWith('{')) {
    cachedHelper = { bin, viaSudo: false };
    return cachedHelper;
  }
  // Something is installed but neither route answered (no grant yet): report the
  // privileged path, because that is the one the fix has to be applied to.
  cachedHelper = { bin, viaSudo: false };
  return cachedHelper;
}

export const UPDATE_SUDOERS_LINE =
  (user: string, bin = '/usr/local/bin/pishkan') =>
    `${user} ALL=(root) NOPASSWD: ${bin} check-update --json, ${bin} update --json, ${bin} schedule-update --json`;

/** The file the installer writes. Shipped as text so a future agent copies the
 *  same thing instead of improvising a broader grant. */
export const UPDATE_SUDOERS_CONTENT = (user = 'pishkan') => [
  '# Pishkan — allow the API to update the server from the repository, and nothing else.',
  '#',
  '# The argument lists are spelled out on purpose: with `update` and no `--ref`,',
  '# the panel can only move the install to the tip of the configured branch. The',
  '# schedule command reads a reviewed full SHA from stdin and revalidates the tip.',
  '# With no way to pass `--no-backup`, a backup stays mandatory. Do not widen this',
  '# line. If it ever needs to change, change scripts/lib/update-sudoers.sh and',
  '# the check in tools/check_deploy.sh together with it.',
  UPDATE_SUDOERS_LINE(user),
  '',
].join('\n');

function stripAnsi(text: string) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

/** Parse what the script printed, tolerating a leading blank line or a stray warning. */
function parseJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function checkForUpdate(): Promise<UpdateCheck> {
  const helper = await resolveHelper();
  if (!helper) {
    return {
      ok: false,
      mode: 'unavailable',
      error: 'not_installed',
      hint: 'این سامانه با اسکریپت نصب استقرار نیافته است، پس به‌روزرسانی از مخزن در دسترس نیست.',
    };
  }
  const result = helper.viaSudo
    ? await runCapture('sudo', ['-n', helper.bin, 'check-update', '--json'])
    : await runCapture('bash', [helper.bin, 'check-update', '--json']);
  const payload = parseJson(result.stdout);
  if (payload?.error === 'not_installed') {
    return {
      ok: false,
      mode: 'unavailable',
      error: 'not_installed',
      hint: 'این سامانه با اسکریپت نصب (scripts/install.sh) استقرار نیافته است، پس مسیر به‌روزرسانی از مخزن وجود ندارد. '
        + 'در یک محیط توسعه، کد را همان‌طور که عادت دارید با git به‌روز کنید.',
    };
  }
  if (!payload || payload.ok !== true) {
    return {
      ok: false,
      mode: 'unavailable',
      error: typeof payload?.error === 'string' ? payload.error : 'check_failed',
      hint: stripAnsi(result.stderr || result.stdout).trim().slice(0, 400)
        || 'اسکریپت pishkan پاسخ داد ولی خروجی قابل خواندن نبود.',
    };
  }
  const check = payload as unknown as UpdateCheck;
  check.mode = helper.viaSudo ? 'privileged' : 'read-only';
  if (!helper.viaSudo) {
    check.hint = 'به‌روزرسانی از پنل روی این سرور هنوز مجوز ندارد: فایل /etc/sudoers.d/pishkan-update نصب نشده است. '
      + 'اسکریپت نصب این فایل را می‌سازد؛ برای افزودنش به سرورِ فعلی این یک خط را اجرا کنید: '
      + `printf '%s\\n' '${UPDATE_SUDOERS_LINE('pishkan')}' | sudo tee /etc/sudoers.d/pishkan-update >/dev/null && sudo visudo -cf /etc/sudoers.d/pishkan-update`
      + ' — تا آن زمان، به‌روزرسانی با `sudo pishkan update` انجام می‌شود و وضعیت اینجا همان‌طور که هست نمایش داده می‌شود.';
    check.mode = 'read-only';
  }
  return check;
}

function safeUpdateJobId(id: string) {
  if (!isUpdateJobId(id)) throw new Error('Invalid update job ID.');
  return id;
}

function immediateJobFile(id: string) {
  return path.join(jobDir(), `${safeUpdateJobId(id)}.json`);
}

function scheduledJobFile(id: string) {
  return path.join(scheduledJobDir(), `${safeUpdateJobId(id)}.json`);
}

function jobFile(id: string) {
  const scheduled = scheduledJobFile(id);
  return fs.existsSync(scheduled) ? scheduled : immediateJobFile(id);
}

function logFile(id: string) {
  const scheduled = scheduledJobFile(id);
  return path.join(fs.existsSync(scheduled) ? scheduledJobDir() : jobDir(), `${id}.log`);
}

function scheduledStateFile(id: string) {
  return path.join(scheduledJobDir(), `${safeUpdateJobId(id)}.state`);
}

function refreshScheduledJob(job: UpdateJob): UpdateJob {
  if (!job.scheduledAt) return job;
  const state = safeRead(scheduledStateFile(job.id)).trim();
  if (!['running', 'completed', 'failed', 'interrupted', 'cancelled'].includes(state)) {
    return { ...job, status: 'scheduled', lines: readLog(job.id) };
  }
  let finishedAt = job.finishedAt;
  if (['completed', 'failed', 'interrupted', 'cancelled'].includes(state)) {
    try { finishedAt = fs.statSync(scheduledStateFile(job.id)).mtime.toISOString(); } catch { /* optional */ }
  }
  const refreshed: UpdateJob = {
    ...job,
    status: state as UpdateJob['status'],
    finishedAt,
    exitCode: state === 'completed' ? 0 : state === 'failed' ? 1 : job.exitCode,
    lines: readLog(job.id),
  };
  jobs.set(job.id, refreshed);
  return refreshed;
}

/**
 * A running job whose process is gone is not necessarily a failure.
 *
 * The update restarts the very service that is watching it, so on a *successful*
 * run the parent dies mid-flight. The only honest way to settle it is to ask what
 * is installed now and compare it with the commit we started from: a different
 * live release means the swap happened.
 */
async function settleAgainstInstall(job: UpdateJob): Promise<UpdateJob> {
  // Scheduled jobs are managed by a systemd timer and persist their own state;
  // the API process PID is not their owner and must not infer failure mid-run.
  if (job.scheduledAt || job.status !== 'running') return job;
  const alive = (() => {
    const pid = Number(job.actor.match(/(?:^|\s)pid:(\d+)/)?.[1] ?? 0);
    if (!pid) return false;
    try { process.kill(pid, 0); return true; } catch (error) {
      // The updater runs as root; EPERM still proves that the PID exists.
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  })();
  if (alive) return job;

  const check = await checkForUpdate();
  const nowCommit = check.installed?.commit ?? '';
  const moved = Boolean(nowCommit && job.fromCommit && !nowCommit.startsWith(job.fromCommit.slice(0, 12)));
  const next: UpdateJob = {
    ...job,
    status: moved ? 'completed' : 'interrupted',
    finishedAt: job.finishedAt ?? new Date().toISOString(),
    lines: [
      ...job.lines,
      moved
        ? 'سرویس برای فعال‌سازی نسخهٔ تازه راه‌اندازی شد؛ این پنل هم با آن بازنشست. نسخهٔ نصب‌شده تغییر کرد.'
        : 'فرآیند به‌روزرسانی بدون اینکه نسخهٔ فعال عوض شود پایان یافت. لاگ بالا و `journalctl -u pishkan-api` را ببینید.',
    ],
  };
  void persistJob(next);
  jobs.set(next.id, next);
  return next;
}

function persistJob(job: UpdateJob) {
  try {
    fs.mkdirSync(jobDir(), { recursive: true });
    fs.writeFileSync(immediateJobFile(job.id), JSON.stringify({ ...job, lines: undefined }, null, 2));
  } catch { /* the log file is the record of truth; the JSON is a convenience */ }
}

export function runningJob(): UpdateJob | null {
  for (const job of jobs.values()) {
    const refreshed = refreshScheduledJob(job);
    if (refreshed.status === 'running' || refreshed.status === 'scheduled') return refreshed;
  }
  for (const directory of [scheduledJobDir(), jobDir()]) {
    let entries: string[];
    try { entries = fs.readdirSync(directory); } catch { continue; }
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const id = entry.slice(0, -5);
      if (!isUpdateJobId(id)) continue;
      let raw: Record<string, unknown> | null;
      try { raw = parseJson(fs.readFileSync(path.join(directory, entry), 'utf8')); } catch { continue; }
      if (!raw || raw.id !== id) continue;
      let revived: UpdateJob = { ...(raw as unknown as UpdateJob), lines: readLog(id) };
      revived = refreshScheduledJob(revived);
      if (revived.status === 'running' || revived.status === 'scheduled') {
        jobs.set(id, revived);
        return revived;
      }
      jobs.set(id, revived);
    }
  }
  return null;
}

function readLog(id: string): string[] {
  try {
    return stripAnsi(fs.readFileSync(logFile(id), 'utf8')).split('\n').filter(Boolean).slice(-400);
  } catch {
    return [];
  }
}

/**
 * Start an update. `ref` is intentionally not a parameter — see the sudoers note
 * above. Any in-flight job is returned instead of starting a second one, because
 * two concurrent updates race on the same `current` symlink and lose.
 */
export async function startUpdate(actorName: string): Promise<UpdateJob> {
  const candidate = runningJob();
  const existing = candidate ? await settleAgainstInstall(candidate) : null;
  if (existing?.status === 'scheduled') {
    throw conflict('یک به‌روزرسانی برای حدود یک ساعت دیگر زمان‌بندی شده است؛ پیش از آن عملیات دیگری آغاز نکنید.');
  }
  if (existing?.status === 'running') return existing;

  const check = await checkForUpdate();
  if (check.mode !== 'privileged') {
    throw conflict('به‌روزرسانی از پنل روی این سرور فعال نیست. یک‌بار با root مجوز آن را اضافه کنید یا `sudo pishkan update` را اجرا کنید.');
  }
  if (check.target?.pinnedCommit) {
    throw conflict('این نصب به PISHKAN_COMMIT قفل شده است؛ برای به‌روزرسانی از پنل، ابتدا این قفل را از فایل تنظیمات بردارید.');
  }
  if (!check.available) throw conflict('به‌روزرسانی در دسترس نیست؛ نسخهٔ تازه‌ای برای نصب پیدا نشد. وضعیت را دوباره بررسی کنید.');
  if (check.safety && check.safety.backupEnabled === false) {
    throw conflict('پشتیبان‌گیری خودکار در تنظیمات استقرار خاموش است. پیش از به‌روزرسانی آن را روشن کنید (docs/BACKUP-RESTORE.md).');
  }
  const helper = await resolveHelper();
  if (!helper) throw conflict('اسکریپت مدیریت نصب پیدا نشد.');

  const id = `update-${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}`;
  fs.mkdirSync(jobDir(), { recursive: true });
  const out = fs.openSync(logFile(id), 'a');
  const child: ChildProcess = spawn('sudo', ['-n', helper.bin, 'update', '--json'], {
    stdio: ['ignore', out, out],
    detached: true,
  });
  const job: UpdateJob = {
    id,
    status: 'running',
    startedAt: new Date().toISOString(),
    fromCommit: check.installed?.commit ?? '',
    // The PID lets a process that restarted under its own update distinguish an
    // active updater from an interrupted one.
    actor: `${actorName} pid:${child.pid ?? 0}`,
    lines: [],
  };
  persistJob(job);
  jobs.set(id, job);
  child.unref();

  const warningTimer = setTimeout(() => {
    if (job.status !== 'running') return;
    job.lines = [...readLog(id), 'به‌روزرسانی بیش از ۲۰ دقیقه ادامه دارد؛ تا تأیید تخلیهٔ درخواست‌ها، فرایند عمداً متوقف نمی‌شود.'];
    persistJob(job);
  }, UPDATE_LONG_RUNNING_WARNING_MS);
  warningTimer.unref();
  child.on('error', (error) => {
    clearTimeout(warningTimer);
    if (job.status !== 'running') return;
    job.status = 'failed';
    job.exitCode = 1;
    job.finishedAt = new Date().toISOString();
    job.lines = [...readLog(id), `آغاز فرایند updater ناموفق بود: ${error.message}`];
    persistJob(job);
  });
  child.on('exit', (code) => {
    clearTimeout(warningTimer);
    if (job.status !== 'running') return;
    job.status = code === 0 ? 'completed' : 'failed';
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
    job.lines = readLog(id);
    persistJob(job);
    void settleAgainstInstall(job).catch(() => undefined);
  });
  return job;
}

/** Schedule the exact full SHA that the panel just showed for approval. The
 *  sudoers command itself takes no variable arguments; the hash travels on stdin
 *  and the root CLI rejects it if the configured branch tip has moved. */
export async function scheduleUpdate(actorName: string): Promise<UpdateJob> {
  const candidate = runningJob();
  const existing = candidate ? await settleAgainstInstall(candidate) : null;
  if (existing?.status === 'running' || existing?.status === 'scheduled') {
    throw conflict('در حال حاضر یک به‌روزرسانی فوری یا زمان‌بندی‌شده وجود دارد.');
  }

  const check = await checkForUpdate();
  if (check.mode !== 'privileged') {
    throw conflict('زمان‌بندی از پنل روی این سرور فعال نیست؛ مجوز `schedule-update --json` را با `sudo pishkan provision` نصب کنید.');
  }
  if (check.target?.pinnedCommit) {
    throw conflict('این نصب به PISHKAN_COMMIT قفل شده است؛ برای زمان‌بندی از پنل، ابتدا این قفل را از فایل تنظیمات بردارید.');
  }
  if (!check.available) throw conflict('نسخهٔ تازه‌ای برای زمان‌بندی پیدا نشد؛ وضعیت را دوباره بررسی کنید.');
  if (check.safety && check.safety.backupEnabled === false) {
    throw conflict('پشتیبان‌گیری خودکار در تنظیمات استقرار خاموش است. پیش از به‌روزرسانی آن را روشن کنید (docs/BACKUP-RESTORE.md).');
  }
  const approvedCommit = check.target?.commit ?? '';
  if (!/^[a-f0-9]{40}$/i.test(approvedCommit)) {
    throw conflict('commit کامل و تأییدشده برای زمان‌بندی در دسترس نیست؛ وضعیت را دوباره بررسی کنید.');
  }
  const helper = await resolveHelper();
  if (!helper || !helper.viaSudo) throw conflict('مجوز root برای زمان‌بندی به‌روزرسانی در دسترس نیست.');

  fs.mkdirSync(jobDir(), { recursive: true });
  const result = await runCaptureInput(
    'sudo', ['-n', helper.bin, 'schedule-update', '--json'], `${approvedCommit}\n`,
  );
  const payload = parseJson(result.stdout);
  if (result.code !== 0 || payload?.ok !== true) {
    const error = payload?.error === 'stale_commit'
      ? 'شاخه پس از بررسی پنل تغییر کرده است؛ وضعیت را تازه کنید و commit جدید را دوباره تأیید کنید.'
      : payload?.error === 'pinned_install'
        ? 'این نصب به PISHKAN_COMMIT قفل شده است؛ برای زمان‌بندی از پنل، ابتدا این قفل را از فایل تنظیمات بردارید.'
        : stripAnsi(result.stderr || result.stdout).trim().slice(0, 300)
        || 'زمان‌بندی به‌روزرسانی در سرور ممکن نشد.';
    throw conflict(error);
  }
  const id = typeof payload.id === 'string' ? payload.id : '';
  const targetCommit = typeof payload.commit === 'string' ? payload.commit : '';
  const scheduledAt = typeof payload.scheduledAt === 'string' ? payload.scheduledAt : '';
  if (!/^update-[0-9]{14}-[a-f0-9]{8}$/i.test(id)
      || targetCommit.toLowerCase() !== approvedCommit.toLowerCase()
      || Number.isNaN(Date.parse(scheduledAt))) {
    throw conflict('سرور زمان‌بندی را با پاسخ قابل‌تأیید ثبت نکرد؛ بررسی وضعیت زمان‌بندی لازم است.');
  }
  const job = runningJobById(id);
  if (!job || job.status !== 'scheduled') {
    throw conflict('timer ساخته شد اما گزارش job زمان‌بندی در دسترس نیست؛ وضعیت systemd را بررسی کنید.');
  }
  const scheduled: UpdateJob = {
    ...job,
    actor: actorName,
    targetCommit,
    scheduledAt,
    lines: readLog(id),
  };
  jobs.set(id, scheduled);
  return scheduled;
}

export async function getUpdateJob(id: string): Promise<UpdateJob | null> {
  if (!isUpdateJobId(id)) return null;
  const known = jobs.get(id) ?? runningJobById(id);
  if (!known) return null;
  return settleAgainstInstall(refreshScheduledJob(known));
}

export async function getActiveUpdateJob(): Promise<UpdateJob | null> {
  const active = runningJob();
  return active ? settleAgainstInstall(active) : null;
}

function runningJobById(id: string): UpdateJob | null {
  if (!isUpdateJobId(id)) return null;
  const raw = parseJson(safeRead(jobFile(id)));
  if (!raw || raw.id !== id) return null;
  let job: UpdateJob = { ...(raw as unknown as UpdateJob), lines: readLog(id) };
  job = refreshScheduledJob(job);
  jobs.set(id, job);
  return job;
}

function safeRead(file: string) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function updateJobDto(job: UpdateJob) {
  return {
    id: job.id,
    status: job.status,
    startedAt: job.startedAt,
    scheduledAt: job.scheduledAt ?? null,
    targetCommit: job.targetCommit ?? null,
    finishedAt: job.finishedAt ?? null,
    exitCode: job.exitCode ?? null,
    lines: job.lines.slice(-200),
  };
}
