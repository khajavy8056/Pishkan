import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { env } from '../../env.js';
import { q, one, run, nowIso, closeDb } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { getBool, getNumber, getString } from '../settings/service.js';
import { badRequest, notFound } from '../../http/errors.js';
import { prepareSqliteRestoreCandidate } from './sqlite-restore-preflight.js';

const exec = promisify(execFile);
const uploadChecklistHelper = fileURLToPath(new URL('../../../../../scripts/lib/backup-upload-check.py', import.meta.url));

export interface BackupRow {
  id: string;
  filename: string;
  size: number;
  checksum: string | null;
  location: string | null;
  uploads_filename?: string | null;
  uploads_size?: number;
  uploads_checksum?: string | null;
  uploads_compared?: number | null;
  uploads_changed?: number | null;
  encryption_key_fingerprint?: string | null;
  status: string;
  note: string | null;
  created_at: string;
}

function backupDir(): string {
  try {
    fs.mkdirSync(env.backupDir, { recursive: true, mode: 0o700 });
    fs.accessSync(env.backupDir, fs.constants.W_OK | fs.constants.X_OK);
    return env.backupDir;
  } catch {
    throw badRequest('مسیر پشتیبان‌گیری برای سرویس قابل نوشتن نیست؛ مدیر سرور باید مالکیت و دسترسی مسیر پشتیبان را بررسی کند. هیچ تغییری اعمال نشد.');
  }
}

function backupPath(filename: string, location = backupDir()): string {
  if (!filename || path.basename(filename) !== filename) throw badRequest('نام فایل پشتیبان نامعتبر است.');
  const root = path.resolve(location);
  const target = path.resolve(root, filename);
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw badRequest('مسیر فایل پشتیبان نامعتبر است.');
  return target;
}

/** Keep old records readable after moving the default API directory. */
export function backupStorageRoot(backup: Pick<BackupRow, 'filename' | 'location'>, current = env.backupDir, legacy = current === '/var/backups/pishkan/app' ? '/var/backups/pishkan' : ''): string {
  if (backup.location) return backup.location;
  if (legacy && !fs.existsSync(backupPath(backup.filename, current)) && fs.existsSync(backupPath(backup.filename, legacy))) return legacy;
  return current;
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

/** Keep connection passwords out of command arguments and child-process errors. */
function dumpConnection(raw: string): { url: string; variables: NodeJS.ProcessEnv } {
  let uri: URL;
  try { uri = new URL(raw); } catch { throw new Error('تنظیم اتصال پایگاه داده برای پشتیبان‌گیری معتبر نیست.'); }
  if (!['postgres:', 'postgresql:'].includes(uri.protocol)) throw new Error('تنظیم اتصال پایگاه داده برای پشتیبان‌گیری معتبر نیست.');
  const password = uri.searchParams.getAll('password').at(-1) ?? (uri.password ? decodeURIComponent(uri.password) : undefined);
  const sslPassword = uri.searchParams.getAll('sslpassword').at(-1);
  uri.password = '';
  uri.searchParams.delete('password');
  uri.searchParams.delete('sslpassword');
  return { url: uri.toString(), variables: { ...process.env, ...(password !== undefined ? { PGPASSWORD: password } : {}), ...(sslPassword !== undefined ? { PGSSLPASSWORD: sslPassword } : {}) } };
}

/** Archive application code only, never the working directory wholesale.
 * A deployment can also contain databases, customer uploads, .env files and
 * private keys. Do not follow symlinks or include unknown file types. */
export async function createCodeArchive(root: string, target: string): Promise<void> {
  const files: string[] = [];
  const visit = (relative: string) => {
    const full = path.join(root, relative);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(full); } catch { return; }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full)) {
        if (!name.startsWith('.')) visit(path.join(relative, name));
      }
    } else if (stat.isFile() && /\.(?:ts|js|sql)$/.test(relative)) files.push(relative);
  };
  for (const directory of ['src', 'dist', 'migrations']) visit(directory);
  for (const file of ['package.json', 'tsconfig.json']) {
    try { if (fs.lstatSync(path.join(root, file)).isFile()) files.push(file); } catch { /* optional */ }
  }
  if (!files.length) throw new Error('No application code found');
  fs.closeSync(fs.openSync(target, 'wx', 0o600));
  try {
    await exec('tar', ['-czf', target, '-C', root, '--', ...files], { timeout: 10 * 60_000 });
    fs.chmodSync(target, 0o600);
  } catch (error) {
    try { fs.rmSync(target, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

/** Internal continuity marker only; not an assertion that all historical data
 * in the snapshot was ever encrypted with this key. Never include it in DTOs. */
export function backupKeyFingerprint(key: string): string | null {
  return key.length >= 32 ? crypto.createHmac('sha256', key).update('pishkan-backup-key-continuity-v1').digest('hex') : null;
}

class VerificationFailure extends Error {}

/** Retry only a failed read-back, not configuration errors or failures that may
 * have occurred after an externally visible side effect. Every attempt creates
 * fresh filenames; the failed artifacts remain recorded for investigation. */
export async function createBackup(
  actor: { id: string; name: string },
  note?: string,
  opts?: { dbOnly?: boolean; safety?: boolean; deferRetention?: boolean; progress?: (progress: number, message: string) => Promise<void> },
): Promise<BackupRow> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await createBackupOnce(actor, note, opts);
    } catch (error) {
      if (!(error instanceof VerificationFailure)) throw error;
      if (attempt === 1) await opts?.progress?.(10, 'بازخوانی ناموفق بود؛ تلاش مجدد در حال انجام است.');
      if (attempt === 2) throw badRequest(`بررسی صحت پس از دو تلاش ناموفق بود: ${error.message} نسخه‌های نامعتبر برای بررسی حفظ شدند.`);
    }
  }
  throw new Error('Unreachable backup retry state');
}

