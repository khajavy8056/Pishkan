import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { z } from 'zod';
import { asyncRoute, rateLimit, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, conflict } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { env } from '../env.js';
import { one, q, run, nowIso } from '../db/index.js';
import { listAudit, pruneAudit } from '../modules/audit/service.js';
import {
  backupStatus, createBackup, deleteBackup, listBackups, restoreBackup, verifyBackup,
  backupDto, backupFilePath,
} from '../modules/system/backup.js';
import {
  PACKAGE_MAX_BYTES, stageRestoreUpload, executeRestore, getRestoreJob, discardRestoreJob,
  restoreJobDto, createBackupPackage,
} from '../modules/system/restore-package.js';
import { invalidateSettingsCache } from '../modules/settings/service.js';
import { writeAudit } from '../modules/audit/service.js';
import { logAsync } from '../modules/logging/service.js';
import { getBool, getNumber, getString } from '../modules/settings/service.js';
import { param } from '../http/params.js';
import { lanAccessInfo } from '../lib/server-bind.js';
import { checkForUpdate, startUpdate, scheduleUpdate, getActiveUpdateJob, getUpdateJob, updateJobDto } from '../modules/system/update.js';

export const systemRouter = Router();
systemRouter.use(requireAuth);

systemRouter.get('/status', requirePermission('system.view'), asyncRoute(async (_req, res) => {
  const migrations = await one<{ c: number }>('SELECT COUNT(*) AS c FROM schema_migrations');
  const last = await one<{ name: string; applied_at: string }>('SELECT name, applied_at FROM schema_migrations ORDER BY name DESC LIMIT 1');
  const disk = (() => {
    try {
      const stat = fs.statfsSync('/');
      return { freeGb: Math.round((stat.bfree * stat.bsize) / 1e9 * 10) / 10, totalGb: Math.round((stat.blocks * stat.bsize) / 1e9 * 10) / 10 };
    } catch { return null; }
  })();

  ok(res, {
    version: env.version,
    environment: env.nodeEnv,
    driver: env.dbDriver,
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    migrations: { count: Number(migrations?.c ?? 0), last },
    disk,
    backups: await backupStatus(),
    appUrl: env.appUrl,
    apiUrl: env.apiUrl,
    maintenance: await getBool('maintenance.mode'),
  });
}));

/* -------------------------------- update ---------------------------------- */
/*
 * The panel's «به‌روزرسانی» tab. Everything here defers to `scripts/pishkan`; see
 * modules/system/update.ts for why the grant is narrow and why there is no field
 * for a repository address, a branch or a commit.
 */

systemRouter.get('/update/check', requirePermission('system.view'), asyncRoute(async (_req, res) => {
  ok(res, await checkForUpdate());
}));

systemRouter.get('/update/active', requirePermission('system.view'), asyncRoute(async (_req, res) => {
  const job = await getActiveUpdateJob();
  ok(res, job ? updateJobDto(job) : null);
}));

systemRouter.post('/update/start', requirePermission('system.edit'), asyncRoute(async (req, res) => {
  const job = await startUpdate(req.auth!.user.fullName);
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'system.update_start',
    entityType: 'system', entityId: job.id, after: { fromCommit: job.fromCommit }, ip: req.ip,
  });
  ok(res, updateJobDto(job));
}));

systemRouter.post('/update/schedule', requirePermission('system.edit'), asyncRoute(async (req, res) => {
  const job = await scheduleUpdate(req.auth!.user.fullName);
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'system.update_schedule',
    entityType: 'system', entityId: job.id,
    after: { fromCommit: job.fromCommit, targetCommit: job.targetCommit, scheduledAt: job.scheduledAt }, ip: req.ip,
  });
  ok(res, updateJobDto(job));
}));

systemRouter.get('/update/job/:id', requirePermission('system.view'), asyncRoute(async (req, res) => {
  const job = await getUpdateJob(param(req, 'id'));
  if (!job) { ok(res, { id: param(req, 'id'), status: 'unknown', lines: [] }); return; }
  ok(res, updateJobDto(job));
}));

