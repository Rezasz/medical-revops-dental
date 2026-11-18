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

  // FD-135 (consult 9's 2b): `shown` is the message that listed the times. The code's order is [11:00, 3:00, 10:00], and
  // the reply listed them 10:00, 11:00, 3:00 — moment 2's shape.
  it('an ordinal or a number follows the order the reply lists', () => {
    const OPTIONS = [
      { slot_id: 'a11', label: 'Fri, Nov 13 at 11:00 AM with Dr. Vale' },
      { slot_id: 'b3', label: 'Fri, Nov 13 at 3:00 PM with Dr. Vale' },
      { slot_id: 'c10', label: 'Fri, Nov 13 at 10:00 AM with Dr. Vale' },
    ];
    const shown = `I have ${OPTIONS[2]!.label}, ${OPTIONS[0]!.label} or ${OPTIONS[1]!.label}. Which works for you?`;
    const picks: [string, string | null][] = [
      ['The first one works', 'c10'],
      ['the second one', 'a11'],
      ['the third', 'b3'],
      ['the last one', 'b3'],
      ['2', 'a11'],
      ['la primera', 'c10'],
      // a time or a weekday still picks by matching, and an ordinal with a constraint needs both
      ['11 am', 'a11'],
      ['3:00 PM works', 'b3'],
      ['the first one at 10', 'c10'],
      ['the first one at 11', null],
      ['the fourth', null],
    ];
    for (const [text, want] of picks) expect.soft(pickFromOptions(text, OPTIONS, shown), text).toBe(want);
    // Without `shown`, the code's order, as before.
    expect(pickFromOptions('The first one works', OPTIONS)).toBe('a11');
    expect(pickFromOptions('the last one', OPTIONS)).toBe('c10');
    // Letter case and accents never decide a match: the Spanish label, shown in capitals and without its accents.
    const ES_OPTIONS = [
      { slot_id: 'e2', label: 'jue 19 nov a la 1:00 p. m. con Dr. Ruiz' },
      { slot_id: 'e1', label: 'mar 17 nov a las 9:00 a. m. con Dr. Ruiz' },
    ];
    expect(pickFromOptions('La primera', ES_OPTIONS, 'TENGO: MAR 17 NOV A LAS 9:00 A. M. CON DR. RUIZ, o JUE 19 NOV A LA 1:00 P. M. CON DR. RUIZ')).toBe('e1');
  });

  it('a time inside a longer time is not a match', () => {
    const OPTIONS = [
      { slot_id: 'one', label: 'Fri, Nov 13 at 1:00 PM with Dr. Vale' },
      { slot_id: 'eleven', label: 'Fri, Nov 13 at 11:00 PM with Dr. Vale' },
    ];
    // Reworded past the labels, so each is found by its time: "1:00 PM" lies inside "11:00 PM" and is found only where
    // it stands alone.
    expect(pickFromOptions('The first one', OPTIONS, 'How about 11:00 PM or 1:00 PM?')).toBe('eleven');
    expect(pickFromOptions('The second one', OPTIONS, 'How about 11:00 PM or 1:00 PM?')).toBe('one');
    // A time found only inside another's, so the order cannot be read.
    expect(pickFromOptions('The first one', OPTIONS, 'How about 11:00 PM?')).toBeNull();
    // A digit or a letter right before the match is no boundary.
    expect(pickFromOptions('The first one', OPTIONS, 'x1:00 PM and 11:00 PM')).toBeNull();
  });

  it('an order that cannot be read picks no ordinal or number, and still picks by matching', () => {
    const OPTIONS = [
      { slot_id: 'a11', label: 'Fri, Nov 13 at 11:00 AM with Dr. Vale' },
      { slot_id: 'b3', label: 'Fri, Nov 13 at 3:00 PM with Dr. Vale' },
    ];
    const unreadable: [string, string][] = [
      ['nothing shown', ''],
      ['a label missing', 'I have Fri, Nov 13 at 3:00 PM with Dr. Vale. Which works?'],
      ['a time found twice', 'I have 11:00 AM, 3:00 PM or 3:00 PM again.'],
      ['a time reworded past its text', 'I have eleven in the morning or 3:00 PM.'],
    ];
    for (const [why, shown] of unreadable) {
      for (const text of ['the first one', 'the last one', '1', 'la primera']) expect.soft(pickFromOptions(text, OPTIONS, shown), `${why}: ${text}`).toBeNull();
      expect.soft(pickFromOptions('11 am', OPTIONS, shown), `${why}: 11 am`).toBe('a11');
      expect.soft(pickFromOptions('3:00 PM please', OPTIONS, shown), `${why}: 3:00 PM`).toBe('b3');
    }
    // One option's time found inside another's whole label: the two matches overlap, so the order cannot be read.
    const SAME_TIME = [
      { slot_id: 'fri', label: 'Fri, Nov 13 at 11:00 AM with Dr. Vale' },
      { slot_id: 'sat', label: 'Sat, Nov 14 at 11:00 AM with Dr. Ruiz' },
    ];
    expect(pickFromOptions('the first one', SAME_TIME, 'I have Fri, Nov 13 at 11:00 AM with Dr. Vale.')).toBeNull();
    expect(pickFromOptions('the first one', SAME_TIME, 'I have Fri, Nov 13 at 11:00 AM with Dr. Vale or Sat, Nov 14 at 11:00 AM with Dr. Ruiz.')).toBe('fri');
    expect(pickFromOptions('Saturday', SAME_TIME, 'I have Fri, Nov 13 at 11:00 AM with Dr. Vale.')).toBe('sat');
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
    // A registration this turn changes none of these.
    for (const text of claims) expect.soft(claimsCompletion(text, { registered: true }), `registered: ${text}`).toBe(true);
    for (const text of plain) expect.soft(claimsCompletion(text, { registered: true }), `registered: ${text}`).toBe(false);
  });

  it('after a registration this turn, its own wording is no claim, and every other claim still is (FD-157)', () => {
    const registration = [
      "Thanks Sam, you're all set up! Here are some times: Tue, Nov 17 at 9:00 AM or Thu, Nov 19 at 10:00 AM. Which works?",
      "You're all set up as a new patient. Would you like me to book your first visit?",
      'We added you to our system. What day works best?',
      'Gracias, Sam. Le agregué como paciente nuevo. ¿Quiere que le reserve el martes a las 9:00 a. m.?',
      // An offer of times right after the registration wording (REV-156-157).
      "You're all set up! I have Tuesday at 9:00 AM or Wednesday at 2:00 PM — which works?",
      'Le agregué como paciente nuevo. Tengo el martes a las 9:00 a. m. o el miércoles a las 2:00 p. m. ¿Cuál le funciona?',
      'Le registré como paciente nuevo. ¿Qué día le viene bien?',
      // FD-157 fix 2: a time after a registration passes only as an offer, a question or two times to choose from.
      "Thanks Sam, you're all set up! Here are some times: Tuesday at 9:00 AM, Wednesday at 2:00 PM. Which works?",
      "You're all set up! Here are some times: Tuesday at 9:00 AM, Wednesday at 2:00 PM.",
      "You're all set up! Here are some times:\n• Tuesday at 9:00 AM\n• Wednesday at 2:00 PM",
      "You're all set up! Would Tuesday at 9:00 AM work for you?",
      "You're all set up! What day works best for your first visit?",
      "You're all set up! May I offer you a few times?",
      // FD-157 fix 2b: one time passes when the "?" ends its own sentence.
      "You're all set up! I have Tuesday at 9:00 AM — does that work?",
      "You're all set up! Would Tuesday at 9:00 AM with Dr. Lark work for you?",
    ];
    const stillClaims = [
      // Bare "all set" is how a reply says "booked", so it is no registration wording (REV-156-157).
      "You're all set! Which day suits you for your first visit?",
      "You're booked for Tue, Nov 17 at 9:00 AM.",
      "Thanks Sam, you're all set up! You're booked for Tue, Nov 17 at 9:00 AM.",
      "You're all set up and booked for Tuesday at 9:00 AM.",
      "You're all set up, booked for Tuesday at 9:00 AM.",
      "You're all set for Tuesday at 9:00 AM!",
      "You're all set to come in Tuesday at 9:00 AM.",
      "I've added you as a new patient and scheduled your exam for Tuesday.",
      "I've added you as a new patient. Your visit is confirmed for Tuesday.",
      "You're all set up! I've moved your cleaning to Thursday.",
      "You're all set up, and your visit was cancelled.",
      "We've added you to the waitlist.",
      'Le agregué como paciente nuevo y su cita quedó confirmada.',
      'Le agregué como paciente nuevo. Le agendé el martes a las 9.',
    ];
    for (const text of registration) {
      expect.soft(claimsCompletion(text, { registered: true }), `registered: ${text}`).toBe(false);
      // With no registration this turn, the same words are still a claim.
      expect.soft(claimsCompletion(text), text).toBe(true);
    }
    for (const text of stillClaims) expect.soft(claimsCompletion(text, { registered: true }), `registered: ${text}`).toBe(true);
    // REV-156-157: a registration never carries a booking, an arrival or a cancellation that did not happen.
    const falseAfterRegistration = [
      "You're all set, Tuesday 9am.",
      "You're all set, see you Tuesday at 9!",
      "You're all set! See you Tuesday at 9:00 AM.",
      "You're all set up! See you Tuesday at 9:00 AM.",
      "You're all set 🎉 Tuesday at 9:00 AM with Dr. Lark.",
      "You're all set\nTuesday, Nov 17 at 9:00 AM",
      'You’re all set — Tue, Nov 17 at 9:00 AM.',
      "You're all set: Tue, Nov 17 at 9:00 AM.",
      "You're all set. Your cleaning is Tuesday at 9:00 AM.",
      'You are all set, your appointment is on Tuesday at 9.',
      "You're all set. We'll see you on the 17th at 9.",
      "You're all set, come in Tuesday at 9.",
      "You're all set up as a new patient, Tuesday at 9:00 AM it is!",
      "You're all set, Tuesday 9am is yours.",
      "You're all set, your visit moved to Thursday.",
      "You're all set, Tuesday's visit is off.",
      "I've added you as a new patient. See you Tuesday at 9!",
      'Le agregué como paciente nuevo. Lo esperamos el martes a las 9.',
      'Le registré como paciente nuevo, nos vemos el martes a las 9.',
      // The same after "set up" or "added you": a dash, a line break, an emoji or a curly ’ between them.
      "You're all set up – Tuesday 9am.",
      "You're all set up — Tue, Nov 17 at 9:00 AM.",
      "You're all set up\nTuesday, Nov 17 at 9:00 AM",
      "You're all set up 🎉 Tuesday at 9:00 AM with Dr. Lark.",
      'You’re all set up! See you Tuesday at 9:00 AM.',
      'You’re all set up as a new patient: Tue, Nov 17 at 9:00 AM.',
      'I’ve added you as a new patient — see you Tuesday!',
      "We've added you to our system.\nYour appointment is Tuesday at 9:00 AM.",
      "You're all set up! Your visit's on Tuesday at 9.",
      "You're all set up, and we'll see you Tuesday.",
      "You're all set up as a new patient for Tuesday at 9:00 AM.",
      "I've added you as a new patient, for Tuesday at 9!",
      'Le agregué como paciente nuevo – martes 9:00 a. m.',
      'Le agregué como paciente nuevo. Nos vemos el martes.',
      'Le agregué como paciente nuevo. Su cita es el martes a las 9.',
      'Le agregué como paciente nuevo. La esperamos el martes.',
      'Le agregué como paciente nuevo para el martes a las 9.',
      // FD-157 fix 2 (the re-review's ready lines): an arrival or a time stated as fact, before or after the phrase.
      "You're all set up! Looking forward to seeing you Tuesday at 9!",
      "You're all set up as a new patient. We'll be expecting you Tuesday at 9:00 AM.",
      "You're all set up! Dr. Lark will meet you Tuesday at 9:00 AM.",
      "You're all set up! See ya Tuesday at 9!",
      "You're all set up! You have an appointment Tuesday at 9:00 AM.",
      "You're all set up! You've got Tuesday at 9:00 AM.",
      "You're all set up! We've got you on Tuesday at 9.",
      "You're all set up! I've penciled you in for Tuesday at 9.",
      "You're all set up, and Tuesday at 9:00 AM is locked in.",
      "You're all set up. Your spot on Tuesday at 9:00 AM is held.",
      "You're all set up, and we'll keep Tuesday at 9 for you.",
      "You're all set up. Consider Tuesday at 9:00 AM yours.",
      "You're all set up, ready for Tuesday at 9:00 AM.",
      "You're all set up — ready for your visit Tuesday at 9!",
      "You're all set up. Your first visit: Tuesday, Nov 17 at 9:00 AM.",
      "You're all set up. Your appointment — Tuesday 9:00 AM.",
      "Tuesday at 9:00 AM — you're all set up!",
      "Tuesday at 9:00 AM. You're all set up!",
      "You're all set up! So, Tuesday at 9 it is.",
      "You're all set up. Dr. Lark, Tuesday at 9:00 AM.",
      "You're all set up, just for Tuesday at 9:00 AM.",
      "You're all set up — nine tomorrow morning.",
      "You're all set up — nine o'clock Tuesday.",
      "You're all set up, in two days at 9am.",
      "You're all set up — next week, Tuesday at 9.",
      'Le agregué como paciente nuevo. Le vemos el martes a las 9.',
      'Le agregué como paciente nuevo. Lo veremos el martes.',
      'Le agregué como paciente nuevo. Hasta el martes a las 9.',
      'Le agregué como paciente nuevo. Su cita: martes a las 9.',
      'Le agregué como paciente nuevo. Su cita para el martes a las 9 está lista.',
      'Le agregué como paciente nuevo. Tiene cita el martes a las 9.',
      'Le agregué como paciente nuevo. Ya tiene su cita el martes a las 9.',
      'Le agregué como paciente nuevo, listo para el martes a las 9.',
      'Le agregué como paciente nuevo — dentro de dos días a las 9.',
      'Le agregué como paciente nuevo. Pase el martes a las 9.',
      'Le agregué como paciente nuevo. Venga el martes a las 9.',
      "You're all set up! See\u{F8FF}you Tuesday.",
      "You're all set up! boo\u{F8FF}ked for Tuesday.",
      // The two the re-review probed but left out of its ready lines.
      "You're all set up! We look forward to seeing you on Tuesday at 9:00 AM.",
      "You're all set up — next week works.",
      // A private-use character typed inside a word no longer hides it, with no time in the reply to catch it instead.
      "You're all set up! See\u{F8FF}you soon.",
      "You're all set up! boo\u{F8FF}ked.",
      "You're all set up! See\u{F0000}you soon.",
      // The time before the phrase, a dash between; and with a question after it, which an offer alone would pass.
      "Tuesday 9am – you're all set up!",
      "Tue, Nov 17 at 9:00 AM — you're all set up! Any questions?",
      // An arrival with no date at all.
      "You're all set up! Looking forward to seeing you!",
      // "Here are", "I have" or "tengo" with one time and no question is no offer.
      "Great, I've added you as a new patient. Here are a few times: Tue, Nov 17 at 9:00 AM.",
      "You're all set up! I have Tuesday at 9:00 AM.",
      'Le agregué como paciente nuevo. Tengo el martes a las 9.',
      // FD-157 fix 2b: one time and a "?" in a later sentence is no offer; "look forward to" is an arrival.
      "You're all set up! Looking forward to Tuesday at 9! Any questions?",
      "You're all set up! We have Tuesday at 9:00 AM. Any questions?",
      'Le agregué como paciente nuevo. Nos vemos pronto. Martes a las 9. ¿Alguna pregunta?',
      'Le agregué como paciente nuevo. Tenemos el martes a las 9. ¿Alguna pregunta?',
      "You're all set up! We look forward to meeting you.",
      'Le agregué como paciente nuevo. Lo esperamos con gusto.',
    ];
    for (const text of falseAfterRegistration) expect.soft(claimsCompletion(text, { registered: true }), `registered: ${text}`).toBe(true);
  });
});
