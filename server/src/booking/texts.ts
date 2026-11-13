// Online booking's fixed texts (FD-69), sent as written in the person's language. {when} and {label} are FD-29's
// whenLabel (the day and time, no provider). HOLD_CONFIRM goes through the gate as the system's text; the replies to a
// YES or a NO go out as the assistant's reply through FD-30; HELD is what hold_slot tells the model to say.

import { fillTemplate } from '../lib/template.js';

export const BOOKING_TEXT_KEYS = ['HOLD_CONFIRM', 'BOOKED', 'CHECKING', 'TAKEN', 'RELEASED', 'EXPIRED', 'HELD'] as const;
export type BookingTextKey = (typeof BOOKING_TEXT_KEYS)[number];
type Lang = 'en' | 'es';

const TEXTS: Record<BookingTextKey, Record<Lang, string>> = {
  HOLD_CONFIRM: {
    en: "{practice}: reply YES within 10 minutes to confirm your visit on {when}. If you didn't ask for this, ignore this text.",
    es: '{practice}: responda SÍ en 10 minutos para confirmar su cita del {when}. Si usted no la pidió, ignore este mensaje.',
  },
  BOOKED: {
    en: "You're booked: {label}. {practice}, {address}. Reply here if you need to change it.",
    es: 'Su cita quedó confirmada: {label}. {practice}, {address}. Responda aquí si necesita cambiarla.',
  },
  CHECKING: {
    en: 'Thanks — a team member will confirm your visit by text shortly.',
    es: 'Gracias — alguien de nuestro equipo confirmará su cita por mensaje en breve.',
  },
  TAKEN: {
    en: "Sorry — that time was just taken. Reply here and we'll find you another.",
    es: 'Lo sentimos — ese horario se acaba de ocupar. Responda aquí y le buscaremos otro.',
  },
  RELEASED: { en: "No problem — we've released that time.", es: 'Está bien — liberamos ese horario.' },
  EXPIRED: {
    en: "That hold has ended. Reply here and we'll find you a time, or book again on our website.",
    es: 'Esa reserva ya terminó. Responda aquí y le buscaremos un horario, o reserve de nuevo en nuestro sitio web.',
  },
  HELD: {
    en: "I've held {when} for 10 minutes. We've texted the number you gave — reply YES there to confirm.",
    es: 'Reservé {when} por 10 minutos. Enviamos un mensaje al número que nos dio — responda SÍ allí para confirmar.',
  },
};

export function bookingText(key: BookingTextKey, lang: Lang, vars: { practice?: string; when?: string; address?: string } = {}): string {
  return (
    fillTemplate(TEXTS[key][lang], { practice: vars.practice ?? '', when: vars.when ?? '', label: vars.when ?? '', address: vars.address ?? '' })
      // A Spanish label ends in "a. m." or "p. m.": the sentence's own full stop is not doubled.
      .replace(/ m\.\./g, ' m.')
  );
}

/** The practice's address as one line: "120 W Example Rd, Phoenix, AZ 85001". */
export const addressLine = (a: { line1: string; city: string; state: string; zip: string }): string => `${a.line1}, ${a.city}, ${a.state} ${a.zip}`;
