/**
 * Off-server backup transfers: SFTP (SSH), FTP/FTPS, Google Drive (OAuth).
 *
 * The local backup row stays the source of truth; every uploaded part gets a
 * `backup_transfers` row with its remote path, size, checksum and outcome.
 * Credentials are read through getSecret (AES-256-GCM at rest) and never
 * logged. Failures are recorded and surfaced to admins — a failed transfer
 * never deletes or invalidates the local copy.
 *
 * Retention is optional and operates only on recorded, complete verified
 * transfer batches; it never lists or guesses ownership from remote names.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import { one, q, run, nowIso } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { safeErrorText } from '../../lib/safe-log.js';
import { env } from '../../env.js';
import { getBool, getNumber, getString, getSecret } from '../settings/service.js';
import { logEvent } from '../logging/service.js';
import { notifyRole } from '../notifications/service.js';
import { badRequest, notFound } from '../../http/errors.js';
import { backupStorageRoot, type BackupRow } from './backup.js';
import { apiExternalEncryptionRequired, readApiBackupRecoveryPhrase } from './backup-recovery-file.js';
import { createPortableBackup } from './portable-backup.js';

export type ExternalTarget = 'sftp' | 'ftp' | 'gdrive';
const EXTERNAL_TARGETS: readonly ExternalTarget[] = ['sftp', 'ftp', 'gdrive'];

function checkedTarget(value: string): ExternalTarget {
  if (!EXTERNAL_TARGETS.includes(value as ExternalTarget)) throw badRequest('مقصد خارجی نامعتبر است.');
  return value as ExternalTarget;
}

/** Preserve existing single-target settings until multi-target is explicitly enabled. */
export async function configuredExternalTargets(): Promise<ExternalTarget[]> {
  if (!(await getBool('backup.external_multi_enabled'))) {
    return [checkedTarget(await getString('backup.external_target'))];
  }
  const flags = await Promise.all(EXTERNAL_TARGETS.map((target) => getBool(`backup.external_${target}_enabled`)));
  const targets = EXTERNAL_TARGETS.filter((_target, index) => flags[index]);
  if (targets.length === 0) throw badRequest('در حالت چند مقصد باید دست‌کم یک مقصد خارجی انتخاب شود.');
  return targets;
}

export interface TransferRow {
  id: string; backup_id: string; target: string; filename: string; remote_path: string;
  size: number; checksum: string | null; status: string; error: string | null; created_at: string;
}

export interface UploadedPart { remotePath: string; size: number; }

/** One destination connection; implementations live below. */
export interface ExternalAdapter {
  /** Verify credentials and folder accessibility. The orchestration also writes a probe. */
  test(): Promise<{ ok: boolean; message: string }>;
  /** Upload one local file into the destination folder, return remote path. */
  upload(localFile: string, remoteName: string): Promise<UploadedPart>;
  /** Read the uploaded bytes back and compare with the local SHA-256 and size. */
  verify(remotePath: string, checksum: string, size: number): Promise<void>;
  /** Download a probe into a private local path for a real restore. */
  downloadProbe(remotePath: string, localFile: string): Promise<void>;
  /** Delete only the exact, random connection-test object created by this call. */
  removeProbe(remotePath: string): Promise<void>;
  /** Remove a previously recorded backup object, never a directory or probe. */
  removeBackup(remotePath: string): Promise<void>;
  close(): Promise<void>;
}

function isProbeName(name: string): boolean {
  return /^pishkan-connection-test-[a-f0-9]{32}\.tmp$/.test(name);
}

function isRecordedBackupName(name: string): boolean {
  return /^pishkan-[a-f0-9]{32}-pishkan-[A-Za-z0-9_.-]+$/.test(name);
}

function verificationSink(expectedChecksum: string, expectedSize: number) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const sink = new Writable({ write(chunk: Buffer, _encoding, callback) {
    size += chunk.length;
    hash.update(chunk);
    callback();
  } });
  return {
    sink,
    assertMatch() {
      if (size !== expectedSize || hash.digest('hex') !== expectedChecksum) throw new Error('Remote read-back mismatch');
    },
  };
}

/* ------------------------------- SFTP ---------------------------------- */

