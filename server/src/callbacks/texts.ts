// The callback texts (plan FD-32), sent as written. {a} and {b} are callbackLabels in the text's language; {human_name}
// works as in FD-27's fixed messages. A voice conversation (FD-64) hears the spoken form, which says "Say one" where a
// text says "Reply 1"; BOOKED, BOOKED_AGAIN and NONE read well aloud and have one form.

import { fillTemplate } from '../lib/template.js';

export const CALLBACK_TEXT_KEYS = ['OFFER_TWO', 'OFFER_ONE', 'BOOKED', 'BOOKED_AGAIN', 'TAKEN_TWO', 'TAKEN_ONE', 'NONE'] as const;
export type CallbackTextKey = (typeof CALLBACK_TEXT_KEYS)[number];
type Lang = 'en' | 'es';

const OFFER_EN = "I can't give prices or payment details by text, but {human_name} can call you to go over them.";
const OFFER_ES = 'No puedo dar precios ni detalles de pago por mensaje, pero {human_name} puede llamarle para revisarlos.';
const OFFER_VOICE_EN = "I can't give prices or payment details on this call, but {human_name} can call you back to go over them.";
const OFFER_VOICE_ES = 'No puedo dar precios ni detalles de pago por teléfono, pero {human_name} puede devolverle la llamada para revisarlos.';
const TAKEN_EN = 'Sorry — that time was just taken.';
const TAKEN_ES = 'Lo sentimos — ese horario se acaba de ocupar.';

const PICK_TWO: Record<Lang, string> = { en: 'Reply 1 for {a} or 2 for {b}.', es: 'Responda 1 para {a} o 2 para {b}.' };
const PICK_ONE: Record<Lang, string> = { en: 'Reply 1 for {a}.', es: 'Responda 1 para {a}.' };
const SAY_TWO: Record<Lang, string> = { en: 'Say one for {a}, or two for {b}.', es: 'Diga uno para {a}, o dos para {b}.' };
const SAY_ONE: Record<Lang, string> = { en: 'Say one for {a}.', es: 'Diga uno para {a}.' };

const BOOKED: Record<Lang, string> = {
  en: 'Thanks — {human_name} will call you {a} at this number.',
  es: 'Gracias — {human_name} le llamará {a} a este número.',
};
// A money question while a callback is already booked: its time again, and no new offer (FD-65).
const BOOKED_AGAIN: Record<Lang, string> = {
  en: '{human_name} will call you {a} at this number to go over it.',
  es: '{human_name} le llamará {a} a este número para revisarlo.',
};
const NONE: Record<Lang, string> = {
  en: 'Sorry — those times are no longer open. {human_name} will call you as soon as possible.',
  es: 'Lo sentimos — esos horarios ya no están disponibles. {human_name} le llamará lo antes posible.',
};

const TEXTS: Record<CallbackTextKey, Record<Lang, string>> = {
  OFFER_TWO: { en: `${OFFER_EN} ${PICK_TWO.en}`, es: `${OFFER_ES} ${PICK_TWO.es}` },
  OFFER_ONE: { en: `${OFFER_EN} ${PICK_ONE.en}`, es: `${OFFER_ES} ${PICK_ONE.es}` },
  BOOKED,
  BOOKED_AGAIN,
  TAKEN_TWO: { en: `${TAKEN_EN} ${PICK_TWO.en}`, es: `${TAKEN_ES} ${PICK_TWO.es}` },
  TAKEN_ONE: { en: `${TAKEN_EN} ${PICK_ONE.en}`, es: `${TAKEN_ES} ${PICK_ONE.es}` },
  NONE,
};

const VOICE: Record<CallbackTextKey, Record<Lang, string>> = {
  OFFER_TWO: { en: `${OFFER_VOICE_EN} ${SAY_TWO.en}`, es: `${OFFER_VOICE_ES} ${SAY_TWO.es}` },
  OFFER_ONE: { en: `${OFFER_VOICE_EN} ${SAY_ONE.en}`, es: `${OFFER_VOICE_ES} ${SAY_ONE.es}` },
  BOOKED,
  BOOKED_AGAIN,
  TAKEN_TWO: { en: `${TAKEN_EN} ${SAY_TWO.en}`, es: `${TAKEN_ES} ${SAY_TWO.es}` },
  TAKEN_ONE: { en: `${TAKEN_EN} ${SAY_ONE.en}`, es: `${TAKEN_ES} ${SAY_ONE.es}` },
  NONE,
};

// As FD-27's fixed messages: with no human contact set, the patient never reads "— will call you".
const NO_NAME: Record<Lang, string> = { en: 'our team', es: 'nuestro equipo' };

export function callbackText(key: CallbackTextKey, lang: Lang, vars: { humanName: string; a?: string; b?: string }, o: { voice: boolean }): string {
  const name = vars.humanName.trim();
  const text = fillTemplate((o.voice ? VOICE : TEXTS)[key][lang], { human_name: name || NO_NAME[lang], a: vars.a ?? '', b: vars.b ?? '' })
    // A Spanish label ends in "a. m." or "p. m.": the sentence's own full stop is not doubled.
    .replace(/ m\.\./g, ' m.');
  // NONE's second sentence starts with the name: the stand-in starts it with a capital.
  return name ? text : text.replace(`. ${NO_NAME[lang]}`, `. ${NO_NAME[lang].charAt(0).toUpperCase()}${NO_NAME[lang].slice(1)}`);
}
