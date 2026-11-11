import { describe, expect, it } from 'vitest';
import { fixedText, mediaNote } from './texts.js';

describe('fixed texts', () => {
  it('reads as the contract writes them, in English and Spanish', () => {
    expect(fixedText('draft_ack', 'en')).toBe('Thanks — a team member will check this and reply shortly.');
    expect(fixedText('fallback_ack', 'en')).toBe('Thanks for your message — a team member will reply shortly.');
    expect(fixedText('booked', 'en', { label: 'Tue, Nov 17 at 9:00 AM with Dr. Vale' })).toBe("You're booked for Tue, Nov 17 at 9:00 AM with Dr. Vale.");
    expect(fixedText('booked', 'es', { label: 'mar 17 nov a las 9:00 a. m.' })).toBe('Su cita quedó para mar 17 nov a las 9:00 a. m.');
    expect(fixedText('media_ack', 'en', { practice_phone: '(602) 555-0100' })).toBe(
      "Thanks — we can't open photos, files or voice notes here, so a team member will look at it and reply shortly. If it's urgent, call (602) 555-0100; in an emergency, call 911.",
    );
    for (const key of ['draft_ack', 'fallback_ack', 'media_ack'] as const) {
      expect(fixedText(key, 'es', { practice_phone: '(602) 555-0100' })).not.toBe(fixedText(key, 'en', { practice_phone: '(602) 555-0100' }));
    }
    expect(mediaNote({ image: 1, file: 0, voice: 0 })).toBe('Sent 1 photo with no text; the assistant cannot open them.');
    expect(mediaNote({ image: 2, file: 1, voice: 1 })).toBe('Sent 2 photos, 1 file and 1 voice note with no text; the assistant cannot open them.');
  });
});
