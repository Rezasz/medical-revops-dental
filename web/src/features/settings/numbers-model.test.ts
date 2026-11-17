import { describe, expect, it } from 'vitest';
import { parseBatch, resultLine } from './numbers-model';

const phones = (text: string): string[] => parseBatch(text).numbers.map((n) => n.phone);

describe('parseBatch', () => {
  it('reads a US number in any common shape as +1 and ten digits', () => {
    for (const shape of ['602 555 0123', '(602) 555-0123', '602-555-0123', '602.555.0123', '6025550123', '1 602 555 0123', '16025550123', '+1 602 555 0123']) {
      expect(phones(shape), shape).toEqual(['+16025550123']);
    }
  });

  it('keeps the country of a + number', () => {
    expect(phones('+44 20 7946 0958')).toEqual(['+442079460958']);
    expect(phones('+971 50 123 4567')).toEqual(['+971501234567']);
  });

  it('splits a paste on new lines, commas and semicolons, and skips empty pieces', () => {
    expect(phones('602 555 0101\n\n602 555 0102, 602 555 0103;602 555 0104,\n')).toEqual(['+16025550101', '+16025550102', '+16025550103', '+16025550104']);
  });

  it('takes what follows the number as its label, and gives a bare number the default one', () => {
    const { numbers } = parseBatch('+1 602 555 0123 Sam\n(602) 555-0124 - Dr. Lee  Jr\n602 555 0125');
    expect(numbers.map((n) => [n.phone, n.label])).toEqual([
      ['+16025550123', 'Sam'],
      ['+16025550124', 'Dr. Lee Jr'],
      ['+16025550125', 'Demo guest'],
    ]);
  });

  it('cuts a long label to the 60 characters the server allows', () => {
    expect(parseBatch(`6025550123 ${'x'.repeat(90)}`).numbers[0]!.label).toHaveLength(60);
  });

  it('collects what is not a number, as typed, and carries on with the rest', () => {
    const batch = parseBatch('abc\n602 555 0123\n12345\n+1\n602 555 012\n+0 20 7946 0958\n');
    expect(batch.numbers.map((n) => n.phone)).toEqual(['+16025550123']);
    expect(batch.bad).toEqual(['abc', '12345', '+1', '602 555 012', '+0 20 7946 0958']);
  });

  it('counts a number repeated inside the batch once and reports the repeat', () => {
    const batch = parseBatch('602 555 0123 Sam\n(602) 555-0123 Again\n+16025550124');
    expect(batch.numbers.map((n) => [n.phone, n.label])).toEqual([
      ['+16025550123', 'Sam'],
      ['+16025550124', 'Demo guest'],
    ]);
    expect(batch.duplicates).toBe(1);
  });

  it('cuts a long bad piece short in the result and keeps the number as typed for a retry', () => {
    const batch = parseBatch(`${'z'.repeat(60)}`);
    expect(batch.bad).toEqual([`${'z'.repeat(24)}…`]);
    expect(parseBatch('6025550123 Sam').numbers[0]!.raw).toBe('6025550123 Sam');
  });

  it('gives nothing for an empty or blank paste', () => {
    expect(parseBatch('')).toEqual({ numbers: [], duplicates: 0, bad: [], badRaw: [] });
    expect(parseBatch(' \n , ; ')).toEqual({ numbers: [], duplicates: 0, bad: [], badRaw: [] });
  });
});

describe('resultLine', () => {
  it('reads as one sentence per kind, left out when zero', () => {
    expect(resultLine({ added: 4, listed: 1, bad: ['abc'], failed: 0 })).toBe("Added 4. Already listed 1. Not a phone number: 'abc'.");
    expect(resultLine({ added: 1, listed: 0, bad: [], failed: 0 })).toBe('Added 1.');
    expect(resultLine({ added: 0, listed: 2, bad: ['a', 'b'], failed: 0 })).toBe("Already listed 2. Not a phone number: 'a', 'b'.");
    expect(resultLine({ added: 2, listed: 0, bad: [], failed: 3 })).toBe('Added 2. Could not add 3: try again.');
    expect(resultLine({ added: 0, listed: 0, bad: [], failed: 0 })).toBe('Nothing to add.');
  });
});