/** OpenSSH SHA256 fingerprint, configured through a separately trusted channel. */
export function sftpFingerprintHex(value: string): string | null {
  const fingerprint = value.trim();
  if (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(fingerprint)) return null;
  const digest = Buffer.from(fingerprint.slice(7), 'base64');
  return digest.length === 32 ? digest.toString('hex') : null;
}

async function sftpAdapter(): Promise<ExternalAdapter> {
  const host = (await getString('backup.sftp_host')).trim();
  const port = await getNumber('backup.sftp_port');
  const username = (await getString('backup.sftp_username')).trim();
  const fingerprintValue = await getString('backup.sftp_host_fingerprint');
  const fingerprint = sftpFingerprintHex(fingerprintValue);
  if ((env.isProd || fingerprintValue.trim()) && !fingerprint) throw badRequest('اثر انگشت معتبر کلید میزبان SFTP لازم است؛ آن را از مدیر مقصد تأیید و ثبت کنید.');
  const password = await getSecret('backup.sftp_password');
  const privateKey = await getSecret('backup.sftp_private_key');
  const passphrase = await getSecret('backup.sftp_passphrase');
  const remoteDir = ((await getString('backup.external_path')) || 'pishkan-backups').trim();
  if (!host || !username || (!password && !privateKey)) {
    throw badRequest('تنظیمات SFTP کامل نیست: میزبان، نام کاربری و یکی از رمز/کلید خصوصی لازم است.');
  }
  const { Client } = await import('ssh2');
  const conn = new Client();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { conn.destroy(); reject(new Error('اتصال SFTP در مهلت ۲۰ ثانیه برقرار نشد.')); }, 20_000);
    conn.on('ready', () => { clearTimeout(timer); resolve(); });
    conn.on('error', () => { clearTimeout(timer); reject(new Error('خطای اتصال SFTP')); });
    conn.connect({
      host, port, username,
      ...(fingerprint ? { hostHash: 'sha256' as const, hostVerifier: (hash: string) => hash === fingerprint } : {}),
      ...(privateKey ? { privateKey, ...(passphrase ? { passphrase } : {}) } : { password }),
      readyTimeout: 20_000,
    });
  });
  const sftp = await new Promise<any>((resolve, reject) => {
    conn.sftp((err, s) => (err ? reject(new Error('راه‌اندازی SFTP ناموفق')) : resolve(s)));
  }).catch((error) => { conn.end(); throw error; });
  const call = <T>(fn: (cb: (err: any, result?: T) => void) => void) =>
    new Promise<T>((resolve, reject) => fn((err, result) => (err ? reject(err) : resolve(result as T))));

  // mkdir -p over SFTP (no shell on the remote side).
  const parts = remoteDir.split('/').filter(Boolean);
  let cursor = remoteDir.startsWith('/') ? '/' : '';
  for (const part of parts) {
    cursor = cursor ? path.posix.join(cursor, part) : part;
    await call<void>((cb) => sftp.mkdir(cursor, cb)).catch(() => undefined); // exists → fine
  }

  return {
    async test() {
      await call<any[]>((cb) => sftp.readdir(cursor, cb));
      return { ok: true, message: `اتصال SFTP به ${host}:${port} برقرار است و پوشهٔ ${cursor} قابل دسترسی است.` };
    },
    async upload(localFile, remoteName) {
      const remotePath = path.posix.join(cursor, remoteName);
      await new Promise<void>((resolve, reject) => {
        sftp.fastPut(localFile, remotePath, (err: any) => (err ? reject(new Error('بارگذاری SFTP ناموفق')) : resolve()));
      });
      const stat = await call<any>((cb) => sftp.stat(remotePath, cb));
      const localSize = fs.statSync(localFile).size;
      if (Number(stat.size) !== localSize) {
        throw new Error(`اندازهٔ فایل روی مقصد (${stat.size}) با مبدأ (${localSize}) برابر نیست؛ انتقال ناقص بود.`);
      }
      return { remotePath, size: localSize };
    },
    async verify(remotePath, checksum, size) {
      const verifier = verificationSink(checksum, size);
      await pipeline(sftp.createReadStream(remotePath), verifier.sink, { signal: AbortSignal.timeout(10 * 60_000) });
      verifier.assertMatch();
    },
    async downloadProbe(remotePath, localFile) {
      if (!isProbeName(path.posix.basename(remotePath)) || path.posix.dirname(remotePath) !== (cursor || '.')) throw new Error('Invalid probe path');
      await pipeline(sftp.createReadStream(remotePath), fs.createWriteStream(localFile, { flags: 'wx', mode: 0o600 }), { signal: AbortSignal.timeout(30 * 60_000) });
    },
    async removeProbe(remotePath) {
      if (!isProbeName(path.posix.basename(remotePath)) || path.posix.dirname(remotePath) !== (cursor || '.')) throw new Error('Invalid probe path');
      await call<void>((cb) => sftp.unlink(remotePath, cb));
    },
    async removeBackup(remotePath) {
      if (!isRecordedBackupName(path.posix.basename(remotePath)) || path.posix.dirname(remotePath) !== (cursor || '.')) throw new Error('Invalid recorded backup path');
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          call<void>((cb) => sftp.unlink(remotePath, cb)),
          new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { conn.destroy(); reject(new Error('SFTP deletion timed out')); }, 30_000); }),
        ]);
      } finally { if (timer) clearTimeout(timer); }
    },
    async close() { conn.end(); },
  };
}

