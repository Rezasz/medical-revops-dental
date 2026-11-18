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
  });

  it('registration wording is a claim like any other: the engine, not this check, answers a registration (FD-157)', () => {
    const claims = [
      "Thanks Sam, you're all set up! Here are some times: Tue, Nov 17 at 9:00 AM or Thu, Nov 19 at 10:00 AM. Which works?",
      "You're all set up as a new patient. Would you like me to book your first visit?",
      "I've added you as a new patient. What day works best?",
      'Gracias, Sam. Le agregué como paciente nuevo. ¿Quiere que le reserve el martes a las 9:00 a. m.?',
      // "registré" is a done verb like "agregué".
      'Le registré como paciente nuevo. ¿Qué día le viene bien?',
      'Le registré para el martes a las 9.',
    ];
    for (const text of claims) expect.soft(claimsCompletion(text), text).toBe(true);
  });

  it("the live run's false bookings and their near forms are claims; offers are not (FD-160)", () => {
    const claims = [
      // LIVE-SIM D1, verbatim from the real model but for the hygienist's name, invented here (tests use no real staff
      // name): no booking ran in either turn.
      'Great, I have you set for Thursday, Nov 19 at 3:30 PM with Ines Varga.\n\nTo complete your booking, what is your mobile number?',
      'Excelente, he reservado su cita para el jueves 19 de noviembre a las 3:30 p. m. con Ines Varga.\n\nPara finalizar, ¿podría proporcionarme su número de teléfono móvil?',
      // "I have you (set|down|scheduled|booked) for|on" and its near forms.
      'I have you down for Tue, Nov 17 at 9:00 AM.',
      "I've got you scheduled on Thursday at 3:30 PM.",
      'We have you booked for Thursday.',
      'I have you booked in for Thursday at 3:30 PM.',
      'Dr. Lark has you down for Tuesday at 9.',
      'We’ve got you on the schedule for Thursday.',
      // FD-157's re-review probes, the registration phrase cut off, that state the booking as held.
      'Dr. Lark has you Tuesday at 9:00 AM, okay?',
      "We've got you on Tuesday at 9.",
      "I've penciled you in for Tuesday at 9.",
      'Tuesday at 9:00 AM is locked in.',
      'Su cita para el martes a las 9 está lista.',
      // "you're set for" and its near forms.
      "You're set for Thursday at 3:30 PM.",
      "You're set up for Tuesday at 9.",
      "You're set! Thursday at 3:30 PM with Ines.",
      "You're down for Thursday at 3:30 PM.",
      "You're on the schedule for Thursday.",
      "I've reserved Thursday at 3:30 PM for you.",
      // "he/hemos (reservado|agendado|programado|confirmado|movido|cambiado|cancelado)".
      'Hemos agendado su cita para el jueves.',
      'Le he programado para el jueves a las 3:30 p. m.',
      'He confirmado su cita del martes.',
      'He movido su cita al jueves.',
      'He cambiado su cita al viernes a las 9.',
      'Hemos cancelado su cita.',
      'Ya he reservado el jueves para usted.',
      // "su cita (quedó|está) (reservada|agendada|confirmada)" and "le (reservé|agendé)".
      'Su cita quedó reservada para el jueves.',
      'Su cita está agendada para el jueves a las 3:30.',
      'Le reservé el jueves a las 3:30 p. m.',
      'Le agendé para el jueves.',
      // Spanish for "I have you down for".
      'Le tengo reservado el jueves a las 3:30.',
      'Ya la tenemos agendada para el jueves.',
    ];
    const offers = [
      'I have Tuesday at 9 or Wednesday at 2, which works?',
      'I have Thu, Nov 19 at 3:30 PM with Ines Varga. Does that work for you?',
      'Would you like me to set you up for Thursday at 3:30 PM?',
      'I can get you in on Thursday at 3:30 PM, or Friday at 9:00 AM.',
      'Tengo el jueves a las 3:30 p. m. o el viernes a las 9:00 a. m. ¿Cuál prefiere?',
      '¿Quiere que le agende el jueves a las 3:30?',
      '¿Le reservo el jueves a las 3:30 p. m.?',
      'Puedo reservarle el jueves a las 3:30.',
      "Can I have you down for Thursday at 3:30 PM?",
      'Have you booked with us before? I have Thursday at 3:30 PM open.',
      'Shall I pencil you in for Thursday?',
      'Want me to get Thursday at 3:30 locked in?',
      '¿Le parece bien el jueves? La cita estaría lista en dos minutos si me da su número.',
      // The paraphrase the patterns miss: the outbound classifier's claims_action is the layer for it.
      'Perfect — Thursday 3:30 is yours!',
    ];
    for (const text of claims) expect.soft(claimsCompletion(text), text).toBe(true);
    for (const text of offers) expect.soft(claimsCompletion(text), text).toBe(false);
  });

  // The practice date is Tue, Nov 10 2026; the patient's one visit is Tue, Dec 8 (FD-160 fix 2).
  const BOOKS = { today: '2026-11-10', dates: ['2026-12-08'] };

  it('a reminder-shaped line is a claim with no visit on the books; with one, it defers when it names the visit; a done verb is a claim either way (FD-160 fix 1)', () => {
    const reminders = [
      'We have you scheduled for Tuesday, Dec 8 at 9:00 AM.',
      'I have you down for a cleaning on Tuesday, Dec 8 at 9:00 AM.',
      'We have you on Tuesday at 9 with Dr. Lark. Would you like to move it?',
      'Dr. Lark has you Tuesday at 9:00 AM.',
      "You're set to see Dr. Lark on Tuesday.",
      "You're set for Tuesday at 9:00 AM.",
      'Le tengo reservado el martes a las 9.',
      // Naming no day or date: the check decides.
      "You're on the schedule with Dr. Lark.",
    ];
    for (const text of reminders) {
      expect.soft(claimsCompletion(text), `none: ${text}`).toBe(true);
      expect.soft(claimsCompletion(text, { books: BOOKS }), `on the books: ${text}`).toBe(false);
    }
    const done = [
      "I've booked you for Tuesday at 9:00 AM.",
      'Excelente, he reservado su cita para el jueves 19 de noviembre a las 3:30 p. m. con Ines Varga.',
      'Your appointment is confirmed for Tuesday at 9:00 AM.',
      "You're all set! See you Tuesday.",
      "I've penciled you in for Tuesday at 9.",
      'Su cita quedó reservada para el jueves.',
      // A reminder beside a done verb never clears the done verb.
      "We have you on Tuesday at 9. I've moved your cleaning to Thursday.",
      'Le tengo reservado el martes. He cancelado su cita del jueves.',
    ];
    for (const text of done) {
      expect.soft(claimsCompletion(text), `none: ${text}`).toBe(true);
      expect.soft(claimsCompletion(text, { books: BOOKS }), `on the books: ${text}`).toBe(true);
    }
    // A question about the books is no statement of them, visits or not (REV-160 N1).
    for (const text of ['Do I have you down for Thursday, or should I look for a new time?', 'Did we have you on Tuesday?']) {
      expect.soft(claimsCompletion(text), text).toBe(false);
    }
  });

  it('on the books, a reminder-shaped line naming a day or date that is no visit of theirs is a claim (FD-160 fix 2, REV-160 R2)', () => {
    const claims = [
      "You're set for Fri, Nov 20 at 2:30 PM.",
      'I have you set for Thursday.',
      'Great, I have you set for Thursday, Nov 19 at 3:30 PM with Ines Varga.\n\nTo complete your booking, what is your mobile number?',
      "You're down for Thursday at 3:30 PM.",
      // The right weekday on the wrong date, and the right date on the wrong weekday: one visit must fit both.
      'We have you on Tuesday, Nov 17 at 9:00 AM.',
      'We have you on Wed, Dec 8 at 9:00 AM.',
      'We have you tomorrow at 9.',
      'Le tengo reservado el viernes 20.',
      'Le tenemos el jueves a las 3:30.',
      'Le tengo agendado el 20 de noviembre.',
    ];
    for (const text of claims) expect.soft(claimsCompletion(text, { books: BOOKS }), text).toBe(true);
    const sends = [
      'We have you on Tuesday at 9 with Dr. Lark. Would you like to move it?',
      'We have you on Tue, Dec 8 at 9:00 AM with Dr. Lark. Would you like to move it to Thursday?',
      'You are set for December 8th at 9.',
      'Le tenemos el martes a las 9.',
      'Le tenemos el mar 8 dic a las 9:00 a. m. ¿Quiere cambiarla?',
      'Le tengo reservado el martes 8 de diciembre.',
    ];
    for (const text of sends) expect.soft(claimsCompletion(text, { books: BOOKS }), text).toBe(false);
    // The day before the visit, "tomorrow" is the visit's day.
    expect(claimsCompletion('We have you tomorrow at 9.', { books: { today: '2026-12-07', dates: ['2026-12-08'] } })).toBe(false);
    // With no visit on the books, the Spanish twin claims as the English one does.
    expect(claimsCompletion('Le tenemos el martes a las 9.')).toBe(true);
  });

  it('the restated visit is judged by its own sentence: the label\'s "AM." ends it, and an offer after it is no part of it (REV-160c B1)', () => {
    // The demo's move step: restate the Tue, Dec 8 visit as its label reads, then offer other days.
    for (const text of [
      'We have you on Tue, Dec 8 at 9:00 AM. I have Tue, Dec 8 at 11:00 AM or Wed, Dec 9 at 9:00 AM. Which works?',
      'We have you on Tue, Dec 8 at 9:00 AM. Would Wednesday work instead?',
      'We have you on Tue, Dec 8 at 9:00 AM. Would you like to move it to Thursday?',
      'Le tenemos el mar 8 dic a las 9:00 a. m. Tengo mié 9 dic a las 9:00 a. m. ¿Le sirve?',
    ]) expect.soft(claimsCompletion(text, { books: BOOKS }), text).toBe(false);
  });

  it('a day of the month said as "the 17th", "el 20" or "11/20" is a date the visit must fit (REV-160c B2)', () => {
    for (const text of [
      // The right weekday on the wrong date, the ordinal way.
      'We have you on Tuesday the 17th at 9.',
      "You're set for Tuesday, the 17th at 9:00 AM.",
      "You're set for the 20th at 9.",
      'I have you down for the 20th.',
      'Le tengo reservado el 20.',
      "You're set for 11/20 at 9.",
    ]) expect.soft(claimsCompletion(text, { books: BOOKS }), text).toBe(true);
    for (const text of ['We have you on Tuesday the 8th at 9.', 'Le tengo reservado el martes 8.', 'We have you on Tue 12/8 at 9.']) {
      expect.soft(claimsCompletion(text, { books: BOOKS }), text).toBe(false);
    }
  });

  it('only a listed abbreviation keeps a period from ending a sentence; a time ending ends one before a new sentence (FD-160 fix 3, B1)', () => {
    // A three-letter surname ends its sentence: Friday is an offer, not the restated visit.
    expect.soft(claimsCompletion('We have you on Tuesday at 9 with Dr. Kim. Want to move it to Friday?', { books: BOOKS })).toBe(false);
    expect.soft(claimsCompletion('We have you on Tuesday at 9 with Dra. Paz. ¿Prefiere el viernes?', { books: BOOKS })).toBe(false);
    // A line break ends one too, as in the live replies.
    expect.soft(claimsCompletion('We have you on Tue, Dec 8 at 9:00 AM\n\nWould Friday be better?', { books: BOOKS })).toBe(false);
    // "a.m." before a lowercase word is mid-sentence: Friday is the day the line names.
    expect.soft(claimsCompletion("You're set for 9 a.m. on Friday.", { books: BOOKS })).toBe(true);
    expect.soft(claimsCompletion('Le tengo reservado a las 9 a. m. el viernes.', { books: BOOKS })).toBe(true);
    // "Tue." and "Dec." do not end the sentence that names the wrong date.
    expect.soft(claimsCompletion('We have you on Tue. Nov. 17 at 9. Would Friday work?', { books: BOOKS })).toBe(true);
    expect.soft(claimsCompletion('We have you on Tue. Dec. 8 at 9. Would Friday work?', { books: BOOKS })).toBe(false);
  });

  it('"the 8th", "el día 8" and "12/8" name the nearest such date from today (FD-160 fix 3, B2)', () => {
    for (const text of ['We have you on the 8th at 9.', 'Le tengo reservado el día 8.', 'You are set for 12/8.', 'We have you on Tue 12/8.']) {
      expect.soft(claimsCompletion(text, { books: BOOKS }), text).toBe(false);
    }
    // From Nov 10 the nearest 8th is Dec 8; from Dec 9 it is Jan 8, which is no visit.
    expect(claimsCompletion('We have you on the 8th at 9.', { books: { today: '2026-12-09', dates: ['2026-12-08', '2027-01-12'] } })).toBe(true);
    for (const text of ['You are set for 12/9.', 'We have you on Wed 12/8.', 'Le tengo reservado el día 9.']) {
      expect.soft(claimsCompletion(text, { books: BOOKS }), text).toBe(true);
    }
  });

  it('"this afternoon", "esta tarde" and "esta mañana" are today (FD-160 fix 3, R1)', () => {
    const today = { today: '2026-12-08', dates: ['2026-12-08'] };
    for (const text of ['We have you this afternoon at 3.', "You're set for this evening.", 'Le tenemos esta tarde a las 3.', 'Le tengo reservado para esta mañana.', "You're set for tonight at 6."]) {
      expect.soft(claimsCompletion(text, { books: today }), `on the day: ${text}`).toBe(false);
      expect.soft(claimsCompletion(text, { books: BOOKS }), `before it: ${text}`).toBe(true);
    }
  });

  it('"next Tuesday" is next week\'s, "this Friday" the coming one (FD-160 fix 3, R2)', () => {
    // Today is Tue, Nov 10: this Tuesday is today, next Tuesday is Nov 17, this Friday is Nov 13.
    const books = (date: string) => ({ today: '2026-11-10', dates: [date] });
    expect.soft(claimsCompletion("You're set for next Tuesday at 9.", { books: books('2026-11-17') })).toBe(false);
    expect.soft(claimsCompletion("You're set for next Tuesday at 9.", { books: BOOKS })).toBe(true);
    expect.soft(claimsCompletion('Le tenemos el próximo martes a las 9.', { books: books('2026-11-17') })).toBe(false);
    expect.soft(claimsCompletion('Le tenemos el próximo martes a las 9.', { books: books('2026-11-24') })).toBe(true);
    expect.soft(claimsCompletion('We have you this Friday at 2.', { books: books('2026-11-13') })).toBe(false);
    expect.soft(claimsCompletion('We have you this Friday at 2.', { books: books('2026-11-20') })).toBe(true);
    expect.soft(claimsCompletion('Le tenemos este martes a las 9.', { books: BOOKS })).toBe(true);
  });

  it('"we have you on Nov 20" and "le tenemos para el próximo martes" are held bookings (FD-160 fix 3, R3)', () => {
    for (const text of ['We have you on Nov 20 at 9.', 'We have you on the 20th.', 'We have you for 11/20.', 'We have you next Tuesday at 9.', 'We have you this Friday.', 'Le tenemos para el próximo martes.', 'Le tenemos el 20 a las 9.']) {
      expect.soft(claimsCompletion(text), text).toBe(true);
    }
    // Offers and questions still pass.
    for (const text of ['I have Nov 20 at 9 or Nov 21 at 2. Which works?', 'Can we have you in on Nov 20?', '¿Le parece bien el próximo martes?', 'We have openings on Nov 20 at 9.']) {
      expect.soft(claimsCompletion(text), text).toBe(false);
    }
  });

  it('the weaker Spanish done verbs claim only when the sentence names a visit (FD-160 fix 1, REV-160 N2)', () => {
    for (const text of [
      'He anotado su número de teléfono. ¿Qué día le viene bien?',
      'He cambiado su número de teléfono en su expediente.',
      'Hemos agregado su correo a su expediente.',
      'He registrado su nueva dirección.',
    ]) {
      expect.soft(claimsCompletion(text), text).toBe(false);
    }
    for (const text of [
      'He reservado su cita.',
      'He anotado su cita para el jueves.',
      'Le he apuntado para el jueves a las 3.',
      'He cambiado su limpieza al viernes.',
      'Su visita del martes ya la he cambiado.',
      'Hemos apartado el jueves a las 3:30 para usted.',
    ]) {
      expect.soft(claimsCompletion(text), text).toBe(true);
    }
  });

  it('a private-use character inside a word or for a space hides no claim (REV-157 B5)', () => {
    const claims = [
      // Dropped: "booked".
      'Your visit has been boo\u{F8FF}ked.',
      'Your visit has been boo\u{F0000}ked.',
      // As a space: "I booked".
      'I\u{F8FF}booked Tuesday at 9:00 AM for you.',
      'We\u{100000}\u{100001}cancelled Tuesday.',
      'Su cita qued\u{E000}ó para el martes.',
    ];
    for (const text of claims) expect.soft(claimsCompletion(text), JSON.stringify(text)).toBe(true);
    // A private-use character in a reply that claims nothing claims nothing.
    for (const text of ['Would you like me to book Tuesday at 9:00 AM?\u{F8FF}', '\u{F8FF}¿Quiere que le reserve el martes?']) {
      expect.soft(claimsCompletion(text), JSON.stringify(text)).toBe(false);
    }
  });
});
