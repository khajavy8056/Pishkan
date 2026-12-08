#!/usr/bin/env node
// Internal CLI: secret is read from a separately protected file, never argv or
// environment. Paths are arguments; no passphrase or child error is printed.
import fs from 'node:fs';
import { encryptBackup, decryptBackup } from './backup-crypto.mjs';

function recoveryPhrase(file) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(file, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.size > 4096 || (process.geteuid && stat.uid !== process.geteuid())) {
      throw new Error('Invalid recovery file permissions');
    }
    const bytes = fs.readFileSync(fd);
    try {
      const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r?\n$/, '');
      if (value.includes('\n') || value.includes('\r') || value.includes('\0')) throw new Error('Invalid recovery phrase');
      return value;
    } finally { bytes.fill(0); }
  } finally { fs.closeSync(fd); }
}

try {
  const [mode, source, destination, file, ...extra] = process.argv.slice(2);
  if (!source || !destination || !file || extra.length || !['encrypt', 'decrypt'].includes(mode)) throw new Error('Invalid arguments');
  const phrase = recoveryPhrase(file);
  if (mode === 'encrypt') await encryptBackup(source, destination, phrase);
  else await decryptBackup(source, destination, phrase);
} catch {
  console.error('Encrypted backup operation failed. Check the recovery file, archive, permissions, and disk space.');
  process.exitCode = 1;
}
