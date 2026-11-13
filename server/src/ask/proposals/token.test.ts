import * as crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { argsHash, canonicalArgs, proposalKey, signProposal, verifyProposal, type TokenFields } from './token.js';

// timingSafeEqual is wrapped so the test can see that every verify compares with it, on equal lengths, and nothing else.
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

const KEY = proposalKey(Buffer.alloc(32, 0x5a));
const P: TokenFields = { id: 41, user_key: 'staff:7', kind: 'message', args_hash: argsHash({ conversation_id: 12, body: 'See you at 9.' }), expires_ms: 1_794_300_000_000 };

afterEach(() => {
  vi.mocked(crypto.timingSafeEqual).mockClear();
});

describe('the proposal token', () => {
  it('a token verifies only for its id, user, kind, args and expiry', () => {
    const token = signProposal(KEY, P);
    expect(token).toMatch(/^p1\.41\.1794300000000\.[A-Za-z0-9_-]{43}$/);
    expect(verifyProposal(KEY, token, P)).toBe(true);
    // Each bound value, changed alone, fails.
    expect(verifyProposal(KEY, token, { ...P, id: 42 })).toBe(false);
    expect(verifyProposal(KEY, token, { ...P, user_key: 'staff:8' })).toBe(false);
    expect(verifyProposal(KEY, token, { ...P, user_key: 'owner' })).toBe(false);
    expect(verifyProposal(KEY, token, { ...P, kind: 'action' })).toBe(false);
    expect(verifyProposal(KEY, token, { ...P, args_hash: argsHash({ conversation_id: 12, body: 'See you at 10.' }) })).toBe(false);
    expect(verifyProposal(KEY, token, { ...P, expires_ms: P.expires_ms + 1 })).toBe(false);
    // Another settings key signs differently; the key is HKDF's own, never the settings key itself.
    expect(verifyProposal(proposalKey(Buffer.alloc(32, 0x5b)), token, P)).toBe(false);
    expect(proposalKey(Buffer.alloc(32, 0x5a)).equals(Buffer.alloc(32, 0x5a))).toBe(false);
    expect(proposalKey(Buffer.alloc(32, 0x5a))).toHaveLength(32);
    // The same args in another key order hash the same: the hash is of canonical JSON.
    expect(argsHash({ body: 'See you at 9.', conversation_id: 12 })).toBe(P.args_hash);
    expect(canonicalArgs({ b: [{ y: 1, x: 2 }], a: null })).toBe('{"a":null,"b":[{"x":2,"y":1}]}');
  });

  it('a flipped bit fails in constant time', () => {
    const token = signProposal(KEY, P);
    const mac = token.split('.')[3] as string;
    const head = token.slice(0, token.length - mac.length);
    const bytes = Buffer.from(mac, 'base64url');
    for (const at of [0, 15, 31]) {
      const flipped = Buffer.from(bytes);
      flipped[at] = (flipped[at] as number) ^ 0x01;
      vi.mocked(crypto.timingSafeEqual).mockClear();
      expect(verifyProposal(KEY, head + flipped.toString('base64url'), P), `byte ${at}`).toBe(false);
      // One comparison of the whole token, on equal lengths, wherever the bit was.
      expect(vi.mocked(crypto.timingSafeEqual)).toHaveBeenCalledTimes(1);
      const [a, b] = vi.mocked(crypto.timingSafeEqual).mock.calls[0] as [Buffer, Buffer];
      expect(a.length).toBe(b.length);
    }
    // A token of the wrong length or shape is false and never throws.
    for (const bad of ['', 'p1', `${token}x`, token.slice(0, -1), 'p1.41.1794300000000.' + '!'.repeat(43), 'x'.repeat(10_000), 'p1.41.1794300000000.é'.padEnd(token.length, 'a')]) {
      expect(verifyProposal(KEY, bad, P), JSON.stringify(bad.slice(0, 30))).toBe(false);
    }
    for (const notAString of [null, undefined, 41, {}, ['p1']]) expect(verifyProposal(KEY, notAString as unknown as string, P)).toBe(false);
  });
});
