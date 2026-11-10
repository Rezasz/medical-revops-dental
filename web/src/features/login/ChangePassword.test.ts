import { describe, expect, it } from 'vitest';
import { newPasswordError } from './ChangePassword';

const TOO_LONG = 'Too long: use at most 72 bytes, about 72 plain letters and fewer with accents or emoji.';

describe('newPasswordError', () => {
  it('says so before a round trip when a new password is too short or over 72 bytes', () => {
    expect(newPasswordError('')).toBeUndefined();
    expect(newPasswordError('q'.repeat(11))).toBe('Use at least 12 characters.');
    expect(newPasswordError('q'.repeat(12))).toBeUndefined();
    // bcrypt reads only the first 72 bytes, so the server refuses longer ones (too_long).
    expect(newPasswordError('q'.repeat(73))).toBe(TOO_LONG);
    expect(newPasswordError('€'.repeat(25))).toBe(TOO_LONG);
    expect(newPasswordError('q'.repeat(72))).toBeUndefined();
    expect(newPasswordError(`${'q'.repeat(69)}€`)).toBeUndefined();
  });
});
