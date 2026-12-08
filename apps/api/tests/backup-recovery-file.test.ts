import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readApiBackupRecoveryPhrase } from '../src/modules/system/backup-recovery-file.js';

const original = process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-api-recovery-'));
afterEach(() => {
  if (original === undefined) delete process.env.PISHKAN_API_BACKUP_RECOVERY_FILE;
  else process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = original;
  for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true, recursive: true });
});

describe('API external recovery phrase file', () => {
  it('reads only a private, unlinked, single-line regular file', () => {
    const file = path.join(dir, 'phrase');
    const phrase = 'an independent recovery phrase with sufficient length';
    fs.writeFileSync(file, phrase + '\n', { mode: 0o600 });
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = file;
    expect(readApiBackupRecoveryPhrase()).toBe(phrase);
    fs.chmodSync(file, 0o640);
    expect(() => readApiBackupRecoveryPhrase()).toThrow();
    fs.chmodSync(file, 0o600);
    const link = path.join(dir, 'symlink'); fs.symlinkSync(file, link);
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = link;
    expect(() => readApiBackupRecoveryPhrase()).toThrow();
    fs.unlinkSync(link); fs.linkSync(file, link);
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = file;
    expect(() => readApiBackupRecoveryPhrase()).toThrow();
    fs.unlinkSync(link);
    for (const value of ['short', 'long-enough-recovery-phrase-first-line\nsecond-line', '\0'.repeat(40)]) {
      fs.writeFileSync(file, value);
      expect(() => readApiBackupRecoveryPhrase()).toThrow();
    }
    fs.writeFileSync(file, Buffer.from([0xff, 0xfe]));
    expect(() => readApiBackupRecoveryPhrase()).toThrow();
    process.env.PISHKAN_API_BACKUP_RECOVERY_FILE = 'relative-file';
    expect(() => readApiBackupRecoveryPhrase()).toThrow();
  });
});
