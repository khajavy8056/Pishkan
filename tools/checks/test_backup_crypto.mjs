import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { encryptBackup, decryptBackup } from '../../scripts/lib/backup-crypto.mjs';

const phrase = 'separate long recovery phrase for integration tests';
const setup = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-crypto-'));

test('portable encryption roundtrip, randomization, private permissions and no cleartext', async () => {
  const dir = setup();
  try {
    const original = path.join(dir, 'source');
    const sample = Buffer.concat([Buffer.from('private-customer-conversation-and-application-key'), crypto.randomBytes(2 * 1024 * 1024)]);
    fs.writeFileSync(original, sample);
    const first = path.join(dir, 'first'); const second = path.join(dir, 'second');
    await encryptBackup(original, first, phrase);
    await encryptBackup(original, second, phrase);
    assert.notDeepEqual(fs.readFileSync(first), fs.readFileSync(second));
    assert.equal(fs.readFileSync(first).includes(Buffer.from('private-customer-conversation')), false);
    if (process.platform !== 'win32') assert.equal(fs.statSync(first).mode & 0o777, 0o600);
    const restored = path.join(dir, 'restored');
    await decryptBackup(first, restored, phrase);
    assert.deepEqual(fs.readFileSync(restored), sample);
    if (process.platform !== 'win32') assert.equal(fs.statSync(restored).mode & 0o777, 0o600);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('wrong phrase, truncation, modification and overwrite leave no published plaintext', async () => {
  const dir = setup();
  try {
    const source = path.join(dir, 'source'); const backup = path.join(dir, 'backup');
    fs.writeFileSync(source, 'sensitive content');
    await encryptBackup(source, backup, phrase);
    for (const [name, bytes, key] of [
      ['wrong', fs.readFileSync(backup), 'incorrect but sufficiently long phrase'],
      ['short', fs.readFileSync(backup).subarray(0, 25), phrase],
      ['tampered', (() => { const b = fs.readFileSync(backup); b[38] ^= 1; return b; })(), phrase],
    ]) {
      const corrupted = path.join(dir, `${name}.enc`); const output = path.join(dir, `${name}.out`);
      fs.writeFileSync(corrupted, bytes);
      await assert.rejects(decryptBackup(corrupted, output, key));
      assert.equal(fs.existsSync(output), false);
      assert.equal(fs.readdirSync(dir).some((item) => item.includes(`.${name}.out.`)), false);
    }
    const existing = path.join(dir, 'existing'); fs.writeFileSync(existing, 'untouched');
    await assert.rejects(decryptBackup(backup, existing, phrase));
    assert.equal(fs.readFileSync(existing, 'utf8'), 'untouched');
    await assert.rejects(encryptBackup(source, backup, phrase));
    await assert.rejects(encryptBackup(source, path.join(dir, 'weak'), 'short'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('empty inputs roundtrip and missing inputs leave no file', async () => {
  const dir = setup();
  try {
    const source = path.join(dir, 'empty'); const backup = path.join(dir, 'backup'); const restored = path.join(dir, 'output');
    fs.writeFileSync(source, '');
    await encryptBackup(source, backup, phrase);
    await decryptBackup(backup, restored, phrase);
    assert.equal(fs.statSync(restored).size, 0);
    await assert.rejects(encryptBackup(path.join(dir, 'missing'), path.join(dir, 'missing-output'), phrase));
    assert.equal(fs.existsSync(path.join(dir, 'missing-output')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
