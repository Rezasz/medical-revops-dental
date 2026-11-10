import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { actionErrorOf, slotIdempotencyKey } from './pms.js';

describe('practice-system actions', () => {
  it('connector codes map to action codes, and no connector is unavailable', () => {
    expect(
      Object.fromEntries((['unavailable', 'timeout', 'blocked', 'bad_output', 'not_found', 'invalid_args', 'conflict', 'not_allowed', 'no_pms'] as const).map((c) => [c, actionErrorOf(c)])),
    ).toEqual({
      unavailable: 'unavailable',
      timeout: 'unavailable',
      blocked: 'unavailable',
      bad_output: 'unavailable',
      not_found: 'not_found',
      invalid_args: 'invalid',
      conflict: 'conflict',
      not_allowed: 'not_allowed',
      no_pms: 'unavailable',
    });
  });

  it("a slot's idempotency key names the operation, then the first 32 hex of the id's SHA-256", () => {
    const id = 'eyJ2IjoxfQ.c2lnbmF0dXJl';
    const hash = createHash('sha256').update(id).digest('hex').slice(0, 32);
    const book = slotIdempotencyKey(id, 'book');
    expect(book).toBe(`slot:book:${hash}`);
    expect(slotIdempotencyKey(id, { move: 'appt_0042' })).toBe(`slot:move:appt_0042:${hash}`);
    expect(slotIdempotencyKey(id, { move: 'appt_0043' })).not.toBe(slotIdempotencyKey(id, { move: 'appt_0042' }));
    expect(slotIdempotencyKey(`${id}x`, 'book')).not.toBe(book);
  });
});
