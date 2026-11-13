import { describe, expect, it } from 'vitest';
import { whenLabel } from '../actions/slots.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { BOOKING_TEXT_KEYS, bookingText } from './texts.js';

// An invented practice and two times: one in the morning, one at one in the afternoon (Spanish says "a la una").
const PRACTICE = 'Saguaro Family Dental';
const ADDRESS = '120 W Example Rd, Phoenix, AZ 85001';
const MORNING = whenLabel({ date: '2026-11-17', start: '09:00' });
const ONE_ES = whenLabel({ date: '2026-11-19', start: '13:00' }, 'es');

describe('booking texts', () => {
  it('every text passes detectOutbound in both languages and leaves no placeholder behind', () => {
    for (const lang of ['en', 'es'] as const) {
      for (const key of BOOKING_TEXT_KEYS) {
        for (const when of [whenLabel({ date: '2026-11-17', start: '09:00' }, lang), whenLabel({ date: '2026-11-19', start: '13:00' }, lang)]) {
          const text = bookingText(key, lang, { practice: PRACTICE, when, address: ADDRESS });
          expect(detectOutbound(text, { humanName: DEFAULT_ASSISTANT_SETTINGS.human_name }), `${key} ${lang}`).toEqual([]);
          expect(text, `${key} ${lang}`).not.toMatch(/\{|\}|\.\.|\s{2}/);
        }
      }
    }
  });

  it('the words, as the spec gives them', () => {
    const v = { practice: PRACTICE, when: MORNING, address: ADDRESS };
    expect(bookingText('HOLD_CONFIRM', 'en', v)).toBe(
      "Saguaro Family Dental: reply YES within 10 minutes to confirm your visit on Tue, Nov 17 at 9:00 AM. If you didn't ask for this, ignore this text.",
    );
    expect(bookingText('BOOKED', 'en', v)).toBe(
      "You're booked: Tue, Nov 17 at 9:00 AM. Saguaro Family Dental, 120 W Example Rd, Phoenix, AZ 85001. Reply here if you need to change it.",
    );
    expect(bookingText('CHECKING', 'en', v)).toBe('Thanks — a team member will confirm your visit by text shortly.');
    expect(bookingText('TAKEN', 'en', v)).toBe("Sorry — that time was just taken. Reply here and we'll find you another.");
    expect(bookingText('RELEASED', 'en', v)).toBe("No problem — we've released that time.");
    expect(bookingText('EXPIRED', 'en', v)).toBe("That hold has ended. Reply here and we'll find you a time, or book again on our website.");
    expect(bookingText('HELD', 'en', v)).toBe("I've held Tue, Nov 17 at 9:00 AM for 10 minutes. We've texted the number you gave — reply YES there to confirm.");

    // Spanish, with a label ending in "p. m.": one full stop, never two.
    const es = { practice: PRACTICE, when: ONE_ES, address: ADDRESS };
    expect(bookingText('HOLD_CONFIRM', 'es', es)).toBe(
      'Saguaro Family Dental: responda SÍ en 10 minutos para confirmar su cita del jue 19 nov a la 1:00 p. m. Si usted no la pidió, ignore este mensaje.',
    );
    expect(bookingText('BOOKED', 'es', es)).toBe(
      'Su cita quedó confirmada: jue 19 nov a la 1:00 p. m. Saguaro Family Dental, 120 W Example Rd, Phoenix, AZ 85001. Responda aquí si necesita cambiarla.',
    );
    expect(bookingText('CHECKING', 'es', es)).toBe('Gracias — alguien de nuestro equipo confirmará su cita por mensaje en breve.');
    expect(bookingText('TAKEN', 'es', es)).toBe('Lo sentimos — ese horario se acaba de ocupar. Responda aquí y le buscaremos otro.');
    expect(bookingText('RELEASED', 'es', es)).toBe('Está bien — liberamos ese horario.');
    expect(bookingText('EXPIRED', 'es', es)).toBe('Esa reserva ya terminó. Responda aquí y le buscaremos un horario, o reserve de nuevo en nuestro sitio web.');
    expect(bookingText('HELD', 'es', es)).toBe('Reservé jue 19 nov a la 1:00 p. m. por 10 minutos. Enviamos un mensaje al número que nos dio — responda SÍ allí para confirmar.');
  });
});
