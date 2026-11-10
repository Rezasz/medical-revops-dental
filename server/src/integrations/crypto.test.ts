import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openSecret, parseSettingsKey, sealSecret, SecretOpenError } from './crypto.js';

const key = randomBytes(32);
const AAD = 'integration:1:api_key';
const PLAIN = 'sk-test-PLAINTEXT-123456789';

/** Runs fn and reports what happened, so a broken seal fails on an assertion rather than an uncaught throw. */
function attempt<T>(fn: () => T): { ok: true; value: T } | { ok: false; error: unknown } {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error };
  }
}

function refused(fn: () => unknown): boolean {
  const r = attempt(fn);
  return !r.ok && r.error instanceof SecretOpenError;
}

/** Flips one bit in the first character of a base64url part, keeping it valid base64url. */
function flip(part: string): string {
  const bytes = Buffer.from(part, 'base64url');
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  return bytes.toString('base64url');
}

describe('sealed secrets', () => {
  it('seals and opens a secret', () => {
    const sealed = sealSecret(PLAIN, key, AAD);
    expect(sealed.startsWith('v1:')).toBe(true);
    expect(sealed.split(':')).toHaveLength(4);
    expect(sealed).not.toContain(PLAIN);
    expect(attempt(() => openSecret(sealed, key, AAD))).toEqual({ ok: true, value: PLAIN });
    // An empty value and a long one round-trip too.
    expect(attempt(() => openSecret(sealSecret('', key, AAD), key, AAD))).toEqual({ ok: true, value: '' });
    const long = 'é'.repeat(4096);
    expect(attempt(() => openSecret(sealSecret(long, key, AAD), key, AAD))).toEqual({ ok: true, value: long });
  });

  it('two seals of the same secret differ', () => {
    const a = sealSecret(PLAIN, key, AAD);
    const b = sealSecret(PLAIN, key, AAD);
    expect(a).not.toBe(b);
    // A fresh 12-byte IV each time.
    const ivA = Buffer.from(a.split(':')[1] ?? '', 'base64url');
    const ivB = Buffer.from(b.split(':')[1] ?? '', 'base64url');
    expect(ivA).toHaveLength(12);
    expect(ivA.equals(ivB)).toBe(false);
  });

  it('a tampered IV, ciphertext or tag does not open', () => {
    const sealed = sealSecret(PLAIN, key, AAD);
    const [v, iv, ct, tag] = sealed.split(':') as [string, string, string, string];
    expect(refused(() => openSecret([v, flip(iv), ct, tag].join(':'), key, AAD))).toBe(true);
    expect(refused(() => openSecret([v, iv, flip(ct), tag].join(':'), key, AAD))).toBe(true);
    expect(refused(() => openSecret([v, iv, ct, flip(tag)].join(':'), key, AAD))).toBe(true);
    // A truncated tag, a missing part, a wrong version and garbage are refused the same way.
    expect(refused(() => openSecret([v, iv, ct, tag.slice(0, 8)].join(':'), key, AAD))).toBe(true);
    expect(refused(() => openSecret([v, iv, ct].join(':'), key, AAD))).toBe(true);
    expect(refused(() => openSecret(['v2', iv, ct, tag].join(':'), key, AAD))).toBe(true);
    expect(refused(() => openSecret('not sealed', key, AAD))).toBe(true);
  });

  it('a wrong key does not open', () => {
    const sealed = sealSecret(PLAIN, key, AAD);
    expect(refused(() => openSecret(sealed, randomBytes(32), AAD))).toBe(true);
    // The error says nothing about the value.
    const r = attempt(() => openSecret(sealed, randomBytes(32), AAD));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(String((r.error as Error).message)).not.toContain(PLAIN);
  });

  it('a value sealed for one row or field does not open on another', () => {
    const sealed = sealSecret(PLAIN, key, 'integration:1:api_key');
    expect(refused(() => openSecret(sealed, key, 'integration:2:api_key'))).toBe(true);
    expect(refused(() => openSecret(sealed, key, 'integration:1:webhook_secret'))).toBe(true);
    expect(refused(() => openSecret(sealed, key, ''))).toBe(true);
    expect(attempt(() => openSecret(sealed, key, 'integration:1:api_key'))).toEqual({ ok: true, value: PLAIN });
  });

  it('the settings key must be 32 bytes', () => {
    const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64');
    const good = attempt(() => parseSettingsKey(b64(32)));
    expect(good.ok && good.value.length).toBe(32);
    for (const n of [31, 33, 0, 16, 64]) expect(attempt(() => parseSettingsKey(b64(n))).ok, `${n} bytes`).toBe(false);
    // Not base64 at all, or base64 with junk the decoder would skip, is refused.
    expect(attempt(() => parseSettingsKey(`${b64(32).slice(0, -2)}!=`)).ok).toBe(false);
    expect(attempt(() => parseSettingsKey(`${b64(32)} `)).ok).toBe(false);
    // The error never echoes the key.
    const bad = attempt(() => parseSettingsKey(b64(31)));
    if (!bad.ok) expect(String((bad.error as Error).message)).not.toContain(b64(31));
    // Sealing refuses a key of the wrong size too.
    expect(attempt(() => sealSecret(PLAIN, randomBytes(16), AAD)).ok).toBe(false);
  });
});
