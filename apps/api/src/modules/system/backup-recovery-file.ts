import fs from 'node:fs';
import path from 'node:path';
import { badRequest } from '../../http/errors.js';
import { validRecoveryPhrase } from './portable-backup.js';

/** Read a separately provisioned service-owned recovery file. It is never
 * stored in settings, the database, process arguments, or log messages. This
 * does not protect against an attacker who controls the API service account. */
export function readApiBackupRecoveryPhrase(): string {
  const file = process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
  if (!file || !path.isAbsolute(file)) throw badRequest('فایل عبارت بازیابی مستقل API تنظیم نشده یا معتبر نیست.');
  let fd: number | undefined;
  let bytes: Buffer | undefined;
  try {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink()) throw new Error();
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.nlink !== 1 ||
        (stat.mode & 0o077) !== 0 || stat.size > 4096 || (process.geteuid && stat.uid !== process.geteuid())) throw new Error();
    bytes = fs.readFileSync(fd);
    if (bytes.length > 4096) throw new Error();
    const phrase = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r?\n$/, '');
    if (!validRecoveryPhrase(phrase)) throw new Error();
    return phrase;
  } catch {
    throw badRequest('فایل عبارت بازیابی مستقل API معتبر یا قابل‌خواندن نیست؛ انتقال plaintext انجام نشد.');
  } finally {
    bytes?.fill(0);
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** An operator-enforced server setting cannot be reverted by restoring an old
 * database snapshot. An explicit invalid value fails closed rather than falling
 * back to plaintext. A panel switch can additionally enable encryption. */
export async function apiExternalEncryptionRequired(): Promise<boolean> {
  const raw = process.env.PISHKAN_API_BACKUP_ENCRYPTED_ONLY;
  if (raw !== undefined && raw !== 'true' && raw !== 'false') throw badRequest('پیکربندی رمزگذاری انتقال API معتبر نیست؛ انتقال plaintext انجام نشد.');
  const { getBool } = await import('../settings/service.js');
  return raw === 'true' || await getBool('backup.external_encrypted_only');
}