/** Read-only LAN address discovery for the admin panel (no secrets, no tokens). */
systemRouter.get('/lan', requirePermission('system.view'), asyncRoute(async (_req, res) => {
  ok(res, lanAccessInfo({ host: env.host, port: env.port }));
}));

/* --------------------------------- audit ---------------------------------- */

systemRouter.get('/audit', requirePermission('audit.view'), asyncRoute(async (req, res) => {
  const result = await listAudit({
    page: Number(req.query.page ?? 1),
    pageSize: Math.min(100, Number(req.query.pageSize ?? 30)),
    action: typeof req.query.action === 'string' ? req.query.action : undefined,
    entityType: typeof req.query.entityType === 'string' ? req.query.entityType : undefined,
    actorId: typeof req.query.actorId === 'string' ? req.query.actorId : undefined,
  });
  ok(res, result.items, { total: result.total, page: Number(req.query.page ?? 1) });
}));

systemRouter.post('/audit/prune', requirePermission('audit.delete'), asyncRoute(async (_req, res) => {
  const days = await getNumber('security.audit_retention_days');
  const removed = await pruneAudit(days);
  ok(res, { removed, retentionDays: days });
}));

/* -------------------------------- sessions -------------------------------- */

systemRouter.get('/sessions', requirePermission('security.view'), asyncRoute(async (_req, res) => {
  const rows = await q<any>(
    `SELECT s.*, u.full_name, u.kind FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.revoked_at IS NULL AND s.expires_at > ? ORDER BY s.last_seen_at DESC LIMIT 200`, [nowIso()],
  );
  ok(res, rows.map((r) => ({
    id: r.id, userId: r.user_id, userName: r.full_name, kind: r.kind, ip: r.ip,
    userAgent: r.user_agent, createdAt: r.created_at, expiresAt: r.expires_at, lastSeenAt: r.last_seen_at,
  })));
}));

systemRouter.delete('/sessions/:id', requirePermission('security.edit'), asyncRoute(async (req, res) => {
  await run('UPDATE sessions SET revoked_at = ? WHERE id = ?', [nowIso(), param(req, 'id')]);
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'session.revoke',
    entityType: 'session', entityId: param(req, 'id'), ip: req.ip,
  });
  ok(res, { message: 'نشست بسته شد.' });
}));

/* --------------------------------- backups -------------------------------- */

systemRouter.get('/backups', requirePermission('backup.view'), asyncRoute(async (_req, res) => {
  const [items, status] = await Promise.all([listBackups(), backupStatus()]);
  ok(res, items.map(backupDto), status);
}));

systemRouter.post('/backups', requirePermission('backup.create'), asyncRoute(async (req, res) => {
  const body = z.object({ note: z.string().max(200).optional() }).parse(req.body ?? {});
  const backup = await createBackup({ id: req.auth!.user.id, name: req.auth!.user.fullName }, body.note, { deferRetention: true });
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.create',
    entityType: 'backup', entityId: backup.id, after: { filename: backup.filename, size: backup.size }, ip: req.ip,
  });
  logAsync({ level: 'INFO', category: 'backup', action: 'backup.create', result: 'success', actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, actorRole: req.auth!.user.roleCode, ip: req.ip, requestId: req.requestId, entityType: 'backup', entityId: backup.id, message: 'Manual backup was created.', details: { filename: backup.filename, size: backup.size } });
  const { maybeTransferBackup } = await import('../modules/system/backup-external.js');
  const transfer = await maybeTransferBackup(backup.id);
  await run("UPDATE backup_local_managed SET state = 'verified' WHERE backup_id = ? AND state = 'pending'", [backup.id]);
  const { pruneLocalBackups } = await import('../modules/system/backup-local-retention.js');
  const localRetention = transfer && (transfer.failed > 0 || transfer.retentionError)
    ? { pruned: 0, error: 'Local backup copies were not removed because external transfer/cleanup failed.' }
    : await pruneLocalBackups(backup.id);
  ok(res, {
    ...backupDto(backup),
    transfer,
    localRetention,
    message: transfer && transfer.failed > 0
      ? 'نسخه پشتیبان ساخته شد اما انتقال به مقصد خارجی ناقص ماند؛ جزئیات در تاریخچهٔ انتقال‌ها.'
      : localRetention.error ?? 'نسخه پشتیبان با موفقیت ایجاد شد.',
  });
}));

