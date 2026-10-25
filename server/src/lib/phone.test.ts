import { describe, expect, it } from 'vitest';
import { anyPhone, normalisePhone, waLink } from './phone.js';

describe('normalisePhone', () => {
  it.each([
    ['0501234567', '+971501234567'],
    ['050 123 4567', '+971501234567'],
    ['050-123-4567', '+971501234567'],
    ['+971 50 123 4567', '+971501234567'],
    ['00971501234567', '+971501234567'],
    ['971501234567', '+971501234567'],
    ['501234567', '+971501234567'],
    ['04 345 6789', '+97143456789'],
  ])('reads UAE number %s as %s', (input, expected) => {
    expect(normalisePhone(input)).toBe(expected);
  });

  it.each([
    ['+44 7911 123456', '+447911123456'],
    ['0044 7911 123456', '+447911123456'],
    ['447911123456', '+447911123456'],
    ['+91 98765 43210', '+919876543210'],
    ['+7 912 345-67-89', '+79123456789'],
    ['+1 (415) 555-2671', '+14155552671'],
    ['+966 50 123 4567', '+966501234567'],
  ])('reads international number %s as %s', (input, expected) => {
    expect(normalisePhone(input)).toBe(expected);
  });

  it.each([[''], ['   '], ['abc'], ['123'], ['+971 12'], [null], [undefined]])('rejects %s', (input) => {
    expect(normalisePhone(input)).toBeNull();
  });

  it.each([
    ['009713669087', '+9713669087'],
    ['+971 366 9087', '+9713669087'],
    ['9713669087', '+9713669087'],
  ])('keeps number %s the phone library does not know as %s', (input, expected) => {
    expect(normalisePhone(input)).toBeNull();
    expect(anyPhone(input)).toBe(expected);
  });

  it('reads known numbers as normalisePhone does', () => {
    expect(anyPhone('00971523669087')).toBe('+971523669087');
    expect(anyPhone('050 123 4567')).toBe('+971501234567');
  });

  it.each([[''], ['abc'], ['123456'], ['0123456'], ['+0123456789'], ['+1234567890123456'], [null]])('anyPhone rejects %s', (input) => {
    expect(anyPhone(input)).toBeNull();
  });

  it('builds wa.me links from digits', () => {
    expect(waLink('+971501234567')).toBe('https://wa.me/971501234567');
  });
});
