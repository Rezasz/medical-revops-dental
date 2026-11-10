import { describe, expect, it } from 'vitest';
import { fullTime, practiceToday, shortTime, voiceNote } from './format';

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

  it('practiceToday is the Phoenix calendar day', () => {
    expect(practiceToday(new Date('2026-11-10T06:59:00.000Z'))).toBe('2026-11-09');
    expect(practiceToday(new Date('2026-11-10T07:00:00.000Z'))).toBe('2026-11-10');
  });
});