systemRouter.post('/backups/jobs', requirePermission('backup.create'), asyncRoute(async (req, res) => {
  const body = z.object({ note: z.string().max(200).optional() }).parse(req.body ?? {});
  const { startBackupJob } = await import('../modules/system/backup-job.js');
  const jobId = await startBackupJob({ id: req.auth!.user.id, name: req.auth!.user.fullName }, body.note, req.ip);
  ok(res, { id: jobId });
}));

systemRouter.post('/backups/drills', requirePermission('backup.create'), rateLimit({ windowMs: 60_000, max: 3, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({ target: z.enum(['local', 'sftp', 'ftp', 'gdrive']) }).strict().parse(req.body ?? {});
  const { startBackupDrill } = await import('../modules/system/backup-drill.js');
  const jobId = await startBackupDrill(body.target, { id: req.auth!.user.id, name: req.auth!.user.fullName }, req.ip);
  ok(res, { id: jobId });
}));

systemRouter.get('/backups/jobs/:id', requirePermission('backup.create'), asyncRoute(async (req, res) => {
  const { readBackupJob } = await import('../modules/system/backup-job.js');
  const job = await readBackupJob(param(req, 'id'), req.auth!.user.id);
  if (!job) throw badRequest('عملیات پشتیبان‌گیری یافت نشد.');
  ok(res, job);
}));

/** External-transfer history (all backups, or one with ?backupId=). */
systemRouter.get('/backups/transfers', requirePermission('backup.view'), asyncRoute(async (req, res) => {
  const { listTransfers } = await import('../modules/system/backup-external.js');
  const backupId = typeof req.query.backupId === 'string' ? req.query.backupId : undefined;
  ok(res, await listTransfers(backupId));
}));

/** Ambiguous or interrupted automatic deletions require operator review. */
systemRouter.get('/backups/retention/incidents', requirePermission('backup.view'), asyncRoute(async (_req, res) => {
  const { listRetentionIncidents } = await import('../modules/system/backup-retention.js');
  ok(res, await listRetentionIncidents());
}));

systemRouter.post('/backups/retention/incidents/:id/review', requirePermission('backup.delete'), rateLimit({ windowMs: 60_000, max: 5, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res) => {
  const body = z.object({ confirmation: z.literal('REVIEWED'), password: z.string().min(1).max(200) }).strict().parse(req.body);
  const { findUserById } = await import('../modules/auth/service.js');
  const { verifyPassword } = await import('../lib/crypto.js');
  const user = await findUserById(req.auth!.user.id);
  if (!user?.password_hash || !(await verifyPassword(body.password, user.password_hash))) throw badRequest('رمز عبور شما صحیح نیست.');
  const { acknowledgeRetentionIncident } = await import('../modules/system/backup-retention.js');
  await acknowledgeRetentionIncident(param(req, 'id'));
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.retention_review',
    entityType: 'backup_retention_batch', entityId: param(req, 'id'), ip: req.ip });
  ok(res, { message: 'بررسی ثبت شد؛ هیچ فایلی با این تأیید حذف یا بازیابی نشد.' });
}));

/** Test the saved destination with a random temporary probe and read-back. */
systemRouter.post('/backups/external/test', requirePermission('backup.create'), asyncRoute(async (req, res) => {
  const { testExternalTarget } = await import('../modules/system/backup-external.js');
  const body = z.object({ target: z.enum(['sftp', 'ftp', 'gdrive']).optional() }).strict().parse(req.body ?? {});
  ok(res, await testExternalTarget(body.target));
}));

