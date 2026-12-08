import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { env } from '../../env.js';
import { one } from '../../db/index.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { backupKeyFingerprint, backupStorageRoot, verifyBackup, type BackupRow } from './backup.js';

const exec = promisify(execFile);
const scryptKey = (phrase: string, salt: Buffer): Promise<Buffer> => new Promise((resolve, reject) => {
  crypto.scrypt(phrase, salt, 32, SCRYPT, (error, key) => error ? reject(error) : resolve(key as Buffer));
});
const MAGIC = Buffer.from('PSHBAK01');
const HEADER = 36;
const TAG = 16;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

export function validRecoveryPhrase(phrase: string): boolean {
  return Array.from(phrase).length >= 32 && Buffer.byteLength(phrase, 'utf8') <= 1024 && !/[\r\n\0]/.test(phrase);
}

async function checksum(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Interoperable with scripts/lib/backup-crypto.mjs; all intermediate paths
 * belong to a private work directory and must be deleted by the caller. */
async function sealAndVerify(source: string, target: string, verify: string, phrase: string): Promise<void> {
  const salt = crypto.randomBytes(16), nonce = crypto.randomBytes(12);
  const header = Buffer.concat([MAGIC, salt, nonce]);
  const key = await scryptKey(phrase, salt);
  let out: number | undefined;
  let input: number | undefined;
  let check: number | undefined;
  try {
    out = fs.openSync(target, 'wx', 0o600);
    fs.writeSync(out, header);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(header);
    await pipeline(fs.createReadStream(source), cipher, fs.createWriteStream(target, { fd: out, autoClose: false }));
    fs.writeSync(out, cipher.getAuthTag());
    fs.fsyncSync(out); fs.closeSync(out); out = undefined;

    // Read back and authenticate the exact bytes that will be published.
    input = fs.openSync(target, 'r');
    const size = fs.fstatSync(input).size;
    if (size < HEADER + TAG) throw new Error('Short envelope');
    const readHeader = Buffer.alloc(HEADER), tag = Buffer.alloc(TAG);
    if (fs.readSync(input, readHeader, 0, HEADER, 0) !== HEADER || !readHeader.equals(header) ||
        fs.readSync(input, tag, 0, TAG, size - TAG) !== TAG) throw new Error('Invalid envelope');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(readHeader); decipher.setAuthTag(tag);
    check = fs.openSync(verify, 'wx', 0o600);
    await pipeline(fs.createReadStream(target, { fd: input, autoClose: false, start: HEADER, end: size - TAG - 1 }), decipher,
      fs.createWriteStream(verify, { fd: check, autoClose: false }));
    fs.fsyncSync(check); fs.closeSync(check); check = undefined;
    if (await checksum(verify) !== await checksum(source)) throw new Error('Readback mismatch');
  } finally {
    key.fill(0);
    if (out !== undefined) try { fs.closeSync(out); } catch { /* best effort */ }
    if (input !== undefined) try { fs.closeSync(input); } catch { /* best effort */ }
    if (check !== undefined) try { fs.closeSync(check); } catch { /* best effort */ }
  }
}

/** Build a CLI-compatible encrypted export of an already verified full backup.
 * This does NOT encrypt or delete the original API backup, its paired files,
 * or previous transfers. Plaintext temporary files require encrypted storage. */
let preparingPortable = false; // Per-process disk/CPU budget; not a distributed lock.
export async function createPortableBackup(backupId: string, phrase: string): Promise<{ path: string; filename: string; cleanup: () => void }> {
  if (preparingPortable) throw conflict('ساخت بستهٔ رمزگذاری‌شده دیگری در حال انجام است؛ بعداً تلاش کنید.');
  preparingPortable = true;
  try { return await preparePortableBackup(backupId, phrase); } finally { preparingPortable = false; }
}

async function preparePortableBackup(backupId: string, phrase: string): Promise<{ path: string; filename: string; cleanup: () => void }> {
  if (!validRecoveryPhrase(phrase)) throw badRequest('عبارت بازیابی باید حداقل ۳۲ نویسه و حداکثر ۱۰۲۴ بایت و بدون خط جدید باشد.');
  // The CLI key installer refuses ambiguous environment syntax. Fail before
  // making an export that cannot be used to recover encrypted settings.
  if (!/^[A-Za-z0-9_./+=:-]{32,1024}$/.test(env.encryptionKey)) throw badRequest('کلید رمزگذاری برنامه برای بسته قابل بازیابی معتبر نیست؛ مدیر سرور باید تنظیمات را بررسی کند.');
  const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
  if (backup.status !== 'ok' || !backup.uploads_filename || !backup.checksum || !backup.uploads_checksum) throw badRequest('فقط نسخه کامل و تأییدشده همراه مدارک قابل صدور است.');
  if (!backup.encryption_key_fingerprint || backup.encryption_key_fingerprint !== backupKeyFingerprint(env.encryptionKey)) {
    throw badRequest('کلید برنامه هنگام ساخت این نسخه قابل تأیید نیست یا تغییر کرده است؛ یک نسخه پشتیبان کامل تازه بسازید.');
  }
  if (path.basename(backup.filename) !== backup.filename || path.basename(backup.uploads_filename) !== backup.uploads_filename) throw badRequest('نام اجزای پشتیبان نامعتبر است.');
  const dbName = backup.filename.endsWith('.dump') ? 'database.dump' : backup.filename.endsWith('.db') ? 'database.sqlite' : '';
  if (!dbName || !(await verifyBackup(backupId)).ok) throw badRequest('صحت نسخه پشتیبان تأیید نشد؛ بسته صادر نشد.');

  fs.mkdirSync(env.backupDir, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(env.backupDir, '.portable-export-'));
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* operator must inspect storage */ } };
  try {
    const root = backupStorageRoot(backup);
    fs.copyFileSync(path.join(root, backup.filename), path.join(dir, dbName), fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(path.join(root, backup.uploads_filename), path.join(dir, 'uploads.tar.gz'), fs.constants.COPYFILE_EXCL);
    fs.chmodSync(path.join(dir, dbName), 0o600); fs.chmodSync(path.join(dir, 'uploads.tar.gz'), 0o600);
    if (await checksum(path.join(dir, dbName)) !== backup.checksum || await checksum(path.join(dir, 'uploads.tar.gz')) !== backup.uploads_checksum) throw new Error('Backup changed while copying');
    fs.writeFileSync(path.join(dir, 'application-key'), env.encryptionKey, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'pishkan-backup', version: 1,
      createdAt: backup.created_at, appVersion: env.version, databaseFile: dbName, uploadsFile: 'uploads.tar.gz',
      databaseChecksum: backup.checksum, uploadsChecksum: backup.uploads_checksum }), { flag: 'wx', mode: 0o600 });
    const source = path.join(dir, 'portable.tar.gz'), target = path.join(dir, 'portable.pishkan.enc');
    // Explicit members, no shell and no user-controlled member names.
    await exec('tar', ['-czf', source, '-C', dir, '--', `./${dbName}`, './uploads.tar.gz', './manifest.json', './application-key'], { timeout: 10 * 60_000 });
    fs.chmodSync(source, 0o600);
    await sealAndVerify(source, target, path.join(dir, 'verify.tar.gz'), phrase);
    // Remove plaintext copies before beginning the HTTP response.
    for (const name of [dbName, 'uploads.tar.gz', 'application-key', 'manifest.json', 'portable.tar.gz', 'verify.tar.gz']) fs.rmSync(path.join(dir, name), { force: true });
    return { path: target, filename: `pishkan-portable-${crypto.randomBytes(8).toString('hex')}.pishkan.enc`, cleanup };
  } catch {
    cleanup();
    throw badRequest('ساخت یا بازخوانی بسته رمزگذاری‌شده ناموفق بود؛ سلامت نسخه، دسترسی و فضای دیسک را بررسی کنید.');
  }
}

