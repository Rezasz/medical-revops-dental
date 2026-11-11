import { describe, expect, it } from 'vitest';
import { claimsCompletion, mentionsMedia, pickFromOptions } from './complete.js';

const EN = [
  { slot_id: 's1', label: 'Tue, Nov 17 at 9:00 AM with Dr. Vale' },
  { slot_id: 's2', label: 'Tue, Nov 17 at 2:30 PM with Dr. Vale' },
  { slot_id: 's3', label: 'Thu, Nov 19 at 10:00 AM with Dr. Ruiz' },
];
const ES = [
  { slot_id: 'e1', label: 'mar 17 nov a las 9:00 a. m. con Dr. Vale' },
  { slot_id: 'e2', label: 'jue 19 nov a la 1:00 p. m. con Dr. Ruiz' },
];

describe('completion checks', () => {
  it('picks by number, ordinal, weekday or time, and refuses an ambiguous pick', () => {
    const picks: [string, string | null][] = [
      ['2', 's2'],
      ['Option 3 please', 's3'],
      ['#1', 's1'],
      ['the first one', 's1'],
      ['The second works', 's2'],
      ['last one', 's3'],
      ['Thursday', 's3'],
      ['thursday works for me', 's3'],
      ['Tuesday at 9', 's1'],
      ['tue at 2:30', 's2'],
      ['9:00', 's1'],
      ['2:30 pm', 's2'],
      ['10am', 's3'],
      ['@ 10', 's3'],
      ['Thursday at 10:00 AM, thanks!', 's3'],
      ['2, Tuesday at 2:30', 's2'],
      // ambiguous, contradictory, out of range, or a no
      ['Tuesday', null],
      ['1 or 2', null],
      ['2, Thursday', null],
      ['Tuesday at 10', null],
      ['5', null],
      ['Monday', null],
      ['not Tuesday', null],
      ["none of those, I can't", null],
      ['Tuesday or Thursday', null],
      ['', null],
      ['Is there anything next week?', null],
      ['ok', null],
      ['Thanks! Tuesday at 9 works. ' + 'x'.repeat(120), null],
    ];
    for (const [text, want] of picks) expect.soft(pickFromOptions(text, EN), text).toBe(want);
    expect.soft(pickFromOptions('el martes a las 9', ES), 'el martes a las 9').toBe('e1');
    expect.soft(pickFromOptions('La segunda', ES), 'La segunda').toBe('e2');
    expect.soft(pickFromOptions('el jueves', ES), 'el jueves').toBe('e2');
    expect.soft(pickFromOptions('a la 1', ES), 'a la 1').toBe('e2');
    expect.soft(pickFromOptions('ninguno', ES), 'ninguno').toBeNull();
    expect.soft(pickFromOptions('2', []), 'no options').toBeNull();
  });

  it('claims of completion in English and Spanish', () => {
    const claims = [
      "You're booked for Tue, Nov 17 at 9:00 AM.",
      'You are all set for Tuesday!',
      "Great — I've booked you in.",
      'I booked Tuesday at 9:00 AM for you.',
      'Your visit has been rescheduled to Thursday.',
      'Your appointment is confirmed.',
      "I've cancelled your cleaning.",
      "We've added you to the waitlist.",
      'Your records request has been submitted.',
      'Su cita está confirmada.',
      'Su cita quedó para el martes.',
      'Le agendé el martes a las 9.',
      'Ya está reservada su cita.',
      'Su cita ha sido cancelada.',
    ];
    const plain = [
      'Here are three times: Tue, Nov 17 at 9:00 AM, Tue, Nov 17 at 2:30 PM or Thu, Nov 19 at 10:00 AM. Which works?',
      'Would you like me to book Tuesday at 9:00 AM?',
      'I can move your visit to Thursday if you like.',
      'Your cleaning is scheduled for Tue, Nov 17 at 9:00 AM.',
      '¿Quiere que le reserve el martes a las 9:00 a. m.?',
      'Puedo cambiar su cita al jueves.',
    ];
    for (const text of claims) expect.soft(claimsCompletion(text), text).toBe(true);
    for (const text of plain) expect.soft(claimsCompletion(text), text).toBe(false);
    // E2's backstop words, in both languages.
    for (const text of ['Thanks for the photo, see you Tuesday at 9:00 AM', 'Su corona se ve bien en la foto', 'I listened to your voice note', 'Got the attachment']) {
      expect.soft(mentionsMedia(text), text).toBe(true);
    }
    for (const text of ['See you Tuesday at 9:00 AM', 'Su cita quedó para el martes']) expect.soft(mentionsMedia(text), text).toBe(false);
  });
});
