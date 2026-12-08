import { id } from '../../lib/crypto.js';
import { one, run, nowIso } from '../../db/index.js';
import { HttpError } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import { createBackup } from './backup.js';
import { maybeTransferBackup } from './backup-external.js';
import { pruneLocalBackups } from './backup-local-retention.js';

type Job = { id: string; owner_id: string; status: string; progress: number; message: string; error: string | null; backup_id: string | null; transfer_json: string | null; updated_at: string };

export async function startBackupJob(actor: { id: string; name: string }, note: string | undefined, ip?: string): Promise<string> {
  const jobId = id('bjob');
  await run("INSERT INTO backup_jobs (id, owner_id, status, progress, message, updated_at) VALUES (?, ?, 'running', 0, ?, ?)",
    [jobId, actor.id, 'در انتظار شروع پشتیبان‌گیری', nowIso()]);
  const update = async (progress: number, message: string) => {
    await run("UPDATE backup_jobs SET progress = ?, message = ?, updated_at = ? WHERE id = ? AND status = 'running'", [progress, message, nowIso(), jobId]);
  };
  const heartbeat = setInterval(() => { void run("UPDATE backup_jobs SET updated_at = ? WHERE id = ? AND status = 'running'", [nowIso(), jobId]).catch(() => undefined); }, 15_000);
  heartbeat.unref?.();
  void (async () => {
    try {
      const backup = await createBackup(actor, note, { progress: update, deferRetention: true });
      await run('UPDATE backup_jobs SET backup_id = ?, updated_at = ? WHERE id = ?', [backup.id, nowIso(), jobId]);
      await writeAudit({ actorId: actor.id, actorName: actor.name, action: 'backup.create', entityType: 'backup', entityId: backup.id, after: { filename: backup.filename, size: backup.size }, ip }).catch(() => undefined);
      await update(75, 'در حال انتقال و بازخوانی مقصدهای خارجی، در صورت فعال بودن');
      const transfer = await maybeTransferBackup(backup.id);
      await run("UPDATE backup_local_managed SET state = 'verified' WHERE backup_id = ? AND state = 'pending'", [backup.id]);
      await update(90, 'در حال بررسی و پاک‌سازی ایمن نسخه‌های قدیمی محلی');
      const local = transfer && (transfer.failed > 0 || transfer.retentionError)
        ? { pruned: 0, error: 'به دلیل خطای انتقال یا پاک‌سازی خارجی، نسخه‌های محلی حذف نشدند.' }
        : await pruneLocalBackups(backup.id);
      const failure = transfer && transfer.failed > 0 ? 'نسخهٔ محلی ساخته شد ولی انتقال خارجی ناموفق بود.' : transfer?.retentionError ?? local.error;
      await run('UPDATE backup_jobs SET status = ?, progress = ?, message = ?, error = ?, transfer_json = ?, updated_at = ? WHERE id = ?',
        [failure ? 'warning' : 'done', 100, failure ?? 'پشتیبان‌گیری و مراحل پس از آن پایان یافت.', failure ?? null, JSON.stringify({ transfer, localRetention: local }), nowIso(), jobId]);
    } catch (error) {
      const message = error instanceof HttpError ? error.message : 'پشتیبان‌گیری ناموفق بود؛ فضای دیسک، دسترسی و وضعیت سرویس را بررسی کنید.';
      await run("UPDATE backup_jobs SET status = 'failed', message = ?, error = ?, updated_at = ? WHERE id = ?", [message, message, nowIso(), jobId]).catch(() => undefined);
    } finally { clearInterval(heartbeat); }
  })();
  return jobId;
}

export async function readBackupJob(jobId: string, ownerId: string) {
  const job = await one<Job>('SELECT * FROM backup_jobs WHERE id = ? AND owner_id = ?', [jobId, ownerId]);
  if (!job) return null;
  const stale = job.status === 'running' && Date.now() - Date.parse(job.updated_at) > 90_000;
  return { id: job.id, status: stale ? 'interrupted' : job.status, progress: job.progress,
    message: stale ? 'وضعیت عملیات نامشخص است؛ سرویس و فهرست نسخه‌ها را بررسی کنید.' : job.message,
    error: job.error, backupId: job.backup_id, result: job.transfer_json ? JSON.parse(job.transfer_json) : null };
}
