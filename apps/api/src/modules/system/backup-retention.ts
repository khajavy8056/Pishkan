import crypto from 'node:crypto';
import { env } from '../../env.js';
import { one, q, run, tx, nowIso } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { badRequest, conflict } from '../../http/errors.js';
import { settingDef } from '../settings/definitions.js';
import { getBool, getNumber, getSecret, getString } from '../settings/service.js';
import { logEvent } from '../logging/service.js';
import { notifyRole } from '../notifications/service.js';
import { configuredExternalTargets, openAdapter, type ExternalAdapter, type ExternalTarget, type RecordedOffsitePart } from './backup-external.js';
import type { BackupRow } from './backup.js';

const LEASE_MS = 30 * 60_000;
const MAX_BATCHES_PER_RUN = 10;
const SELECTION_KEYS = ['backup.external_multi_enabled', 'backup.external_target', 'backup.external_sftp_enabled', 'backup.external_ftp_enabled', 'backup.external_gdrive_enabled'];
const POLICY_KEYS = ['backup.external_prune_enabled', 'backup.external_retention', 'backup.external_retention_days'];
const identityKeys: Record<ExternalTarget, { normal: string[]; secrets: string[] }> = {
  sftp: { normal: ['backup.sftp_host', 'backup.sftp_port', 'backup.sftp_username', 'backup.sftp_host_fingerprint', 'backup.external_path'], secrets: ['backup.sftp_password', 'backup.sftp_private_key', 'backup.sftp_passphrase'] },
  ftp: { normal: ['backup.ftp_host', 'backup.ftp_port', 'backup.ftp_username', 'backup.ftp_secure', 'backup.external_path'], secrets: ['backup.ftp_password'] },
  gdrive: { normal: ['backup.gdrive_client_id', 'backup.gdrive_folder_id'], secrets: ['backup.gdrive_client_secret', 'backup.gdrive_refresh_token'] },
};

/** Refuse to act when another process changed settings behind this process's cache. */
async function currentValue(key: string): Promise<string> {
  const def = settingDef(key);
  if (!def) throw new Error('Unknown retention setting');
  const row = await one<{ value: string | null }>('SELECT value FROM settings WHERE key = ?', [key]);
  let raw = row?.value ?? String(def.default);
  if (def.type === 'boolean') raw = raw === 'true' || raw === '1' ? 'true' : 'false';
  if (def.type === 'number') raw = String(raw === '' ? def.default : Number(raw));
  const cached = await getString(key);
  if (raw !== cached) throw new Error('Settings changed in another instance');
  return raw;
}

/** Stable private identity binds historical object IDs to the actual account,
 * folder and credentials. No credential is persisted in the retention tables. */
export async function snapshotOffsiteDestinations(selected: ExternalTarget[]): Promise<string> {
  for (const key of SELECTION_KEYS) await currentValue(key);
  const configured = await configuredExternalTargets();
  if (JSON.stringify(configured) !== JSON.stringify(selected)) throw new Error('Destination selection changed');
  const result: Record<string, string> = {};
  for (const target of selected) {
    const values: string[] = [target];
    for (const key of identityKeys[target].normal) values.push(key, await currentValue(key));
    for (const key of identityKeys[target].secrets) values.push(key, await getSecret(key));
    result[target] = crypto.createHmac('sha256', env.encryptionKey).update(JSON.stringify(values)).digest('hex');
  }
  return JSON.stringify(result);
}

