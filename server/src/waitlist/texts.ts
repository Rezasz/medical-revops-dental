// The cancellation fill's texts (plan FD-31), sent as written. {label} is FD-29's slotLabel in the text's language.

import { fillTemplate } from '../lib/template.js';

export const FILL_TEXT_KEYS = ['OFFER', 'BOOKED', 'TAKEN', 'EXPIRED', 'DECLINED', 'CONFIRMING'] as const;
export type FillTextKey = (typeof FILL_TEXT_KEYS)[number];
type Lang = 'en' | 'es';

const TEXTS: Record<FillTextKey, Record<Lang, string>> = {
  OFFER: {
    en: 'An earlier time opened: {label}. Reply YES to take it.',
    es: 'Se abrió un horario más pronto: {label}. Responda SÍ para tomarlo.',
  },
  BOOKED: { en: "You're booked for {label}.", es: 'Su cita quedó para {label}.' },
  TAKEN: {
    en: "Thanks — that time was just taken. You're still on our list, and we'll text you when another opens.",
    es: 'Gracias — ese horario se acaba de ocupar. Sigue en nuestra lista y le avisaremos cuando se abra otro.',
  },
  EXPIRED: { en: "Sorry, that offer has expired. You're still on our list.", es: 'Lo sentimos, esa oferta ya venció. Sigue en nuestra lista.' },
  DECLINED: { en: "No problem — you're still on our list.", es: 'Está bien — sigue en nuestra lista.' },
  CONFIRMING: {
    en: 'Thanks — a team member will confirm that time shortly.',
    es: 'Gracias — alguien de nuestro equipo confirmará ese horario en breve.',
  },
};

export function fillText(key: FillTextKey, lang: Lang, vars: { label?: string } = {}): string {
  return (
    fillTemplate(TEXTS[key][lang], { label: vars.label ?? '' })
      // A Spanish label ends in "a. m." or "p. m.": the sentence's own full stop is not doubled.
      .replace(/ m\.\./g, ' m.')
  );
}
