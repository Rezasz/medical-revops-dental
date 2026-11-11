import { describe, expect, it } from 'vitest';
import { anyPhone, normalisePhone, readablePhone, waLink } from './phone.js';

describe('normalisePhone', () => {
  it.each([
    ['(602) 555-0142', '+16025550142'],
    ['602-555-0142', '+16025550142'],
    ['602.555.0142', '+16025550142'],
    ['6025550142', '+16025550142'],
    ['16025550142', '+16025550142'],
    ['+1 602 555 0142', '+16025550142'],
    ['+16025550142', '+16025550142'],
    ['001 602 555 0142', '+16025550142'],
    ['(480) 555-0199', '+14805550199'],
  ])('US formats give one E.164: %s as %s', (input, expected) => {
    expect(normalisePhone(input)).toBe(expected);
  });

  it.each([
    ['+971 50 123 4567', '+971501234567'],
    ['00971501234567', '+971501234567'],
    ['971501234567', '+971501234567'],
  ])('still reads a WhatsApp-style international number %s as %s', (input, expected) => {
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

  // Ten bare digits are a US number or nothing; a person typing digits must not silently become a foreign number.
  it.each([['4930123456'], ['3912345678'], ['4420794600']])('ten bare digits that are no US number are rejected: %s', (input) => {
    expect(normalisePhone(input)).toBeNull();
  });

  it('eleven or more bare digits keep the country-code reading', () => {
    expect(normalisePhone('4930123456789')).toBe('+4930123456789');
    expect(normalisePhone('447911123456')).toBe('+447911123456');
    expect(normalisePhone('16025550142')).toBe('+16025550142');
  });

  it.each([[''], ['   '], ['abc'], ['call me'], ['12345'], ['123'], ['+971 12'], ['0501234567'], [null], [undefined]])('junk is rejected: %s', (input) => {
    expect(normalisePhone(input)).toBeNull();
  });

  it.each([
    ['009713669087', '+9713669087'],
    ['+971 366 9087', '+9713669087'],
  ])('keeps number %s the phone library does not know as %s', (input, expected) => {
    expect(normalisePhone(input)).toBeNull();
    expect(anyPhone(input)).toBe(expected);
  });

  it('a bare ten-digit number is a US number first: 971 is an Oregon area code', () => {
    expect(normalisePhone('9713669087')).toBe('+19713669087');
  });

  it('anyPhone does not turn ten bare digits that are no US number into a foreign one', () => {
    expect(anyPhone('4930123456')).toBeNull();
    expect(anyPhone('+49 30 123456')).toBe('+4930123456');
  });

  it('reads known numbers as normalisePhone does', () => {
    expect(anyPhone('00971523669087')).toBe('+971523669087');
    expect(anyPhone('(602) 555-0142')).toBe('+16025550142');
  });

  it.each([[''], ['abc'], ['123456'], ['0123456'], ['+0123456789'], ['+1234567890123456'], [null]])('anyPhone rejects %s', (input) => {
    expect(anyPhone(input)).toBeNull();
  });

  it('builds wa.me links from digits', () => {
    expect(waLink('+16025550142')).toBe('https://wa.me/16025550142');
  });
});

describe('readablePhone', () => {
  it('writes a US number as a patient reads it', () => {
    expect(readablePhone('+16025550100')).toBe('(602) 555-0100');
    expect(readablePhone('+14805550142')).toBe('(480) 555-0142');
  });

  it('writes a number abroad in international format', () => {
    expect(readablePhone('+442079460958')).toBe('+44 20 7946 0958');
    expect(readablePhone('+971501234567')).toBe('+971 50 123 4567');
  });

  it('gives back what does not parse', () => {
    expect(readablePhone('')).toBe('');
    expect(readablePhone('front desk')).toBe('front desk');
    expect(readablePhone('555-0100')).toBe('555-0100');
  });
});