export async function recordOffsiteBatch(backup: BackupRow, destinations: string, parts: RecordedOffsitePart[]): Promise<string> {
  if (!backup.uploads_filename || !backup.uploads_checksum || !backup.checksum || !parts.length || !Number.isFinite(Date.parse(backup.created_at))) throw new Error('Incomplete backup');
  const batchId = id('obat');
  await tx(async (db) => {
    await db.run('INSERT INTO backup_offsite_batches (id, backup_id, backup_created_at, completed_at, destinations, status) VALUES (?, ?, ?, ?, ?, ?)',
      [batchId, backup.id, backup.created_at, nowIso(), destinations, 'verified']);
    for (const part of parts) {
      await db.run('INSERT INTO backup_offsite_parts (id, batch_id, transfer_id, target, remote_path, size, checksum, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [id('opart'), batchId, part.transferId, part.target, part.remotePath, part.size, part.checksum, 'verified']);
    }
  });
  return batchId;
}

type Batch = { id: string; backup_id: string; backup_created_at: string; completed_at: string; destinations: string };
type Part = { id: string; batch_id: string; transfer_id: string; target: ExternalTarget; remote_path: string; size: number; checksum: string; status: string };

async function takeLease(owner: string): Promise<boolean> {
  const now = nowIso(), expires = new Date(Date.now() + LEASE_MS).toISOString();
  await run(`INSERT INTO backup_retention_lease (name, owner, expires_at) VALUES ('offsite', ?, ?)
    ON CONFLICT (name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at WHERE backup_retention_lease.expires_at < ?`, [owner, expires, now]);
  return (await one<{ owner: string }>("SELECT owner FROM backup_retention_lease WHERE name = 'offsite'"))?.owner === owner;
}
async function renewLease(owner: string): Promise<void> {
  const now = nowIso();
  const result = await run("UPDATE backup_retention_lease SET expires_at = ? WHERE name = 'offsite' AND owner = ? AND expires_at > ?", [new Date(Date.now() + LEASE_MS).toISOString(), owner, now]);
  if (result.changes !== 1) throw new Error('Retention lease lost');
}

/** Verify retained copies afresh; never count a prior success as proof that a
 * file still exists. Interrupted deletion batches are left for manual review. */
export async function pruneOffsiteBackups(selected: ExternalTarget[], destinations: string, currentBatch: string): Promise<{ pruned: number; error?: string }> {
  if (!(await getBool('backup.external_prune_enabled'))) return { pruned: 0 };
  const owner = crypto.randomBytes(16).toString('hex');
  if (!(await takeLease(owner))) return { pruned: 0 };
  const adapters = new Map<ExternalTarget, ExternalAdapter>();
  let pruned = 0;
  try {
    const count = await getNumber('backup.external_retention'), days = await getNumber('backup.external_retention_days');
    if (!Number.isInteger(count) || count < 1 || count > 120 || !Number.isInteger(days) || days < 1 || days > 3650) throw new Error('Invalid retention policy');
    const assertPolicy = async () => {
      await renewLease(owner);
      for (const key of POLICY_KEYS) await currentValue(key);
      if (!(await getBool('backup.external_prune_enabled')) || await getNumber('backup.external_retention') !== count || await getNumber('backup.external_retention_days') !== days || await snapshotOffsiteDestinations(selected) !== destinations) throw new Error('Retention policy or destination changed');
    };
    await assertPolicy();
    // Fail closed even if the operator changes the destination selection or
    // credentials: a pending batch may overlap the newly configured account.
    const pending = await one<{ id: string }>("SELECT id FROM backup_offsite_batches WHERE status IN ('partial', 'deleting') LIMIT 1");
    if (pending) throw new Error('Previous deletion requires review');
    const batches = await q<Batch>("SELECT * FROM backup_offsite_batches WHERE status = 'verified' AND destinations = ? ORDER BY backup_created_at DESC, completed_at DESC, id DESC", [destinations]);
    const current = batches.find((batch) => batch.id === currentBatch);
    if (!current) throw new Error('Current complete transfer not recorded');
    const newestByBackup = new Map<string, Batch>();
    for (const batch of batches) if (!newestByBackup.has(batch.backup_id)) newestByBackup.set(batch.backup_id, batch);
    const keep = [...newestByBackup.values()].slice(0, count);
    if (keep.length < count) return { pruned: 0 };
    const keepIds = new Set(keep.map((batch) => batch.backup_id));
    const cutoff = Date.now() - days * 86_400_000;
    const candidates = batches.filter((batch) => batch.backup_id !== current.backup_id && !keepIds.has(batch.backup_id) && Number.isFinite(Date.parse(batch.backup_created_at)) && Date.parse(batch.backup_created_at) < cutoff).slice(-MAX_BATCHES_PER_RUN).reverse();
    if (!candidates.length) return { pruned: 0 };
    for (const target of selected) { await assertPolicy(); adapters.set(target, await openAdapter(target)); }
    const partsFor = async (batchId: string) => q<Part>('SELECT * FROM backup_offsite_parts WHERE batch_id = ? ORDER BY target, id', [batchId]);
    for (const batch of keep) {
      const parts = await partsFor(batch.id);
      if (!parts.length || selected.some((target) => !parts.some((part) => part.target === target)) || parts.some((part) => part.status !== 'verified' || !selected.includes(part.target))) throw new Error('Retained batch incomplete');
      for (const part of parts) {
        await assertPolicy();
        await adapters.get(part.target)!.verify(part.remote_path, part.checksum, Number(part.size));
      }
    }
    for (const batch of candidates) {
      await assertPolicy();
      const parts = await partsFor(batch.id);
      if (!parts.length || selected.some((target) => !parts.some((part) => part.target === target)) || parts.some((part) => part.status !== 'verified' || !selected.includes(part.target))) throw new Error('Candidate batch incomplete');
      // Fence the entire batch before sending a destructive request. A crash or
      // ambiguous provider response is never silently retried as if nothing happened.
      const claimed = await run("UPDATE backup_offsite_batches SET status = 'deleting' WHERE id = ? AND status = 'verified'", [batch.id]);
      if (claimed.changes !== 1) throw new Error('Candidate already changed');
      try {
        for (const part of parts) {
          await assertPolicy();
          const adapter = adapters.get(part.target)!;
          await adapter.verify(part.remote_path, part.checksum, Number(part.size));
          await assertPolicy();
          await tx(async (db) => {
            const claim = await db.run("UPDATE backup_offsite_parts SET status = 'deleting' WHERE id = ? AND status = 'verified'", [part.id]);
            const history = await db.run("UPDATE backup_transfers SET status = 'deleting' WHERE id = ? AND status = 'verified'", [part.transfer_id]);
            if (claim.changes !== 1 || history.changes !== 1) throw new Error('Transfer history changed');
          });
          try {
            await adapter.removeBackup(part.remote_path);
          } catch (error) {
            await run("UPDATE backup_transfers SET status = 'delete_unknown' WHERE id = ? AND status = 'deleting'", [part.transfer_id]).catch(() => undefined);
            throw error;
          }
          await tx(async (db) => {
            const deleted = await db.run("UPDATE backup_offsite_parts SET status = 'deleted' WHERE id = ? AND status = 'deleting'", [part.id]);
            const history = await db.run("UPDATE backup_transfers SET status = 'pruned' WHERE id = ? AND status = 'deleting'", [part.transfer_id]);
            if (deleted.changes !== 1 || history.changes !== 1) throw new Error('Cannot persist deletion');
          });
          pruned++;
        }
        await run("UPDATE backup_offsite_batches SET status = 'deleted' WHERE id = ? AND status = 'deleting'", [batch.id]);
      } catch (error) {
        await run("UPDATE backup_offsite_batches SET status = 'partial' WHERE id = ? AND status = 'deleting'", [batch.id]).catch(() => undefined);
        throw error;
      }
    }
    await logEvent({ level: 'INFO', category: 'backup', action: 'backup.external_retention', result: 'success', message: `Automatic external-backup retention removed ${pruned} old file(s).`, details: { pruned } }).catch(() => undefined);
    return { pruned };
  } catch {
    const message = 'External backup auto-cleanup was stopped; review history and destinations for an unknown outcome.';
    await logEvent({ level: 'ERROR', category: 'backup', action: 'backup.external_retention', result: 'failure', message, details: { pruned } }).catch(() => undefined);
    await notifyRole(['super_admin'], { title: 'Backup auto-cleanup stopped', body: message,
      sms: { eventCode: 'backup_retention_failed', variables: { action: 'تاریخچه و تنظیمات مقصدها را بررسی کنید' } },
      kind: 'error', link: '/admin/operations?tab=backup', idempotencyKey: `backup-retention-failed:${currentBatch}` }).catch(() => undefined);
    return { pruned, error: message };
  } finally {
    for (const adapter of adapters.values()) await adapter.close().catch(() => undefined);
    await run("DELETE FROM backup_retention_lease WHERE name = 'offsite' AND owner = ?", [owner]).catch(() => undefined);
  }
}

/** Show unfinished batches without exposing destination fingerprints or secrets. */
export async function listRetentionIncidents() {
  const batches = await q<{ id: string; backup_id: string; backup_created_at: string; completed_at: string; status: string }>(
    "SELECT id, backup_id, backup_created_at, completed_at, status FROM backup_offsite_batches WHERE status IN ('partial', 'deleting') ORDER BY completed_at DESC LIMIT 50");
  const result = [];
  for (const batch of batches) {
    const parts = await q<{ target: string; remote_path: string; status: string }>('SELECT target, remote_path, status FROM backup_offsite_parts WHERE batch_id = ? ORDER BY target, id', [batch.id]);
    result.push({ ...batch, parts });
  }
  return result;
}

/** Acknowledgement never deletes/retries anything; it excludes the ambiguous
 * batch permanently after the operator has inspected each destination. */
export async function acknowledgeRetentionIncident(batchId: string): Promise<void> {
  const owner = crypto.randomBytes(16).toString('hex');
  if (!(await takeLease(owner))) throw conflict('حذف خودکار دیگری در حال اجراست؛ بعداً تلاش کنید.');
  try {
    await tx(async (db) => {
      const batch = await db.one<{ id: string }>("SELECT id FROM backup_offsite_batches WHERE id = ? AND status IN ('partial', 'deleting')", [batchId]);
      if (!batch) throw badRequest('مورد نیازمند بررسی پیدا نشد.');
      await db.run("UPDATE backup_transfers SET status = 'delete_unknown' WHERE status = 'deleting' AND id IN (SELECT transfer_id FROM backup_offsite_parts WHERE batch_id = ?)", [batchId]);
      await db.run("UPDATE backup_offsite_batches SET status = 'reviewed' WHERE id = ? AND status IN ('partial', 'deleting')", [batchId]);
    });
  } finally {
    await run("DELETE FROM backup_retention_lease WHERE name = 'offsite' AND owner = ?", [owner]).catch(() => undefined);
  }
}