/** Manually (re)send one existing successful backup to every configured target. */
systemRouter.post('/backups/:id/transfer', requirePermission('backup.create'), asyncRoute(async (req, res) => {
  const { transferBackupToConfiguredTargets } = await import('../modules/system/backup-external.js');
  const summary = await transferBackupToConfiguredTargets(param(req, 'id'));
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.external_transfer',
    entityType: 'backup', entityId: param(req, 'id'),
    after: { target: summary.target, uploaded: summary.uploaded, failed: summary.failed,
      targets: summary.targets.map(({ target, uploaded, failed }) => ({ target, uploaded, failed })) }, ip: req.ip,
  });
  ok(res, summary);
}));

/**
 * Download one part of a backup so it can be stored off-server. Exporting the
 * whole database is sensitive, hence the dedicated `backup.export` grant and a
 * mandatory audit row per download.
 */
systemRouter.get('/backups/:id/download', requirePermission('backup.export'), asyncRoute(async (req, res) => {
  const rawPart = typeof req.query.part === 'string' ? req.query.part : 'db';
  if (rawPart !== 'db' && rawPart !== 'uploads') throw badRequest('پارامتر part باید db یا uploads باشد.');
  const part = rawPart;
  const file = await backupFilePath(param(req, 'id'), part);
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.download',
    entityType: 'backup', entityId: param(req, 'id'), after: { part, filename: file.filename }, ip: req.ip,
  });
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.filename)}"`);
  res.setHeader('Content-Type', 'application/octet-stream');
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(file.path);
    stream.on('error', reject);
    stream.on('end', resolve);
    stream.pipe(res);
  });
}));

/** Export a complete authenticated envelope; the existing local backup and
 * external transfers remain unchanged. Recovery uses the offline CLI. */
let portableExportBusy = false; // Per process; protects temporary disk and scrypt memory.
systemRouter.post('/backups/:id/portable-export', requirePermission('backup.export'), rateLimit({ windowMs: 60_000, max: 3, key: (req) => req.auth!.user.id }), asyncRoute(async (req, res, next) => {
  if (env.isProd && !req.secure) throw badRequest('صدور بسته رمزگذاری‌شده فقط از طریق HTTPS مجاز است.');
  const body = z.object({ recoveryPhrase: z.string().max(1024), password: z.string().min(1).max(200), confirm: z.literal(true) }).strict().parse(req.body);
  const { findUserById } = await import('../modules/auth/service.js');
  const { verifyPassword } = await import('../lib/crypto.js');
  const user = await findUserById(req.auth!.user.id);
  if (!user || user.status !== 'active' || !await verifyPassword(body.password, user.password_hash)) throw badRequest('رمز عبور شما صحیح نیست.');
  if (portableExportBusy) throw conflict('ساخت یا دانلود بستهٔ دیگری در حال انجام است؛ بعداً تلاش کنید.');
  portableExportBusy = true;
  let pkg: Awaited<ReturnType<typeof import('../modules/system/portable-backup.js').createPortableBackup>> | undefined;
  let released = false;
  const cleanup = () => { if (released) return; released = true; pkg?.cleanup(); portableExportBusy = false; };
  try {
    const { createPortableBackup } = await import('../modules/system/portable-backup.js');
    pkg = await createPortableBackup(param(req, 'id'), body.recoveryPhrase);
    if (res.destroyed) { cleanup(); return; }
    await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.portable_export',
      entityType: 'backup', entityId: param(req, 'id'), after: { format: 'encrypted-portable' }, ip: req.ip });
    if (res.destroyed) { cleanup(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
    res.setHeader('Content-Length', fs.statSync(pkg.path).size);
    const stream = fs.createReadStream(pkg.path);
    res.once('close', () => { stream.destroy(); cleanup(); });
    stream.once('error', () => { cleanup(); if (res.headersSent) res.destroy(); else next(badRequest('دانلود بسته ناموفق بود.')); });
    stream.pipe(res);
  } catch (error) { cleanup(); throw error; }
}));