/* -------------------------------- FTP ---------------------------------- */

async function ftpAdapter(): Promise<ExternalAdapter> {
  const host = (await getString('backup.ftp_host')).trim();
  const port = await getNumber('backup.ftp_port');
  const user = (await getString('backup.ftp_username')).trim();
  const secure = await getBool('backup.ftp_secure');
  if (env.isProd && !secure) throw badRequest('انتقال FTP بدون TLS در تولید مجاز نیست؛ FTPS را فعال کنید.');
  const password = await getSecret('backup.ftp_password');
  const remoteDir = ((await getString('backup.external_path')) || 'pishkan-backups').trim();
  if (!host || !user) throw badRequest('تنظیمات FTP کامل نیست: میزبان و نام کاربری لازم است.');
  const ftp = await import('basic-ftp');
  const client = new ftp.Client(30_000);
  try {
    await client.access({ host, port, user, password, secure });
    await client.ensureDir(remoteDir);
  } catch (error) { client.close(); throw error; }

  return {
    async test() {
      const list = await client.list();
      return { ok: true, message: `اتصال ${secure ? 'FTPS' : 'FTP'} به ${host}:${port} برقرار است (${list.length} قلم در پوشهٔ مقصد).` };
    },
    async upload(localFile, remoteName) {
      await client.uploadFrom(localFile, remoteName);
      const size = await client.size(remoteName);
      const localSize = fs.statSync(localFile).size;
      if (size !== localSize) {
        throw new Error(`اندازهٔ فایل روی مقصد (${size}) با مبدأ (${localSize}) برابر نیست؛ انتقال ناقص بود.`);
      }
      return { remotePath: path.posix.join(remoteDir, remoteName), size: localSize };
    },
    async verify(remotePath, checksum, size) {
      const verifier = verificationSink(checksum, size);
      await client.downloadTo(verifier.sink, path.posix.basename(remotePath));
      verifier.assertMatch();
    },
    async downloadProbe(remotePath, localFile) {
      const name = path.posix.basename(remotePath);
      if (!isProbeName(name) || path.posix.dirname(remotePath) !== path.posix.dirname(path.posix.join(remoteDir, 'probe'))) throw new Error('Invalid probe path');
      const stream = fs.createWriteStream(localFile, { flags: 'wx', mode: 0o600 });
      try { await client.downloadTo(stream, name); } finally { stream.destroy(); }
    },
    async removeProbe(remotePath) {
      const name = path.posix.basename(remotePath);
      if (!isProbeName(name) || path.posix.dirname(remotePath) !== path.posix.dirname(path.posix.join(remoteDir, 'probe'))) throw new Error('Invalid probe path');
      await client.remove(name);
    },
    async removeBackup(remotePath) {
      const name = path.posix.basename(remotePath);
      if (!isRecordedBackupName(name) || path.posix.dirname(remotePath) !== path.posix.dirname(path.posix.join(remoteDir, 'probe'))) throw new Error('Invalid recorded backup path');
      await client.remove(name);
    },
    async close() { client.close(); },
  };
}

/* ----------------------------- Google Drive ----------------------------- */