/** Authenticate before publishing any plaintext. Used only inside a private
 * disposable drill directory; the caller owns and removes all intermediates. */
export async function decryptPortableForDrill(source: string, destination: string, phrase: string): Promise<void> {
  const input = fs.openSync(source, 'r');
  let output: number | undefined;
  let key: Buffer | undefined;
  const partial = `${destination}.partial`;
  try {
    const size = fs.fstatSync(input).size;
    if (size <= HEADER + TAG) throw new Error('Invalid encrypted package');
    const header = Buffer.alloc(HEADER), tag = Buffer.alloc(TAG);
    if (fs.readSync(input, header, 0, HEADER, 0) !== HEADER || !header.subarray(0, 8).equals(MAGIC) ||
        fs.readSync(input, tag, 0, TAG, size - TAG) !== TAG) throw new Error('Invalid encrypted package');
    key = await scryptKey(phrase, header.subarray(8, 24));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(24, 36));
    decipher.setAAD(header); decipher.setAuthTag(tag);
    output = fs.openSync(partial, 'wx', 0o600);
    await pipeline(fs.createReadStream(source, { fd: input, autoClose: false, start: HEADER, end: size - TAG - 1 }), decipher,
      fs.createWriteStream(partial, { fd: output, autoClose: false }));
    fs.fsyncSync(output); fs.closeSync(output); output = undefined;
    fs.linkSync(partial, destination); fs.unlinkSync(partial);
  } finally {
    key?.fill(0);
    if (output !== undefined) try { fs.closeSync(output); } catch { /* best effort */ }
    fs.closeSync(input);
    try { fs.unlinkSync(partial); } catch { /* absent */ }
  }
}