/** Create one database backup record with an optional paired uploads & code archive. */
async function createBackupOnce(
  actor: { id: string; name: string },
  note?: string,
  opts?: { dbOnly?: boolean; safety?: boolean; deferRetention?: boolean; progress?: (progress: number, message: string) => Promise<void> },
): Promise<BackupRow> {
  const dir = backupDir();
  const backupId = id('bak');
  const keyFingerprint = backupKeyFingerprint(env.encryptionKey);
  const suffix = `${stamp()}-${crypto.randomBytes(4).toString('hex')}`;
  const filename = `pishkan-${suffix}.${env.dbDriver === 'postgres' ? 'dump' : 'db'}`;
  const target = backupPath(filename, dir);
  const dbOnly = Boolean(opts?.dbOnly);
  const includeUploads = !dbOnly && (await getBool('backup.include_uploads'));
  if (!dbOnly && !includeUploads) throw badRequest('برای ساخت نسخه پشتیبان کامل، گزینه «شامل فایل‌های مدارک» را فعال کنید.');
  if (includeUploads) {
    try {
      const stat = fs.lstatSync(env.uploadDir);
      if (!stat.isDirectory() || stat.isSymbolicLink() || path.resolve(env.uploadDir) === path.parse(path.resolve(env.uploadDir)).root) throw new Error('Invalid upload directory');
      fs.accessSync(env.uploadDir, fs.constants.R_OK | fs.constants.X_OK);
      const relativeBackup = path.relative(fs.realpathSync(env.uploadDir), fs.realpathSync(dir));
      if (relativeBackup === '' || (!relativeBackup.startsWith(`..${path.sep}`) && relativeBackup !== '..' && !path.isAbsolute(relativeBackup))) {
        throw badRequest('مسیر پشتیبان نباید داخل پوشهٔ فایل‌های سامانه باشد.');
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'HttpError') throw error;
      throw badRequest('پوشهٔ فایل‌های سامانه پیدا نشد یا قابل خواندن نیست؛ پشتیبان کامل ساخته نشد. مسیر و اتصال فضای ذخیره‌سازی را بررسی کنید.');
    }
  }
  const uploadsFilename = includeUploads ? `pishkan-uploads-${suffix}.tar.gz` : null;
  const uploadsTarget = uploadsFilename ? backupPath(uploadsFilename, dir) : null;
  let size = 0;
  let checksum: string | null = null;
  let uploadsSize = 0;
  let uploadsChecksum: string | null = null;
  let uploadsCompared: number | null = null;
  let uploadsChanged: number | null = null;
  let codeFilename: string | null = null;
  let codeChecksum: string | null = null;
  let ownsTarget = false;
  let ownsUploads = false;

  try {
    await opts?.progress?.(10, 'در حال تهیهٔ نسخهٔ پایگاه داده');
    fs.closeSync(fs.openSync(target, 'wx', 0o600));
    ownsTarget = true;
    if (env.dbDriver === 'postgres') {
      try {
        const connection = dumpConnection(env.databaseUrl);
        await exec(env.pgDumpBin, ['--format=custom', `--file=${target}`, '--no-password', `--dbname=${connection.url}`], { timeout: 10 * 60_000, env: connection.variables });
      } catch (error: any) {
        if (error?.code === 'ENOENT') {
          throw new Error('ابزار pg_dump روی سرور پیدا نشد. بسته postgresql-client هم‌نسخه با سرور را نصب کنید یا مسیر آن را در PG_DUMP_BIN تنظیم کنید.');
        }
        if (/server version mismatch|aborting because of server version/i.test(String(error?.stderr ?? error?.message ?? ''))) {
          throw new Error('نسخه pg_dump از نسخه سرور PostgreSQL قدیمی‌تر است. postgresql-client هم‌نسخه (یا جدیدتر) نصب کنید یا PG_DUMP_BIN را به باینری مناسب اشاره دهید.');
        }
        if (/permission denied|access is denied/i.test(String(error?.stderr ?? ''))) {
          throw new Error('سرویس اجازه نوشتن در مسیر پشتیبان را ندارد؛ مدیر سرور باید دسترسی مسیر را اصلاح کند.');
        }
        throw new Error('پشتیبان پایگاه داده ساخته نشد. اتصال، فضای دیسک و دسترسی مسیر پشتیبان را در سرور بررسی کنید.');
      }
    } else {
      if (!fs.existsSync(env.sqliteFile)) throw new Error('فایل پایگاه داده پیدا نشد.');
      const { sqliteSnapshot } = await import('../../db/index.js');
      await sqliteSnapshot(target);
    }
    size = fs.statSync(target).size;
    checksum = await hashFile(target);

    if (includeUploads && uploadsTarget) {
      await opts?.progress?.(30, 'در حال ثبت فهرست و ساخت آرشیو فایل‌ها');
      let retryableUploadFailure = false;
      try {
        const uploadRoot = fs.lstatSync(env.uploadDir);
        if (!uploadRoot.isDirectory() || uploadRoot.isSymbolicLink()) throw new Error('Upload directory missing or unsafe');
        fs.closeSync(fs.openSync(uploadsTarget, 'wx', 0o600));
        ownsUploads = true;
        // Snapshot metadata, not customer content, before archiving. Compare
        // archived bytes only to files that remained unchanged during capture.
        const checklistDir = fs.mkdtempSync(path.join(dir, '.upload-check-'));
        try {
          const checklist = path.join(checklistDir, 'manifest.json');
          await exec('python3', [uploadChecklistHelper, 'capture', env.uploadDir, checklist], { timeout: 10 * 60_000 });
          try {
            await exec('tar', ['-czf', uploadsTarget, '-C', env.uploadDir, '.'], { timeout: 10 * 60_000 });
          } catch (error: any) {
            // GNU tar exit 1 signals files changed while it was reading; retry
            // the capture instead of labelling concurrent use as corruption.
            retryableUploadFailure = error?.code === 1;
            throw error;
          }
          await opts?.progress?.(50, 'در حال تطبیق فایل‌های ثابت و آرشیو');
          const result = await exec('python3', [uploadChecklistHelper, 'verify', env.uploadDir, checklist, uploadsTarget], { timeout: 30 * 60_000 }).catch(error => {
            retryableUploadFailure = error?.code === 2;
            throw error;
          });
          const parsed = JSON.parse(result.stdout) as { compared: number; changed: number };
          if (!Number.isSafeInteger(parsed.compared) || parsed.compared < 0 || !Number.isSafeInteger(parsed.changed) || parsed.changed < 0) throw new Error('Invalid checklist result');
          uploadsCompared = parsed.compared;
          uploadsChanged = parsed.changed;
        } finally { fs.rmSync(checklistDir, { recursive: true, force: true }); }
        uploadsSize = fs.statSync(uploadsTarget).size;
        uploadsChecksum = await hashFile(uploadsTarget);
      } catch (error: any) {
        await run(
          `INSERT INTO backups (id, filename, size, checksum, location, uploads_filename, uploads_size, uploads_checksum, status, note, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 'failed', ?, ?, ?)`,
          [backupId, filename, size, checksum, dir, uploadsFilename, note ?? null, actor.name, nowIso()],
        );
        if (retryableUploadFailure) throw new VerificationFailure('فایل‌ها هنگام برداشت تغییر کردند یا تطبیق فایل‌های ثابت ناموفق بود.');
        throw badRequest('آرشیو مدارک ساخته یا بررسی نشد؛ نسخه پشتیبان کامل نیست و با وضعیت ناموفق ثبت شد. دسترسی و فضای دیسک را بررسی کنید.');
      }
    }

    if (!dbOnly && (await getBool('backup.include_code').catch(() => false))) {
      const candidate = `pishkan-code-${suffix}.tar.gz`;
      const codeTarget = backupPath(candidate, dir);
      const codeRoot = path.resolve(process.cwd());
      try {
        await createCodeArchive(codeRoot, codeTarget);
        codeChecksum = await hashFile(codeTarget);
        codeFilename = candidate;
      } catch { /* optional code archive remains outside automatic cleanup */ }
    }

    await run(
      `INSERT INTO backups (id, filename, size, checksum, location, uploads_filename, uploads_size, uploads_checksum, status, note, created_by, created_at, encryption_key_fingerprint, uploads_compared, uploads_changed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'verifying', ?, ?, ?, ?, ?, ?)`,
      [backupId, filename, size, checksum, dir, uploadsFilename, uploadsSize, uploadsChecksum, note ?? null, actor.name, nowIso(), keyFingerprint, uploadsCompared, uploadsChanged],
    );
  } catch (error) {
    if (error instanceof VerificationFailure) throw error;
    if (!(error instanceof Error && error.name === 'HttpError')) {
      try { if (ownsTarget) fs.rmSync(target, { force: true }); } catch { /* retain metadata if already recorded */ }
      try { if (ownsUploads && uploadsTarget) fs.rmSync(uploadsTarget, { force: true }); } catch { /* best effort */ }
      // Do not expose raw system, subprocess or connection diagnostics to the
      // browser. They may contain paths, SQL credentials or provider output.
      const allowed = [
        'ابزار pg_dump روی سرور پیدا نشد. بسته postgresql-client هم‌نسخه با سرور را نصب کنید یا مسیر آن را در PG_DUMP_BIN تنظیم کنید.',
        'نسخه pg_dump از نسخه سرور PostgreSQL قدیمی‌تر است. postgresql-client هم‌نسخه (یا جدیدتر) نصب کنید یا PG_DUMP_BIN را به باینری مناسب اشاره دهید.',
        'سرویس اجازه نوشتن در مسیر پشتیبان را ندارد؛ مدیر سرور باید دسترسی مسیر را اصلاح کند.',
        'پشتیبان پایگاه داده ساخته نشد. اتصال، فضای دیسک و دسترسی مسیر پشتیبان را در سرور بررسی کنید.',
        'فایل پایگاه داده پیدا نشد.',
      ];
      const message = error instanceof Error && allowed.includes(error.message) ? error.message : 'خطا در ساخت پشتیبان؛ دسترسی و فضای دیسک را بررسی کنید.';
      throw badRequest(`پشتیبان‌گیری کامل نشد: ${message}`);
    }
    throw error;
  }

  // A backup is not restorable or transferable while verification is pending.
  // Keep the old setting for compatibility, but do not let it disable checks.
  // This verifies the produced artifacts, not a point-in-time DB/files match.
  try {
    await opts?.progress?.(65, 'در حال بازخوانی و بررسی ساختار نسخهٔ محلی');
    const verified = dbOnly ? await verifyDatabaseOnly(backupId) : await verifyBackup(backupId);
    if (!verified.ok) throw new VerificationFailure(verified.message);
    await run('UPDATE backups SET status = ? WHERE id = ?', ['ok', backupId]);
  } catch (error) {
    await run('UPDATE backups SET status = ? WHERE id = ?', ['invalid', backupId]).catch(() => undefined);
    if (error instanceof VerificationFailure) throw error;
    if (error instanceof Error && error.name === 'HttpError') throw error;
    throw badRequest('بررسی نسخه پشتیبان ناموفق بود؛ فایل‌ها برای بررسی حفظ شدند.');
  }

  // Only new full regular backups, not restore safety or CLI artifacts, receive
  // explicit provenance and may later be considered for automatic retention.
  if (!dbOnly && !opts?.safety && checksum && uploadsFilename && uploadsChecksum) {
    await run(`INSERT INTO backup_local_managed (backup_id, location, filename, checksum, uploads_filename, uploads_checksum, code_filename, code_checksum, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [backupId, dir, filename, checksum, uploadsFilename, uploadsChecksum, codeFilename, codeChecksum, opts?.deferRetention ? 'pending' : 'verified']);
  }
  return (await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]))!;
}

async function verifyDatabaseOnly(backupId: string): Promise<{ ok: boolean; message: string; checksum?: string }> {
  const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
  if (backup.status === 'verifying' && !backup.checksum) return { ok: false, message: 'مجموع کنترلی پایگاه داده ثبت نشده است.' };
  const file = backupPath(backup.filename, backupStorageRoot(backup));
  if (!fs.existsSync(file)) return { ok: false, message: 'فایل پایگاه داده پشتیبان روی سرور موجود نیست.' };

  const checksum = await hashFile(file);
  if (backup.checksum && checksum !== backup.checksum) {
    return { ok: false, message: 'مجموع کنترلی پایگاه داده با مقدار ثبت‌شده مطابقت ندارد.', checksum };
  }
  const database = await verifyDatabaseDump(backup.filename, file);
  if (!database.ok) return { ok: false, message: database.message, checksum };
  return { ok: true, message: 'پایگاه داده پشتیبان سالم است (این نسخه فقط پایگاه داده را شامل می‌شود).', checksum };
}

async function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function extractUploadsSafely(archive: string, destination: string): Promise<void> {
  const script = String.raw`import pathlib, sys, tarfile, shutil
archive, destination = sys.argv[1:]
root = pathlib.Path(destination).resolve()
root.mkdir(parents=True, exist_ok=True)
with tarfile.open(archive, 'r:gz') as bundle:
    for item in bundle.getmembers():
        if not (item.isdir() or item.isfile()):
            raise SystemExit('Archive contains a link or special file')
        target = (root / item.name).resolve()
        try: target.relative_to(root)
        except ValueError: raise SystemExit('Archive path escapes destination')
        if item.isdir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            source = bundle.extractfile(item)
            if source is None: raise SystemExit('Unable to read archive member')
            with source, target.open('wb') as output: shutil.copyfileobj(source, output)
`;
  await exec('python3', ['-c', script, archive, destination], { timeout: 10 * 60_000 });
}

async function verifyDatabaseDump(filename: string, file: string): Promise<{ ok: boolean; message: string }> {
  if (filename.endsWith('.dump')) {
    try {
      await exec(env.pgRestoreBin, ['--list', file], { timeout: 120_000 });
      return { ok: true, message: 'ساختار dump پایگاه داده قابل خواندن است.' };
    } catch {
      return { ok: false, message: 'فایل pg_dump قابل خواندن نیست.' };
    }
  }
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare('PRAGMA integrity_check').get() as any;
    db.close();
    const ok = row && (row.integrity_check === 'ok' || Object.values(row)[0] === 'ok');
    return { ok: Boolean(ok), message: ok ? 'یکپارچگی پایگاه داده تأیید شد.' : 'بررسی یکپارچگی پایگاه داده ناموفق بود.' };
  } catch {
    return { ok: false, message: 'فایل پایگاه داده قابل باز کردن نیست.' };
  }
}

export async function verifyBackup(backupId: string): Promise<{ ok: boolean; message: string; checksum?: string }> {
  const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
  if (backup.status === 'verifying' && !backup.checksum) return { ok: false, message: 'مجموع کنترلی پایگاه داده ثبت نشده است.' };
  const file = backupPath(backup.filename, backupStorageRoot(backup));
  if (!fs.existsSync(file)) return { ok: false, message: 'فایل پایگاه داده پشتیبان روی سرور موجود نیست.' };

  const checksum = await hashFile(file);
  if (backup.checksum && checksum !== backup.checksum) {
    return { ok: false, message: 'مجموع کنترلی پایگاه داده با مقدار ثبت‌شده مطابقت ندارد.', checksum };
  }
  const database = await verifyDatabaseDump(backup.filename, file);
  if (!database.ok) return { ok: false, message: database.message, checksum };

  if (backup.uploads_filename) {
    const uploads = backupPath(backup.uploads_filename, backupStorageRoot(backup));
    if (!fs.existsSync(uploads)) return { ok: false, message: 'آرشیو مدارک مرتبط با این نسخه پشتیبان موجود نیست.', checksum };
    const uploadsChecksum = await hashFile(uploads);
    if (!backup.uploads_checksum || uploadsChecksum !== backup.uploads_checksum) {
      return { ok: false, message: 'مجموع کنترلی آرشیو مدارک مطابقت ندارد.', checksum };
    }
    try {
      // Match the restore extractor's safety rules: an archive containing a
      // link, special member or escaping path cannot be called restorable.
      const validator = String.raw`import gzip, posixpath, sys, tarfile
# Consume the entire gzip stream so the trailer and CRC are checked too.
with gzip.open(sys.argv[1], 'rb') as stream:
    while stream.read(1024 * 1024): pass
with tarfile.open(sys.argv[1], 'r:gz') as archive:
    for item in archive:
        name = posixpath.normpath(item.name)
        if not (item.isfile() or item.isdir()) or name.startswith('/') or name == '..' or name.startswith('../'):
            raise SystemExit('Unsafe member')
`;
      await exec('python3', ['-c', validator, uploads], { timeout: 120_000 });
    } catch {
      return { ok: false, message: 'آرشیو مدارک خراب یا غیرقابل خواندن است.', checksum };
    }
  } else if (backup.status === 'ok' || backup.status === 'verifying') {
    // New backups with uploads enabled must have a linked archive. Legacy rows
    // predate migration 013 and are explicitly reported as database-only.
    return { ok: false, message: 'این نسخه فقط پایگاه داده را دارد و آرشیو مدارک به آن متصل نیست.', checksum };
  }
  return { ok: true, message: 'پایگاه داده و همه اجزای ثبت‌شدهٔ نسخه پشتیبان سالم هستند.', checksum };
}

export async function listBackups(): Promise<BackupRow[]> {
  return q<BackupRow>('SELECT * FROM backups ORDER BY created_at DESC LIMIT 100');
}

async function removeBackupFiles(backup: BackupRow): Promise<void> {
  const root = backupStorageRoot(backup);
  for (const name of [backup.filename, backup.uploads_filename].filter((value): value is string => Boolean(value))) {
    const file = backupPath(name, root);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

export async function deleteBackup(backupId: string): Promise<void> {
  const { withLocalBackupLease } = await import('./backup-local-retention.js');
  await withLocalBackupLease(async renew => {
    const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
    if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
    const managed = await one<{ state: string }>('SELECT state FROM backup_local_managed WHERE backup_id = ?', [backupId]);
    if (managed?.state === 'pending') throw badRequest('عملیات این نسخه هنوز پایان نیافته است؛ بعداً تلاش کنید.');
    if (backup.status === 'ok' && backup.uploads_filename && backup.uploads_checksum && backup.checksum) {
      const alternatives = await q<BackupRow>("SELECT * FROM backups WHERE id != ? AND status = 'ok' AND uploads_filename IS NOT NULL AND uploads_checksum IS NOT NULL AND checksum IS NOT NULL ORDER BY created_at DESC", [backupId]);
      let found = false;
      for (const other of alternatives) {
        await renew();
        if ((await verifyBackup(other.id).catch(() => ({ ok: false }))).ok) { found = true; break; }
      }
      if (!found) throw badRequest('حذف آخرین نسخهٔ کامل سالم مجاز نیست؛ ابتدا نسخهٔ کامل دیگری بسازید و بررسی کنید.');
    }
    await renew();
    await run("UPDATE backup_local_managed SET state = 'deleting' WHERE backup_id = ? AND state = 'verified'", [backupId]);
    try {
      await removeBackupFiles(backup);
      await run('DELETE FROM backups WHERE id = ?', [backupId]);
      await run('DELETE FROM backup_local_managed WHERE backup_id = ?', [backupId]);
    } catch {
      throw badRequest('حذف یکی از فایل‌های نسخه پشتیبان ناموفق بود؛ رکورد برای پیگیری حفظ شد.');
    }
  });
}

/**
 * Restore a backup. Destructive: the caller must send an explicit confirmation
 * phrase and the admin password; a safety copy of the current state is taken
 * first and the operator is told to restart the service.
 */
export async function restoreBackup(
  backupId: string,
  confirmation: string,
  actor: { id: string; name: string },
): Promise<{ ok: boolean; message: string; safetyBackup?: string }> {
  if (confirmation !== 'RESTORE') {
    throw badRequest('برای بازیابی باید عبارت RESTORE را دقیقاً وارد کنید.');
  }
  if(env.isProd)throw badRequest('بازیابی روی API فعال ایمن نیست. سرویس را متوقف و از pishkan restore با تأیید صریح استفاده کنید.');
  if(env.dbDriver === 'postgres') throw badRequest('بازیابی PostgreSQL از API پشتیبانی نمی‌شود؛ از pishkan restore برای جایگزینی هماهنگ پایگاه داده و مدارک استفاده کنید.');
  const pending = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!pending) throw notFound('نسخه پشتیبان یافت نشد.');
  if (pending.status === 'verifying') throw badRequest('بررسی نسخه پشتیبان هنوز کامل نشده است.');
  const verified=await verifyBackup(backupId);
  if(!verified.ok)throw badRequest('صحت نسخه پشتیبان تأیید نشد؛ بازیابی لغو شد.');
  const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
  const file = backupPath(backup.filename, backupStorageRoot(backup));
  if (!fs.existsSync(file)) throw badRequest('فایل پشتیبان موجود نیست.');

  const safety = await createBackup(actor, 'پشتیبان ایمنی پیش از بازیابی', { safety: true });

  // SQLite restore is prepared completely before replacing either live resource.
  const current = env.sqliteFile;
  const token = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const dbTemp = `${current}.restore-${token}`;
  const dbPrevious = `${current}.pre-restore-${token}`;
  const uploadParent = path.dirname(env.uploadDir);
  fs.mkdirSync(uploadParent, { recursive: true });
  const uploadStage = fs.mkdtempSync(path.join(uploadParent, '.pishkan-uploads-restore-'));
  const uploadPrevious = `${env.uploadDir}.pre-restore-${token}`;
  const hadUploads = fs.existsSync(env.uploadDir);
  let dbMoved = false;
  let dbInstalled = false;
  let uploadsMoved = false;
  let ownsDbTemp = false;

  try {
    fs.closeSync(fs.openSync(dbTemp, 'wx', 0o600));
    ownsDbTemp = true;
    fs.copyFileSync(file, dbTemp);
    // Validate all applied checksums and migrate a disposable copy. A newer,
    // incompatible or broken backup must never replace the current database.
    await prepareSqliteRestoreCandidate(dbTemp);
    if (!backup.uploads_filename) throw badRequest('این نسخه پشتیبان آرشیو مدارک ندارد و برای بازیابی کامل قابل استفاده نیست.');
    await extractUploadsSafely(backupPath(backup.uploads_filename, backupStorageRoot(backup)), uploadStage);
    await closeDb();
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${current}${suffix}`;
      if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
    }
    if (fs.existsSync(current)) { fs.renameSync(current, dbPrevious); dbMoved = true; }
    fs.renameSync(dbTemp, current);
    dbInstalled = true;
    if (hadUploads) { fs.renameSync(env.uploadDir, uploadPrevious); uploadsMoved = true; }
    fs.renameSync(uploadStage, env.uploadDir);
  } catch {
    try { if (fs.existsSync(current) && dbInstalled) fs.rmSync(current, { force: true }); } catch { /* keep recovery path */ }
    try { if (dbMoved && fs.existsSync(dbPrevious)) fs.renameSync(dbPrevious, current); } catch { /* safety backup remains */ }
    try { if (fs.existsSync(env.uploadDir) && uploadsMoved) fs.rmSync(env.uploadDir, { recursive: true, force: true }); } catch { /* keep recovery path */ }
    try { if (uploadsMoved && fs.existsSync(uploadPrevious)) fs.renameSync(uploadPrevious, env.uploadDir); } catch { /* safety backup remains */ }
    throw badRequest(`بازیابی کامل انجام نشد؛ نسخه ایمنی ${safety.filename} حفظ شد.`);
  } finally {
    if (ownsDbTemp) for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(`${dbTemp}${suffix}`, { force: true }); } catch { /* ignore */ }
    }
    try { fs.rmSync(uploadStage, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  try { if (fs.existsSync(dbPrevious)) fs.rmSync(dbPrevious, { force: true }); } catch { /* safetyBackup is retained too */ }
  try { if (fs.existsSync(uploadPrevious)) fs.rmSync(uploadPrevious, { recursive: true, force: true }); } catch { /* safetyBackup is retained too */ }
  return {
    ok: true,
    message: 'پایگاه داده و فایل‌های بارگذاری‌شده بازیابی شدند. سرویس را ری‌استارت کنید تا نشست‌ها و کش‌ها پاک شوند.',
    safetyBackup: safety.filename,
  };
}

/** Last backup metadata for the admin dashboard. */
export async function lastBackup(): Promise<BackupRow | null> {
  return one<BackupRow>('SELECT * FROM backups ORDER BY created_at DESC LIMIT 1');
}

export async function backupStatus() {
  const last = await lastBackup();
  const count = await one<{ c: number }>('SELECT COUNT(*) AS c FROM backups');
  const totals = await one<{ size: number; uploads: number; ok_count: number }>(
    `SELECT COALESCE(SUM(size), 0) AS size, COALESCE(SUM(uploads_size), 0) AS uploads,
            COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok_count FROM backups`,
  );
  const lastOk = await one<BackupRow>("SELECT * FROM backups WHERE status = 'ok' ORDER BY created_at DESC LIMIT 1");
  const enabled = await getBool('backup.enabled');
  const lastOkAt = lastOk?.created_at ?? null;
  const lastOkAgeHours = lastOkAt ? Math.round(((Date.now() - Date.parse(lastOkAt)) / 3_600_000) * 10) / 10 : null;
  const { backupSchedulerState } = await import('./scheduler.js');
  const scheduler = await backupSchedulerState().catch(() => null);
  return {
    enabled,
    schedule: await getString('backup.schedule_cron'),
    destination: await getString('backup.destination'),
    retentionDays: await getNumber('backup.retention_days'),
    retentionMinCount: await getNumber('backup.retention_min_count').catch(() => 3),
    includeUploads: await getBool('backup.include_uploads'),
    total: Number(count?.c ?? 0),
    healthyCount: Number(totals?.ok_count ?? 0),
    totalSize: Number(totals?.size ?? 0) + Number(totals?.uploads ?? 0),
    lastBackupAt: last?.created_at ?? null,
    lastOkAt,
    lastOkAgeHours,
    // With the default daily schedule, no healthy copy for >48h means the
    // office is effectively unprotected and the panel must say so loudly.
    overdue: enabled ? (lastOkAgeHours === null || lastOkAgeHours > 48) : false,
    scheduler,
    last: last ? {
      id: last.id, filename: last.filename, size: Number(last.size), checksum: last.checksum,
      uploadsFilename: last.uploads_filename ?? null, uploadsSize: Number(last.uploads_size ?? 0),
      uploadsChecksum: last.uploads_checksum ?? null, status: last.status,
      complete: Boolean(last.uploads_filename && last.uploads_checksum), createdAt: last.created_at,
    } : null,
  };
}

/** Absolute path of one stored backup part, for the audited download route. */
export async function backupFilePath(backupId: string, part: 'db' | 'uploads'): Promise<{ path: string; filename: string }> {
  const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
  const filename = part === 'uploads' ? backup.uploads_filename : backup.filename;
  if (!filename) throw badRequest(part === 'uploads' ? 'این نسخه آرشیو مدارک ندارد.' : 'نام فایل پایگاه داده ثبت نشده است.');
  const file = backupPath(filename, backupStorageRoot(backup));
  if (!fs.existsSync(file)) throw notFound('فایل نسخه پشتیبان روی سرور موجود نیست.');
  return { path: file, filename };
}

/** Camel-case DTO so API consumers never see raw storage column names. */
export function backupDto(row: BackupRow) {
  return {
    id: row.id,
    filename: row.filename,
    size: Number(row.size),
    checksum: row.checksum,
    uploadsFilename: row.uploads_filename ?? null,
    uploadsSize: Number(row.uploads_size ?? 0),
    uploadsChecksum: row.uploads_checksum ?? null,
    uploadsCompared: row.uploads_compared == null ? null : Number(row.uploads_compared),
    uploadsChanged: row.uploads_changed == null ? null : Number(row.uploads_changed),
    complete: Boolean(row.uploads_filename && row.uploads_checksum),
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
  };
}