async function gdriveAdapter(): Promise<ExternalAdapter> {
  const clientId = (await getString('backup.gdrive_client_id')).trim();
  const clientSecret = await getSecret('backup.gdrive_client_secret');
  const refreshToken = await getSecret('backup.gdrive_refresh_token');
  const folderId = (await getString('backup.gdrive_folder_id')).trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw badRequest('تنظیمات Google Drive کامل نیست: Client ID، Client Secret و Refresh Token لازم است (راهنما: docs/BACKUP-EXTERNAL-FA.md).');
  }
  // Fresh access token from the stored refresh token — the app never needs
  // an interactive OAuth round-trip after the one-time setup.
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(20_000),
  });
  const tokenJson: any = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokenJson.access_token) {
    throw new Error(`دریافت توکن Google ناموفق بود (${tokenResponse.status}).`);
  }
  const accessToken = String(tokenJson.access_token);
  const authHeaders = { Authorization: `Bearer ${accessToken}` };
  const probes = new Set<string>();

  async function driveFetch(url: string, init: RequestInit = {}, timeoutMs = 120_000): Promise<Response> {
    const response = await fetch(url, { ...init, headers: { ...authHeaders, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    return response;
  }

  return {
    async test() {
      const about = await driveFetch('https://www.googleapis.com/drive/v3/about?fields=user,storageQuota');
      if (!about.ok) return { ok: false, message: `دسترسی به Google Drive ممکن نیست (${about.status}). دسترسی drive.file و صحت Refresh Token را بررسی کنید.` };
      const info: any = await about.json();
      return { ok: true, message: `اتصال Google Drive برقرار است (حساب: ${info?.user?.emailAddress ?? 'نامشخص'}).` };
    },
    async upload(localFile, remoteName) {
      const metadata: Record<string, unknown> = { name: remoteName };
      if (folderId) metadata.parents = [folderId];
      // Resumable upload: initiate, then PUT the bytes. Handles large archives.
      const init = await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size,name', {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream' },
        body: JSON.stringify(metadata),
      });
      if (!init.ok) throw new Error(`شروع بارگذاری Google Drive ناموفق (${init.status}).`);
      const sessionUrl = init.headers.get('location');
      if (!sessionUrl) throw new Error('Google Drive نشانی نشست بارگذاری را برنگرداند.');
      const session = new URL(sessionUrl);
      if (session.protocol !== 'https:' || session.username || session.password || session.port || !['www.googleapis.com', 'content.googleapis.com'].includes(session.hostname)) {
        throw new Error('Invalid Google Drive upload endpoint');
      }
      const size = fs.statSync(localFile).size;
      const body = fs.createReadStream(localFile);
      let put: Response;
      try {
        put = await fetch(sessionUrl, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) },
          body: body as any,
          duplex: 'half',
          redirect: 'error',
          signal: AbortSignal.timeout(10 * 60_000),
        } as RequestInit);
      } finally { body.destroy(); }
      const putJson: any = await put.json().catch(() => ({}));
      if (!put.ok || !putJson.id || !/^[A-Za-z0-9_-]+$/.test(String(putJson.id))) throw new Error(`بارگذاری Google Drive ناموفق (${put.status}).`);
      if (String(putJson.size ?? '') !== String(size)) {
        throw new Error('اندازهٔ فایل ثبت‌شده در Google Drive با فایل مبدأ برابر نیست.');
      }
      const remotePath = `gdrive:${putJson.id}`;
      if (isProbeName(remoteName)) probes.add(remotePath);
      return { remotePath, size };
    },
    async verify(remotePath, checksum, size) {
      const fileId = remotePath.startsWith('gdrive:') ? remotePath.slice(7) : '';
      if (!/^[A-Za-z0-9_-]+$/.test(fileId)) throw new Error('Invalid Google Drive file ID');
      const response = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {}, 10 * 60_000);
      if (!response.ok || !response.body) throw new Error('Google Drive read-back failed');
      const verifier = verificationSink(checksum, size);
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          verifier.sink.write(Buffer.from(value));
        }
        verifier.sink.end();
        verifier.assertMatch();
      } finally { reader.releaseLock(); }
    },
    async downloadProbe(remotePath, localFile) {
      const fileId = remotePath.startsWith('gdrive:') ? remotePath.slice(7) : '';
      if (!/^[A-Za-z0-9_-]+$/.test(fileId) || !probes.has(remotePath)) throw new Error('Invalid Google Drive probe');
      const response = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {}, 30 * 60_000);
      if (!response.ok || !response.body) throw new Error('Google Drive download failed');
      const { Readable } = await import('node:stream');
      await pipeline(Readable.fromWeb(response.body as any), fs.createWriteStream(localFile, { flags: 'wx', mode: 0o600 }));
    },
    async removeProbe(remotePath) {
      const fileId = remotePath.startsWith('gdrive:') ? remotePath.slice(7) : '';
      if (!/^[A-Za-z0-9_-]+$/.test(fileId) || !probes.has(remotePath)) throw new Error('Invalid Google Drive probe');
      const result = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, { method: 'DELETE' });
      if (!result.ok) throw new Error('Google Drive test cleanup failed');
      probes.delete(remotePath);
    },
    async removeBackup(remotePath) {
      const fileId = remotePath.startsWith('gdrive:') ? remotePath.slice(7) : '';
      if (!/^[A-Za-z0-9_-]+$/.test(fileId)) throw new Error('Invalid Google Drive backup ID');
      const result = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, { method: 'DELETE' });
      if (!result.ok) throw new Error('Google Drive backup deletion failed');
    },
    async close() { /* stateless HTTP */ },
  };
}

