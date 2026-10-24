import { describe, expect, it } from 'vitest';
import { voiceNote } from './format';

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