systemRouter.post('/backups/:id/verify', requirePermission('backup.view'), asyncRoute(async (req, res) => {
  ok(res, await verifyBackup(param(req, 'id')));
}));

systemRouter.delete('/backups/:id', requirePermission('backup.delete'), asyncRoute(async (req, res) => {
  z.object({confirmation:z.literal('DELETE')}).parse(req.body);
  await deleteBackup(param(req, 'id'));
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.delete',
    entityType: 'backup', entityId: param(req, 'id'), ip: req.ip,
  });
  ok(res, { message: 'نسخه پشتیبان حذف شد.' });
}));

systemRouter.post('/backups/restore', requirePermission('backup.restore'), asyncRoute(async (req, res) => {
  const body = z.object({
    backupId: z.string(),
    confirmation: z.string(),
    password: z.string().min(1),
  }).parse(req.body);

  // Re-authenticate before a destructive operation.
  const { findUserById } = await import('../modules/auth/service.js');
  const { verifyPassword } = await import('../lib/crypto.js');
  const user = await findUserById(req.auth!.user.id);
  if (!user?.password_hash || !(await verifyPassword(body.password, user.password_hash))) {
    throw badRequest('رمز عبور شما صحیح نیست.');
  }

  const result = await restoreBackup(body.backupId, body.confirmation, { id: req.auth!.user.id, name: req.auth!.user.fullName });
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.restore',
    entityType: 'backup', entityId: body.backupId, after: { safetyBackup: result.safetyBackup }, ip: req.ip,
  });
  ok(res, result);
}));

/* --------------------- one-file restore from an upload -------------------- */

const restoreUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(env.backupDir, 'restore-staging');
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, _file, cb) => cb(null, `incoming-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.bin`),
});
const restoreUploadMiddleware = multer({
  storage: restoreUploadStorage,
  limits: { fileSize: PACKAGE_MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!/\.(zip|sqlite|db)$/i.test(file.originalname)) {
      return cb(badRequest('فقط بسته پشتیبان (.zip) یا فایل پایگاه داده (.sqlite) پذیرفته می‌شود.'));
    }
    cb(null, true);
  },
}).single('file');

/** Upload + inspect a backup package (non-destructive). */
systemRouter.post('/backups/restore-upload', requirePermission('backup.restore'), asyncRoute(async (req, res, next) => {
  restoreUploadMiddleware(req, res, (err: any) => {
    if (err) return next(err);
    (async () => {
      const file = (req as any).file as Express.Multer.File | undefined;
      if (!file) throw badRequest('فایلی انتخاب نشده است.');
      try {
        const staged = await stageRestoreUpload(file.path, { id: req.auth!.user.id, name: req.auth!.user.fullName });
        await writeAudit({
          actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.restore_package_upload',
          entityType: 'backup', entityId: staged.jobId,
          after: { filename: file.originalname, size: staged.inspection.size, migrations: staged.inspection.migrations },
          ip: req.ip,
        });
        res.status(201).json({ ok: true, data: staged });
      } catch (error) {
        try { fs.rmSync(file.path, { force: true }); } catch { /* already moved into staging */ }
        throw error;
      }
    })().catch(next);
  });
}));

systemRouter.get('/backups/restore-upload/:jobId', requirePermission('backup.restore'), asyncRoute(async (req, res) => {
  ok(res, restoreJobDto(getRestoreJob(param(req, 'jobId'))));
}));

systemRouter.delete('/backups/restore-upload/:jobId', requirePermission('backup.restore'), asyncRoute(async (req, res) => {
  discardRestoreJob(param(req, 'jobId'));
  ok(res, { message: 'فایل بارگذاری‌شده کنار گذاشته شد.' });
}));