export async function openAdapter(target: ExternalTarget): Promise<ExternalAdapter> {
  if (target === 'sftp') return sftpAdapter();
  if (target === 'ftp') return ftpAdapter();
  if (target === 'gdrive') return gdriveAdapter();
  throw badRequest('مقصد خارجی نامعتبر است.');
}

/* ----------------------------- orchestration ---------------------------- */

async function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function localPath(filename: string, root: string): string {
  if (path.basename(filename) !== filename) throw badRequest('نام فایل پشتیبان نامعتبر است.');
  return path.join(root, filename);
}

/** Verify credentials, folder, write, full read-back and removal of a random probe. */
export async function testExternalTarget(requestedTarget?: ExternalTarget): Promise<{ ok: boolean; target: string; message: string }> {
  const target = checkedTarget(requestedTarget ?? await getString('backup.external_target'));
  let adapter: ExternalAdapter | null = null;
  try {
    adapter = await openAdapter(target);
    const result = await adapter.test();
    if (!result.ok) return { ...result, target };
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-connection-test-'));
    let probePath: string | undefined;
    try {
      const bytes = crypto.randomBytes(64);
      const file = path.join(probeDir, 'probe');
      fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
      const remoteName = `pishkan-connection-test-${crypto.randomBytes(16).toString('hex')}.tmp`;
      const uploaded = await adapter.upload(file, remoteName);
      probePath = uploaded.remotePath;
      await adapter.verify(probePath, crypto.createHash('sha256').update(bytes).digest('hex'), bytes.length);
      await adapter.removeProbe(probePath);
      probePath = undefined;
      return { target, ok: true, message: `${result.message} نوشتن، بازخوانی و حذف فایل آزمایشی نیز موفق بود؛ این آزمون بازیابی کامل نیست.` };
    } finally {
      if (probePath) await adapter.removeProbe(probePath).catch(() => undefined);
      fs.rmSync(probeDir, { recursive: true, force: true });
    }
  } catch {
    if (target === 'sftp' && env.isProd && !sftpFingerprintHex(await getString('backup.sftp_host_fingerprint'))) return { ok: false, target, message: 'اثر انگشت معتبر کلید میزبان SFTP لازم است؛ آن را از مدیر مقصد تأیید و ثبت کنید.' };
    if (target === 'ftp' && env.isProd && !(await getBool('backup.ftp_secure'))) return { ok: false, target, message: 'انتقال FTP بدون TLS در تولید مجاز نیست؛ FTPS را فعال کنید.' };
    const label = target === 'sftp' ? 'SFTP' : target === 'ftp' ? 'FTP' : target === 'gdrive' ? 'Google Drive' : 'خارجی';
    return { ok: false, target, message: `آزمایش مقصد ${label} ناموفق بود؛ تنظیمات، دسترسی و اتصال را بررسی کنید.` };
  } finally {
    await adapter?.close().catch(() => undefined);
  }
}

export interface TransferSummary {
  backupId: string; target: string; uploaded: number; failed: number; pruned: number; errors: string[]; retentionError?: string;
}

