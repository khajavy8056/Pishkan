import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { env } from '../../env.js';
import { nowIso, run } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { HttpError, badRequest } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import { createBackup } from './backup.js';
import { withLocalBackupLease } from './backup-local-retention.js';
import { openAdapter, type ExternalAdapter, type ExternalTarget } from './backup-external.js';
import { readApiBackupRecoveryPhrase } from './backup-recovery-file.js';
import { createPortableBackup, decryptPortableForDrill } from './portable-backup.js';
import { prepareSqliteRestoreCandidate } from './sqlite-restore-preflight.js';

const exec = promisify(execFile);
const helper = (name: string) => fileURLToPath(new URL(`../../../../../scripts/lib/${name}`, import.meta.url));
export type DrillTarget = 'local' | ExternalTarget;
export type DrillStep = { name: string; status: 'done' | 'failed'; message: string };
export type DrillResult = { ok: boolean; target: DrillTarget; backupId?: string; steps: DrillStep[]; message: string };
type Progress = (progress: number, message: string, steps: DrillStep[]) => Promise<void>;

async function digest(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Real, new backup. The registered safety backup is retained and excluded from
 * automatic retention. No existing local/remote backup is ever deleted here. */
export async function runBackupDrill(target: DrillTarget, actor: { id: string; name: string }, progress: Progress = async () => {}): Promise<DrillResult> {
  const steps: DrillStep[] = [];
  let backupId: string | undefined;
  let stage = 'آماده‌سازی';
  let remoteAmbiguous = false;
  let cleanupFailed = false;
  let work: string | undefined;
  let artifact: Awaited<ReturnType<typeof createPortableBackup>> | undefined;
  let adapter: ExternalAdapter | undefined;
  let remotePath: string | undefined;
  let probeName: string | undefined;
  const done = async (name: string, message: string, amount: number) => {
    steps.push({ name, status: 'done', message });
    await progress(amount, message, [...steps]);
  };
  try {
    return await withLocalBackupLease(async () => {
      try {
        // A real independent recovery file is mandatory for any off-site data;
        // no production data is sent to a destination in plaintext.
        const phrase = target === 'local' ? crypto.randomBytes(32).toString('hex') : readApiBackupRecoveryPhrase();
        fs.mkdirSync(env.backupDir, { recursive: true, mode: 0o700 });
        work = fs.mkdtempSync(path.join(env.backupDir, '.restore-drill-'));
        fs.chmodSync(work, 0o700);
        stage = 'ساخت بکاپ کامل';
        await progress(5, 'در حال ساخت نسخهٔ کامل جدید، بدون توقف برنامه', steps);
        const backup = await createBackup(actor, 'نسخهٔ ایمنی ساخته‌شده برای آزمون بازیابی', {
          safety: true, progress: async (value, text) => progress(Math.round(value * 0.35), text, [...steps]),
        });
        backupId = backup.id;
        if (!backup.checksum || !backup.uploads_checksum || !backup.uploads_filename) throw new Error('Incomplete backup');
        await done(stage, `نسخهٔ کامل ${backup.id} ساخته و بازخوانی شد؛ فایل‌های هم‌زمان تغییرکرده: ${backup.uploads_changed ?? 'نامشخص'}.`, 37);
        stage = 'بسته رمزگذاری‌شده';
        artifact = await createPortableBackup(backup.id, phrase);
        const expected = await digest(artifact.path);
        await done(stage, 'بسته با کلید برنامه و عبارت بازیابی ساخته و تأیید شد.', 48);
        let received = path.join(work, 'received.enc');
        if (target === 'local') {
          fs.copyFileSync(artifact.path, received, fs.constants.COPYFILE_EXCL);
          fs.chmodSync(received, 0o600);
        } else {
          stage = 'ارسال و دریافت مقصد';
          await progress(50, 'در حال ارسال فایل رمزگذاری‌شده و دریافت دوباره از مقصد', [...steps]);
          adapter = await openAdapter(target);
          const probe = `pishkan-connection-test-${crypto.randomBytes(16).toString('hex')}.tmp`;
          probeName = probe;
          // A failed upload may have left a partial remote object without an ID.
          remoteAmbiguous = true;
          const uploaded = await adapter.upload(artifact.path, probe);
          remotePath = uploaded.remotePath;
          remoteAmbiguous = false;
          await adapter.downloadProbe(remotePath, received);
        }
        if (await digest(received) !== expected) throw new Error('Downloaded package differs');
        await done(target === 'local' ? 'بازخوانی محلی' : stage, 'فایل ذخیره‌شده دوباره دریافت شد و با نسخهٔ اصلی یکسان است.', 65);
        stage = 'بازکردن و بررسی بسته';
        const archive = path.join(work, 'package.tar.gz');
        await decryptPortableForDrill(received, archive, phrase);
        const extracted = path.join(work, 'extracted');
        fs.mkdirSync(extracted, { mode: 0o700 });
        await exec('python3', [helper('backup-drill-package.py'), archive, extracted, env.dbDriver, backup.checksum, backup.uploads_checksum], { timeout: 30 * 60_000 });
        const key = fs.readFileSync(path.join(extracted, 'application-key'));
        try {
          const expectedKey = Buffer.from(env.encryptionKey, 'utf8');
          try { if (key.length !== expectedKey.length || !crypto.timingSafeEqual(key, expectedKey)) throw new Error('Application key mismatch'); }
          finally { expectedKey.fill(0); }
        } finally { key.fill(0); }
        await done(stage, 'رمزگشایی تأییدشده، کلید برنامه، ساختار و هش هر جزء معتبر است.', 73);
        stage = 'بازیابی جداگانه';
        await progress(75, 'در حال بازیابی پایگاه داده و فایل‌ها در فضای موقت جداگانه', [...steps]);
        const database = path.join(extracted, env.dbDriver === 'postgres' ? 'database.dump' : 'database.sqlite');
        try {
          const response = await exec('python3', [helper('backup-restore-drill.py'), '--driver', env.dbDriver, '--database', database,
            '--uploads', path.join(extracted, 'uploads.tar.gz'), '--scratch-root', env.backupDir,
            '--database-sha256', backup.checksum, '--uploads-sha256', backup.uploads_checksum], { timeout: 2 * 60 * 60_000 });
          const report = JSON.parse(response.stdout) as { ok: boolean; files: number; users: number };
          if (!report.ok || !Number.isSafeInteger(report.files) || !Number.isSafeInteger(report.users)) throw new Error('Invalid drill report');
          if (env.dbDriver === 'sqlite') {
            // Exercise exactly the in-panel preflight on a second private copy.
            const candidate = path.join(work, 'candidate.sqlite');
            fs.copyFileSync(database, candidate, fs.constants.COPYFILE_EXCL);
            await prepareSqliteRestoreCandidate(candidate);
          }
          await done(stage, `پایگاه داده و ${report.files} فایل در فضای جداگانه بازگردانی و بررسی شدند.`, 90);
        } catch (error: any) {
          const code = String(error?.stderr ?? '').trim();
          if (code === 'postgres_server_tools_missing') throw badRequest('ابزار سرور PostgreSQL شامل initdb و pg_ctl نصب نیست؛ برای بازیابی ایزوله، بستهٔ سرور هم‌نسخه را نصب کنید.');
          if (code === 'postgres_cleanup_failed') throw badRequest('توقف پایگاه آزمایشی تأیید نشد؛ مدیر سرور باید فرایند و پوشهٔ .pishkan-pg-drill را بررسی کند.');
          if (code === 'postgres_stage_failed') throw badRequest('بازیابی در خوشهٔ جداگانهٔ PostgreSQL ناموفق بود؛ سازگاری نسخهٔ سرور، فضای دیسک و افزونه‌های dump را بررسی کنید.');
          throw error;
        }
      } catch (error) {
        const message = error instanceof HttpError ? error.message : 'عملیات این مرحله ناموفق بود؛ تنظیمات، دسترسی، فضای دیسک و سلامت نسخه را بررسی کنید.';
        steps.push({ name: stage, status: 'failed', message });
      } finally {
        if (remotePath && adapter) {
          try { await adapter.removeProbe(remotePath); }
          catch { cleanupFailed = true; }
        }
        if (adapter) await adapter.close().catch(() => { cleanupFailed = true; });
        if (artifact) {
          artifact.cleanup();
          if (fs.existsSync(path.dirname(artifact.path))) cleanupFailed = true;
        }
        if (work) {
          try { fs.rmSync(work, { recursive: true, force: true }); }
          catch { cleanupFailed = true; }
        }
        if (remoteAmbiguous || cleanupFailed) steps.push({ name: 'پاک‌سازی', status: 'failed', message: remoteAmbiguous
          ? `نتیجهٔ ارسال نامشخص است؛ ممکن است فایل آزمایشی ${probeName ?? ''} در مقصد باقی مانده باشد.`
          : `پاک‌سازی کامل تأیید نشد؛ مدیر سرور فایل ${probeName ?? 'موقت'}${remotePath?.startsWith('gdrive:') ? ` (${remotePath})` : ''} و فرایند آزمایشی را بررسی کند.` });
        else steps.push({ name: 'پاک‌سازی', status: 'done', message: backupId
          ? 'فایل‌های موقت متعلق به آزمون پاک شدند؛ نسخهٔ ایمنی محلی حفظ شد.'
          : 'فایل‌های موقت متعلق به آزمون پاک شدند؛ نسخهٔ کامل تأییدشده‌ای ثبت نشد.' });
      }
      const ok = steps.every(step => step.status === 'done');
      return { ok, target, backupId, steps, message: ok ? 'آزمون کامل همین مقصد موفق بود؛ داده‌های زنده جایگزین نشدند.' : 'آزمون کامل نبود؛ مرحلهٔ ناموفق را بررسی کنید.' };
    });
  } catch (error) {
    const message = error instanceof HttpError ? error.message : 'شروع آزمون ناموفق بود.';
    return { ok: false, target, backupId, steps: [...steps, { name: stage, status: 'failed', message }], message };
  }
}

export async function startBackupDrill(target: DrillTarget, actor: { id: string; name: string }, ip?: string): Promise<string> {
  const jobId = id('bjob');
  await run("INSERT INTO backup_jobs (id, owner_id, status, progress, message, updated_at) VALUES (?, ?, 'running', 0, ?, ?)",
    [jobId, actor.id, 'شروع آزمون عملی', nowIso()]);
  const heartbeat = setInterval(() => { void run("UPDATE backup_jobs SET updated_at = ? WHERE id = ? AND status = 'running'", [nowIso(), jobId]).catch(() => undefined); }, 15_000);
  heartbeat.unref?.();
  void (async () => {
    try {
      const result = await runBackupDrill(target, actor, async (progress, message, steps) => {
        await run("UPDATE backup_jobs SET progress = ?, message = ?, transfer_json = ?, updated_at = ? WHERE id = ? AND status = 'running'",
          [progress, message, JSON.stringify({ target, steps }), nowIso(), jobId]);
      });
      await run('UPDATE backup_jobs SET status = ?, progress = 100, message = ?, error = ?, backup_id = ?, transfer_json = ?, updated_at = ? WHERE id = ?',
        [result.ok ? 'done' : 'failed', result.message, result.ok ? null : result.message, result.backupId ?? null, JSON.stringify(result), nowIso(), jobId]);
      await writeAudit({ actorId: actor.id, actorName: actor.name, action: 'backup.drill', entityType: 'backup', entityId: result.backupId ?? jobId,
        after: { target, ok: result.ok, failedSteps: result.steps.filter(step => step.status === 'failed').map(step => step.name) }, ip }).catch(() => undefined);
    } catch {
      await run("UPDATE backup_jobs SET status = 'failed', message = ?, error = ?, updated_at = ? WHERE id = ?", ['ثبت نتیجهٔ آزمون ناموفق بود.', 'نتیجه نامشخص است؛ مقصد و فایل‌های موقت را بررسی کنید.', nowIso(), jobId]).catch(() => undefined);
    } finally { clearInterval(heartbeat); }
  })();
  return jobId;
}
