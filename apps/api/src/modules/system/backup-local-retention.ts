import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../../env.js';
import { one, q, run, nowIso } from '../../db/index.js';
import { conflict } from '../../http/errors.js';
import { getNumber } from '../settings/service.js';
import { verifyBackup, type BackupRow } from './backup.js';

const LEASE_MS = 30 * 60_000;
type Managed = { backup_id: string; location: string; filename: string; checksum: string; uploads_filename: string; uploads_checksum: string; code_filename: string | null; code_checksum: string | null; state: string };

/** The lease is shared with panel deletions; a stalled/crashed deletion remains
 * in `deleting` and prevents any further automatic deletion. */
export async function withLocalBackupLease<T>(action: (renew: () => Promise<void>) => Promise<T>): Promise<T> {
  const owner = crypto.randomBytes(16).toString('hex');
  const now = nowIso();
  await run(`INSERT INTO backup_retention_lease (name, owner, expires_at) VALUES ('local', ?, ?)
    ON CONFLICT (name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at WHERE backup_retention_lease.expires_at < ?`, [owner, new Date(Date.now() + LEASE_MS).toISOString(), now]);
  if ((await one<{ owner: string }>("SELECT owner FROM backup_retention_lease WHERE name = 'local'"))?.owner !== owner) throw conflict('حذف یا بررسی نسخه‌های محلی در حال انجام است؛ دوباره تلاش کنید.');
  const renew = async () => {
    const now = nowIso();
    const res = await run("UPDATE backup_retention_lease SET expires_at = ? WHERE name = 'local' AND owner = ? AND expires_at > ?", [new Date(Date.now() + LEASE_MS).toISOString(), owner, now]);
    if (res.changes !== 1) throw new Error('Local retention lease lost');
  };
  const timer = setInterval(() => { void renew().catch(() => undefined); }, 5 * 60_000);
  timer.unref?.();
  try { return await action(renew); }
  finally {
    clearInterval(timer);
    await run("DELETE FROM backup_retention_lease WHERE name = 'local' AND owner = ?", [owner]).catch(() => undefined);
  }
}

function identity(file: string): string {
  const st = fs.lstatSync(file, { bigint: true });
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1n) throw new Error('Unsafe backup file');
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
}
async function digest(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const data of fs.createReadStream(file)) h.update(data);
  return h.digest('hex');
}

async function inspect(m: Managed): Promise<{ file: string; identity: string }[]> {
  const b = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [m.backup_id]);
  if (!b || b.status !== 'ok' || b.location !== m.location || b.filename !== m.filename || b.checksum !== m.checksum || b.uploads_filename !== m.uploads_filename || b.uploads_checksum !== m.uploads_checksum) throw new Error('Backup provenance changed');
  if (path.resolve(m.location) !== path.resolve(env.backupDir) || fs.realpathSync(m.location) !== fs.realpathSync(env.backupDir)) throw new Error('Backup storage changed');
  const match = /^pishkan-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-[a-f0-9]{8})\.(?:db|dump)$/.exec(m.filename);
  if (!match || m.uploads_filename !== `pishkan-uploads-${match[1]}.tar.gz`) throw new Error('Invalid managed names');
  if ((m.code_filename === null) !== (m.code_checksum === null) || (m.code_filename && m.code_filename !== `pishkan-code-${match[1]}.tar.gz`)) throw new Error('Invalid code provenance');
  const files = [m.filename, m.uploads_filename, ...(m.code_filename ? [m.code_filename] : [])].map(name => path.join(m.location, name));
  const checked = files.map(file => ({ file, identity: identity(file) }));
  const verified = await verifyBackup(m.backup_id);
  if (!verified.ok) throw new Error('Local backup did not verify');
  if (m.code_filename && await digest(files[2]!) !== m.code_checksum) throw new Error('Code archive did not verify');
  for (const item of checked) if (identity(item.file) !== item.identity) throw new Error('Local file changed during verification');
  return checked;
}

/** Fail closed on any ambiguity; never infer ownership from filenames alone. */
export async function pruneLocalBackups(currentId: string): Promise<{ pruned: number; error?: string }> {
  let pruned = 0;
  try {
    return await withLocalBackupLease(async renew => {
      const limit = await getNumber('backup.retention_min_count');
      const storedLimit = async () => Number((await one<{ value: string }>("SELECT value FROM settings WHERE key = 'backup.retention_min_count'"))?.value ?? 3);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50 || await storedLimit() !== limit) throw new Error('Invalid or stale local retention policy');
      const pending = await one<Managed>("SELECT * FROM backup_local_managed WHERE state != 'verified' LIMIT 1");
      if (pending) throw new Error('Previous local deletion needs review');
      const rows = await q<Managed & { created_at: string }>(`SELECT m.*, b.created_at FROM backup_local_managed m
        JOIN backups b ON b.id = m.backup_id WHERE m.state = 'verified' AND b.status = 'ok'
        ORDER BY b.created_at DESC, b.id DESC`);
      if (!rows.some(row => row.backup_id === currentId)) throw new Error('Current backup not managed');
      // The just-created backup is protected even when several jobs finish out
      // of order; never delete it in its own cleanup pass.
      const keep = rows.slice(0, limit);
      if (!keep.some(row => row.backup_id === currentId)) keep.push(rows.find(row => row.backup_id === currentId)!);
      const keepIds = new Set(keep.map(row => row.backup_id));
      const candidates = rows.filter(row => !keepIds.has(row.backup_id));
      for (const candidate of candidates) {
        await renew();
        if (await getNumber('backup.retention_min_count') !== limit || await storedLimit() !== limit) throw new Error('Retention policy changed');
        for (const retained of keep) { await inspect(retained); await renew(); }
        const files = await inspect(candidate);
        await renew();
        if (await storedLimit() !== limit) throw new Error('Retention policy changed');
        const claim = await run("UPDATE backup_local_managed SET state = 'deleting' WHERE backup_id = ? AND state = 'verified'", [candidate.backup_id]);
        if (claim.changes !== 1) throw new Error('Backup claim changed');
        await renew();
        // No awaits between last identity check and unlink. A crash or any
        // uncertain result leaves the deleting record and blocks later runs.
        for (const file of files) if (identity(file.file) !== file.identity) throw new Error('Candidate changed');
        for (const file of files) fs.unlinkSync(file.file);
        await run('DELETE FROM backups WHERE id = ?', [candidate.backup_id]);
        await run("DELETE FROM backup_local_managed WHERE backup_id = ? AND state = 'deleting'", [candidate.backup_id]);
        pruned++;
      }
      return { pruned };
    });
  } catch {
    return { pruned, error: 'پاک‌سازی محلی متوقف شد؛ نسخه‌ها و موارد حذف ناقص را مدیر سرور بررسی کند.' };
  }
}