/**
 * Transfer a successful backup to a configured external target. When
 * encryption is required, only a complete encrypted envelope is uploaded. Called after manual and scheduled backups when external storage is
 * enabled. Never throws for transfer problems — each part's outcome is
 * recorded, and admins are notified once per backup on failure.
 */
type EncryptedPart = { filename: string; path: string; checksum: string; cleanup: () => void };
export type RecordedOffsitePart = { transferId: string; target: ExternalTarget; remotePath: string; size: number; checksum: string };

async function makeEncryptedPart(backupId: string): Promise<EncryptedPart> {
  const phrase = readApiBackupRecoveryPhrase();
  const artifact = await createPortableBackup(backupId, phrase);
  try { return { ...artifact, checksum: await hashFile(artifact.path) }; }
  catch (error) { artifact.cleanup(); throw error; }
}

/** Standalone transfer uses the same encryption policy as multi-target calls. */
export async function transferBackup(backupId: string, requestedTarget?: ExternalTarget): Promise<TransferSummary> {
  const { withLocalBackupLease } = await import('./backup-local-retention.js');
  return withLocalBackupLease(async () => {
    let encrypted: EncryptedPart | undefined;
    try {
      if (await apiExternalEncryptionRequired()) encrypted = await makeEncryptedPart(backupId);
      return await transferPreparedBackup(backupId, requestedTarget, encrypted);
    } finally { encrypted?.cleanup(); }
  });
}

async function transferPreparedBackup(backupId: string, requestedTarget?: ExternalTarget, encrypted?: EncryptedPart, recorded?: RecordedOffsitePart[]): Promise<TransferSummary> {
  const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
  if (backup.status !== 'ok') throw badRequest('فقط نسخهٔ پشتیبان موفق قابل انتقال به مقصد خارجی است.');
  const target = checkedTarget(requestedTarget ?? await getString('backup.external_target'));
  const summary: TransferSummary = { backupId, target, uploaded: 0, failed: 0, pruned: 0, errors: [] };

  const root = backupStorageRoot(backup);
  const parts: { filename: string; checksum: string | null; file?: string }[] = encrypted
    ? [{ filename: encrypted.filename, checksum: encrypted.checksum, file: encrypted.path }]
    : [{ filename: backup.filename, checksum: backup.checksum }];
  if (!encrypted) {
    if (backup.uploads_filename) parts.push({ filename: backup.uploads_filename, checksum: backup.uploads_checksum ?? null });
    const codeMatch = /^pishkan-(.+)\.(dump|db)$/.exec(backup.filename);
    if (codeMatch) {
      const codeFilename = `pishkan-code-${codeMatch[1]}.tar.gz`;
      if (fs.existsSync(path.join(root, codeFilename))) parts.push({ filename: codeFilename, checksum: null });
    }
  }

  let adapter: ExternalAdapter | null = null;
  try {
    adapter = await openAdapter(target);
    for (const part of parts) {
      const file = part.file ?? localPath(part.filename, root);
      const transferId = id('btr');
      try {
        if (!fs.existsSync(file)) throw new Error('فایل محلی پشتیبان پیدا نشد.');
        const checksum = await hashFile(file);
        if (part.checksum && checksum !== part.checksum) throw new Error('Local backup checksum mismatch');
        // Never overwrite an earlier remote copy on retry or partial failure.
        const remoteName = `pishkan-${crypto.randomBytes(16).toString('hex')}-${part.filename}`;
        const uploaded = await adapter.upload(file, remoteName);
        await adapter.verify(uploaded.remotePath, checksum, fs.statSync(file).size);
        await run(
          `INSERT INTO backup_transfers (id, backup_id, target, filename, remote_path, size, checksum, status, error, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'verified', NULL, ?)`,
          [transferId, backupId, target, part.filename, uploaded.remotePath, uploaded.size, checksum, nowIso()],
        );
        recorded?.push({ transferId, target, remotePath: uploaded.remotePath, size: uploaded.size, checksum });
        summary.uploaded += 1;
      } catch (error) {
        const message = 'انتقال فایل ناموفق بود؛ دسترسی، اتصال و فضای مقصد را بررسی کنید.';
        summary.failed += 1;
        summary.errors.push(`${part.filename}: ${message}`);
        await run(
          `INSERT INTO backup_transfers (id, backup_id, target, filename, remote_path, size, checksum, status, error, created_at)
           VALUES (?, ?, ?, ?, '', 0, NULL, 'failed', ?, ?)`,
          [transferId, backupId, target, part.filename, message.slice(0, 500), nowIso()],
        ).catch(() => undefined);
      }
    }

  } catch (error) {
    const message = 'اتصال به مقصد خارجی ناموفق بود؛ تنظیمات و دسترسی را بررسی کنید.';
    summary.failed += Math.max(0, parts.length - summary.uploaded - summary.failed);
    summary.errors.push(message);
    await run(
      `INSERT INTO backup_transfers (id, backup_id, target, filename, remote_path, size, checksum, status, error, created_at)
       VALUES (?, ?, ?, '', '', 0, NULL, 'failed', ?, ?)`,
      [id('btr'), backupId, target, message.slice(0, 500), nowIso()],
    ).catch(() => undefined);
  } finally {
    await adapter?.close().catch(() => undefined);
  }

  await logEvent({
    level: summary.failed > 0 ? 'ERROR' : 'INFO',
    category: 'backup', action: 'backup.external_transfer', result: summary.failed > 0 ? 'failure' : 'success',
    entityType: 'backup', entityId: backupId,
    message: summary.failed > 0
      ? `Backup transfer to ${target} was incomplete (${summary.uploaded} succeeded, ${summary.failed} failed).`
      : `پشتیبان به مقصد خارجی ${target} منتقل شد (${summary.uploaded} فایل).`,
    details: { target, uploaded: summary.uploaded, failed: summary.failed, pruned: summary.pruned, errors: summary.errors.slice(0, 5) },
  });

  if (summary.failed > 0) {
    await notifyRole(['super_admin'], {
      title: 'انتقال پشتیبان به مقصد خارجی ناموفق بود',
      sms: { eventCode: 'backup_transfer_failed', variables: {
        transfer_status: 'انتقال کامل نشد؛ نسخهٔ محلی حفظ شده است و تنظیمات مقصد را بررسی کنید',
      } },
      body: `نسخهٔ ${backup.filename} به ${target} کامل منتقل و بازخوانی نشد: ${summary.errors[0] ?? ''} — نسخهٔ محلی خودکار حذف نشده است؛ تنظیمات مقصد را بررسی کنید.`,
      kind: 'error', link: '/admin/operations?tab=backup',
      idempotencyKey: `backup-external-failed:${backupId}:${target}`,
    }).catch(() => undefined);
  }
  return summary;
}