/** Execute a staged restore (async; poll the job for progress). */
systemRouter.post('/backups/restore-upload/:jobId/execute', requirePermission('backup.restore'), asyncRoute(async (req, res) => {
  const body = z.object({
    confirmation: z.string(),
    password: z.string().min(1),
  }).parse(req.body);
  if (body.confirmation !== 'RESTORE') {
    throw badRequest('برای بازیابی باید عبارت RESTORE را دقیقاً وارد کنید.');
  }
  const { findUserById } = await import('../modules/auth/service.js');
  const { verifyPassword } = await import('../lib/crypto.js');
  const user = await findUserById(req.auth!.user.id);
  if (!user?.password_hash || !(await verifyPassword(body.password, user.password_hash))) {
    throw badRequest('رمز عبور شما صحیح نیست.');
  }
  const job = executeRestore(param(req, 'jobId'));
  res.status(202).json({ ok: true, data: restoreJobDto(job) });
}));

/** Create a fresh single-file package of the current state and download it. */
systemRouter.post('/backups/package', requirePermission('backup.export'), asyncRoute(async (req, res) => {
  const pkg = await createBackupPackage();
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'backup.package_create',
    entityType: 'backup', entityId: pkg.filename, after: { size: pkg.size }, ip: req.ip,
  });
  res.download(pkg.path, pkg.filename, () => {
    fs.rm(pkg.path, { force: true }, () => undefined);
  });
}));

/* ---------------------------------- logs ---------------------------------- */

/** Raw historical logs can contain arbitrary secrets and cannot be reliably
 * made safe by regex. Keep them on disk for incident handling, but do not send
 * them over HTTP. The structured event/audit views remain available. */
systemRouter.get('/logs', requirePermission('system.view'), asyncRoute(async (req, res) => {
  const lines = Math.min(500, Math.max(10, Number(req.query.lines ?? 200) || 200));
  const recentErrors = await q<any>(
    `SELECT action, actor_name, entity_type, created_at FROM audit_logs
     WHERE action LIKE '%failed%' OR action LIKE '%error%' ORDER BY created_at DESC LIMIT ?`, [lines],
  ).catch(() => []);
  ok(res, {
    available: false,
    message: 'نمایش فایل لاگ خام برای جلوگیری از افشای اطلاعات غیرفعال است؛ از رویدادهای ساختاریافته و تاریخچه عملیات استفاده کنید.',
    auditSample: recentErrors,
  });
}));

/* -------------------------------- utilities ------------------------------- */

systemRouter.post('/cache/clear', requirePermission('system.edit'), asyncRoute(async (req, res) => {
  invalidateSettingsCache();
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'system.cache_clear',
    entityType: 'system', entityId: 'cache', ip: req.ip,
  });
  ok(res, { message: 'کش تنظیمات پاک شد.' });
}));

/** Installation/version information for the admin "about" panel. */
systemRouter.get('/version', asyncRoute(async (_req, res) => {
  const last = await one<{ name: string; applied_at: string }>('SELECT name, applied_at FROM schema_migrations ORDER BY name DESC LIMIT 1');
  ok(res, { version: env.version, environment: env.nodeEnv, driver: env.dbDriver, lastMigration: last });
}));

systemRouter.get('/maintenance', requirePermission('system.view'), asyncRoute(async (_req, res) => {
  const { backupSchedulerState } = await import('../modules/system/scheduler.js');
  const scheduler = await backupSchedulerState().catch(() => null);
  ok(res, {
    mode: await getBool('maintenance.mode'),
    scheduledTasks: [
      {
        name: 'پشتیبان‌گیری خودکار', schedule: await getString('backup.schedule_cron'),
        enabled: scheduler?.enabled ?? false, running: scheduler?.running ?? false,
        nextRunAt: scheduler?.nextRunAt ?? null, lastSuccessAt: scheduler?.lastSuccessAt ?? null,
        lastError: scheduler?.lastError ?? null,
      },
    ],
  });
}));
