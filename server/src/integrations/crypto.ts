// Sealed secrets (spec §6.2): AES-256-GCM under SETTINGS_KEY, node:crypto only. A sealed value is bound to its
// row and field by the additional authenticated data, so a value copied onto another row or field does not open.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** A sealed value that does not open: wrong key, wrong row or field, or tampered. Never says which. */
export class SecretOpenError extends Error {
  override name = 'SecretOpenError';
  constructor() {
    super('sealed secret could not be opened');
  }
}

/** The key from SETTINGS_KEY: canonical base64 of exactly 32 bytes. The error never echoes the value. */
export function parseSettingsKey(b64: string): Buffer {
  const key = Buffer.from(b64, 'base64');
  // Node's decoder skips characters it does not know; re-encoding catches junk, whitespace and missing padding.
  if (key.length !== KEY_BYTES || key.toString('base64') !== b64) {
    throw new RangeError('SETTINGS_KEY must be base64 of exactly 32 bytes (openssl rand -base64 32)');
  }
  return key;
}

function checkKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) throw new RangeError('settings key must be 32 bytes');
}

const aadBytes = (aad: string): Buffer => Buffer.from(aad, 'utf8');

/** 'v1:' + iv:ciphertext:tag, each base64url, with a fresh 12-byte IV. */
export function sealSecret(plain: string, key: Buffer, aad: string): string {
  checkKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadBytes(aad));
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), ciphertext.toString('base64url'), tag.toString('base64url')].join(':');
}

/** The plaintext, or SecretOpenError on any mismatch. */
export function openSecret(sealed: string, key: Buffer, aad: string): string {
  checkKey(key);
  const parts = sealed.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretOpenError();
  const [, ivText = '', ctText = '', tagText = ''] = parts;
  const iv = Buffer.from(ivText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  // A short tag would weaken GCM's check, so only the full 16 bytes are accepted.
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SecretOpenError();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadBytes(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(ctText, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretOpenError();
  }
}