export interface ConfiguredTransferSummary extends TransferSummary {
  targets: TransferSummary[];
  retentionError?: string;
}

/** Attempt every configured target independently; no destination failure deletes a copy. */
export async function transferBackupToConfiguredTargets(backupId: string): Promise<ConfiguredTransferSummary> {
  const { withLocalBackupLease } = await import('./backup-local-retention.js');
  return withLocalBackupLease(() => transferBackupToConfiguredTargetsUnlocked(backupId));
}

async function transferBackupToConfiguredTargetsUnlocked(backupId: string): Promise<ConfiguredTransferSummary> {
  // Reject a missing or unverified backup before starting any external writes.
  const backup = await one<BackupRow>('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw notFound('نسخه پشتیبان یافت نشد.');
  if (backup.status !== 'ok') throw badRequest('فقط نسخهٔ پشتیبان موفق قابل انتقال به مقصد خارجی است.');
  const selected = await configuredExternalTargets();
  const full = Boolean(backup.uploads_filename && backup.uploads_checksum && backup.checksum);
  const retention = await import('./backup-retention.js');
  // Snapshot before connecting; on any ambiguity transfers still run, but no
  // provenance is recorded and no automatic deletion can be attempted.
  const before = full ? await retention.snapshotOffsiteDestinations(selected).catch(() => null) : null;
  const encrypted = await apiExternalEncryptionRequired() ? await makeEncryptedPart(backupId) : undefined;
  const results: TransferSummary[] = [];
  const recorded: RecordedOffsitePart[] = [];
  try {
    for (const target of selected) {
      try {
        results.push(await transferPreparedBackup(backupId, target, encrypted, recorded));
      } catch {
        // A database/logging failure can leave the remote outcome unknown. Never
        // assume failure means nothing was uploaded and do not retry implicitly.
        const message = 'نتیجهٔ انتقال این مقصد نامشخص است؛ تاریخچه و مقصد را بررسی کنید.';
        results.push({ backupId, target, uploaded: 0, failed: 1, pruned: 0, errors: [message] });
        await logEvent({ level: 'ERROR', category: 'backup', action: 'backup.external_transfer', result: 'failure',
          entityType: 'backup', entityId: backupId, message, details: { target } }).catch(() => undefined);
        await notifyRole(['super_admin'], {
          title: 'Backup transfer result is unknown', body: `${target}: ${message}`,
          sms: { eventCode: 'backup_transfer_failed', variables: {
            transfer_status: 'نتیجهٔ انتقال نامشخص است؛ تاریخچهٔ پشتیبان و مقصد را بررسی کنید',
          } },
          kind: 'error', link: '/admin/operations?tab=backup', idempotencyKey: `backup-external-failed:${backupId}:${target}`,
        }).catch(() => undefined);
      }
    }
  } finally { encrypted?.cleanup(); }
  let pruned = 0;
  let retentionError: string | undefined;
  if (full && results.length === selected.length && results.every((result) => result.failed === 0 && result.uploaded > 0)) {
    try {
      const after = await retention.snapshotOffsiteDestinations(selected);
      if (!before || before !== after || recorded.length !== results.reduce((sum, result) => sum + result.uploaded, 0) || selected.some((target) => !recorded.some((part) => part.target === target))) throw new Error('Transfer provenance unavailable');
      const batch = await retention.recordOffsiteBatch(backup, after, recorded);
      const outcome = await retention.pruneOffsiteBackups(selected, after, batch);
      pruned = outcome.pruned;
      retentionError = outcome.error;
    } catch {
      if (await getBool('backup.external_prune_enabled').catch(() => false)) {
        retentionError = 'Auto-cleanup was stopped; transfer history or destination settings could not be fully verified.';
        await logEvent({ level: 'ERROR', category: 'backup', action: 'backup.external_retention', result: 'failure', entityType: 'backup', entityId: backupId, message: retentionError }).catch(() => undefined);
      }
    }
  }
  return {
    backupId, target: selected.length === 1 ? selected[0]! : 'multiple',
    uploaded: results.reduce((sum, result) => sum + result.uploaded, 0),
    failed: results.reduce((sum, result) => sum + result.failed, 0), pruned,
    errors: results.flatMap((result) => result.errors.map((error) => `${result.target}: ${error}`)),
    ...(retentionError ? { retentionError } : {}),
    targets: results,
  };
}

/** Post-backup hook: transfer when enabled; a transfer failure never fails the backup itself. */
export async function maybeTransferBackup(backupId: string): Promise<TransferSummary | null> {
  try {
    if (!(await getBool('backup.external_enabled'))) return null;
    return await transferBackupToConfiguredTargets(backupId);
  } catch (error) {
    await logEvent({
      level: 'ERROR', category: 'backup', action: 'backup.external_transfer', result: 'failure',
      entityType: 'backup', entityId: backupId,
      message: 'External backup transfer did not run.',
      details: { error: safeErrorText(error) },
    }).catch(() => undefined);
    const target = 'unknown';
    const message = 'انتقال خارجی اجرا نشد؛ نسخهٔ محلی خودکار حذف نشده است. تنظیمات و دسترسی را بررسی کنید.';
    await notifyRole(['super_admin'], {
      title: 'انتقال پشتیبان به مقصد خارجی ناموفق بود', body: message,
      sms: { eventCode: 'backup_transfer_failed', variables: {
        transfer_status: 'انتقال اجرا نشد؛ نسخهٔ محلی حذف نشده است و تنظیمات مقصد را بررسی کنید',
      } },
      kind: 'error', link: '/admin/operations?tab=backup',
      idempotencyKey: `backup-external-failed:${backupId}`,
    }).catch(() => undefined);
    return { backupId, target, uploaded: 0, failed: 1, pruned: 0, errors: [message] };
  }
}

export async function listTransfers(backupId?: string): Promise<TransferRow[]> {
  if (backupId) {
    return q<TransferRow>('SELECT * FROM backup_transfers WHERE backup_id = ? ORDER BY created_at DESC LIMIT 100', [backupId]);
  }
  return q<TransferRow>('SELECT * FROM backup_transfers ORDER BY created_at DESC LIMIT 100');
}
