import { describe, expect, it } from 'vitest';
import { clockTime, formatPhone, fullTime, money, practiceToday, shortDate, shortTime, voiceNote } from './format';

describe('voiceNote', () => {
  it('splits the tag from the transcript; a bare tag was not transcribed', () => {
    expect(voiceNote('[voice note] I want a villa in Dubai Hills')).toEqual({ transcript: 'I want a villa in Dubai Hills' });
    expect(voiceNote('[voice note] أريد شقة في مارينا')).toEqual({ transcript: 'أريد شقة في مارينا' });
    expect(voiceNote('[voice note]')).toEqual({ transcript: null });
  });

  it('leaves every other message alone', () => {
    expect(voiceNote('Hello')).toBeNull();
    expect(voiceNote('[image] this one')).toBeNull();
    expect(voiceNote('[voice note]s are great')).toBeNull();
    expect(voiceNote('I sent a [voice note] earlier')).toBeNull();
  });
});

describe('formats in Phoenix time', () => {
  it('formats in Phoenix time', () => {
    // 15:00Z is 08:00 in Phoenix (UTC−7, no daylight saving) on Tuesday 10 November 2026.
    const now = new Date('2026-11-10T15:00:00.000Z');
    expect(shortTime('2026-11-10T15:00:00.000Z', now)).toBe('08:00');
    expect(shortTime('2026-11-09T15:00:00.000Z', now)).toBe('Mon 08:00');
    expect(shortTime('2026-10-01T15:00:00.000Z', now)).toBe('1 Oct');
    expect(fullTime('2026-11-10T15:00:00.000Z')).toBe('10 Nov 2026, 08:00');
  });

  it('clockTime is the 12-hour Phoenix clock with a plain space', () => {
    expect(clockTime('2026-11-10T15:41:00.000Z')).toBe('8:41 AM');
    expect(clockTime('2026-11-10T22:00:00.000Z')).toBe('3:00 PM');
    // Midnight and noon, and the minute of the hour that carries a zero.
    expect(clockTime('2026-11-10T07:05:00.000Z')).toBe('12:05 AM');
    expect(clockTime('2026-11-10T19:00:00.000Z')).toBe('12:00 PM');
    // The space is U+0020: a narrow no-break space would not match what the tests and the design read.
    expect(clockTime('2026-11-10T15:41:00.000Z')).not.toMatch(/\u202f|\u00a0/);
    expect(clockTime('not a time')).toBe('');
  });

  it('practiceToday is the Phoenix calendar day', () => {
    expect(practiceToday(new Date('2026-11-10T06:59:00.000Z'))).toBe('2026-11-09');
    expect(practiceToday(new Date('2026-11-10T07:00:00.000Z'))).toBe('2026-11-10');
  });
});

describe('patient formats', () => {
  it('formatPhone formats US numbers and leaves others as given', () => {
    expect(formatPhone('+14805550182')).toBe('(480) 555-0182');
    expect(formatPhone('+971501234567')).toBe('+971501234567');
    // A +1 number that is not ten digits after it is not a US number.
    expect(formatPhone('+1480555018')).toBe('+1480555018');
    expect(formatPhone(null)).toBe('');
    expect(formatPhone(undefined)).toBe('');
    expect(formatPhone('')).toBe('');
  });

  it('shortDate adds the year only outside the current one', () => {
    expect(shortDate('2026-11-12', '2026-11-10')).toBe('Nov 12');
    expect(shortDate('2026-01-05', '2026-11-10')).toBe('Jan 5');
    expect(shortDate('2025-04-18', '2026-11-10')).toBe('Apr 18, 2025');
    expect(shortDate('2027-01-04', '2026-11-10')).toBe('Jan 4, 2027');
  });

  it('money formats cents as dollars', () => {
    expect(money(184000)).toBe('$1,840.00');
    expect(money(0)).toBe('$0.00');
    expect(money(5)).toBe('$0.05');
    expect(money(123456789)).toBe('$1,234,567.89');
  });
});
