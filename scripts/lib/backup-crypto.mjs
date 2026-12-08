/*
 * Portable, versioned authenticated backup envelope.
 *
 * Used by the opt-in portable CLI backup/restore path. Other backup paths are
 * not encrypted. Callers supply the recovery phrase separately and include the
 * installation's application encryption key inside the encrypted payload.
 * A verified restore must never replace live data before authentication.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const scrypt = promisify(crypto.scrypt);
const MAGIC = Buffer.from('PSHBAK01', 'ascii');
const SALT_LENGTH = 16;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC.length + SALT_LENGTH + NONCE_LENGTH;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

async function deriveKey(phrase, salt) {
  if (typeof phrase !== 'string' || Array.from(phrase).length < 32 || Buffer.byteLength(phrase, 'utf8') > 1024) {
    throw new Error('Recovery phrase must contain 32 or more characters and at most 1024 UTF-8 bytes.');
  }
  return scrypt(phrase, salt, 32, SCRYPT);
}

function temporaryPath(destination) {
  return path.join(path.dirname(destination), `.${path.basename(destination)}.${crypto.randomBytes(16).toString('hex')}.tmp`);
}

/** Publish only after final authentication, without replacing an existing file. */
function publish(temp, destination) {
  fs.linkSync(temp, destination);
  fs.unlinkSync(temp);
}

/** Encrypt a file with a fresh salt/nonce. Neither path nor phrase is logged. */
export async function encryptBackup(source, destination, phrase) {
  const salt = crypto.randomBytes(SALT_LENGTH);
  const nonce = crypto.randomBytes(NONCE_LENGTH);
  const header = Buffer.concat([MAGIC, salt, nonce]);
  const key = await deriveKey(phrase, salt);
  const temp = temporaryPath(destination);
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeSync(fd, header);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(header);
    await pipeline(fs.createReadStream(source), cipher, fs.createWriteStream(temp, { fd, autoClose: false }));
    fs.writeSync(fd, cipher.getAuthTag());
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    publish(temp, destination);
  } finally {
    key.fill(0);
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ }
    try { fs.unlinkSync(temp); } catch { /* absent */ }
  }
}

/** Authenticate and decrypt before publishing any output. Never overwrite. */
export async function decryptBackup(source, destination, phrase) {
  const input = fs.openSync(source, 'r');
  let key;
  let out;
  const temp = temporaryPath(destination);
  try {
    const size = fs.fstatSync(input).size;
    if (size < HEADER_LENGTH + TAG_LENGTH) throw new Error('Invalid encrypted backup.');
    const header = Buffer.alloc(HEADER_LENGTH);
    const tag = Buffer.alloc(TAG_LENGTH);
    if (fs.readSync(input, header, 0, HEADER_LENGTH, 0) !== HEADER_LENGTH ||
        fs.readSync(input, tag, 0, TAG_LENGTH, size - TAG_LENGTH) !== TAG_LENGTH ||
        !header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Invalid encrypted backup.');
    key = await deriveKey(phrase, header.subarray(MAGIC.length, MAGIC.length + SALT_LENGTH));
    const nonce = header.subarray(MAGIC.length + SALT_LENGTH);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    out = fs.openSync(temp, 'wx', 0o600);
    const ciphertext = size === HEADER_LENGTH + TAG_LENGTH
      ? Readable.from([])
      : fs.createReadStream(source, { fd: input, autoClose: false, start: HEADER_LENGTH, end: size - TAG_LENGTH - 1 });
    await pipeline(ciphertext, decipher, fs.createWriteStream(temp, { fd: out, autoClose: false }));
    fs.fsyncSync(out);
    fs.closeSync(out); out = undefined;
    publish(temp, destination);
  } finally {
    key?.fill(0);
    if (out !== undefined) try { fs.closeSync(out); } catch { /* already closed */ }
    fs.closeSync(input);
    try { fs.unlinkSync(temp); } catch { /* absent */ }
  }
}
