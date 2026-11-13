// The lines a call speaks on its own (FD-64, spec §6.10): the close of a call after a turn, the outbound call's
// voicemail line and the spoken opt-out's confirmation. Each goes through the gate as a reply into the live call,
// author `system`, and each passes detectOutbound (texts.test.ts). Pure: no model, no store.

import type { Lang } from '../assistant/guardrails/detect.js';
import { fillTemplate } from '../lib/template.js';

export type CallLineKey = 'closed' | 'goodbye' | 'goodbye_outbound' | 'transfer' | 'callback' | 'voicemail' | 'voicemail_unnamed' | 'opt_out';

export const CALL_LINES: Readonly<Record<CallLineKey, Readonly<Record<Lang, string>>>> = {
  // CLOSED_LINE: an urgent or a person request while the practice is closed.
  closed: {
    en: "We're closed right now, so the team will call you back when we open. Goodbye.",
    es: 'Ahora mismo estamos cerrados, así que el equipo le devolverá la llamada cuando abramos. Adiós.',
  },
  // GOODBYE: a hand-off that pauses the assistant, a blocked, failed, drafted or opted-out turn.
  goodbye: {
    en: 'Thanks for calling {practice_name}. Goodbye.',
    es: 'Gracias por llamar a {practice_name}. Adiós.',
  },
  // The practice placed the call (decision 5).
  goodbye_outbound: {
    en: 'Thanks for your time. Goodbye.',
    es: 'Gracias por su tiempo. Adiós.',
  },
  // The transfer line, before an inbound call goes to the front desk.
  transfer: {
    en: "One moment — I'm transferring you to our front desk.",
    es: 'Un momento — le transfiero a nuestra recepción.',
  },
  // CALLBACK_LINE: an outbound call is never forwarded (decision 5).
  callback: {
    en: '{human_name} will call you back as soon as possible. Goodbye.',
    es: '{human_name} le devolverá la llamada lo antes posible. Adiós.',
  },
  // A machine answered an outbound call: nothing about visits or care.
  voicemail: {
    en: 'Hi, this is the virtual assistant at {practice_name} with a message for {first_name}. Please call us back at {practice_phone}. Thank you.',
    es: 'Hola, le habla el asistente virtual de {practice_name} con un mensaje para {first_name}. Por favor, llámenos al {practice_phone}. Gracias.',
  },
  // The same with no patient linked to the number: no name at all.
  voicemail_unnamed: {
    en: 'Hi, this is the virtual assistant at {practice_name} with a message. Please call us back at {practice_phone}. Thank you.',
    es: 'Hola, le habla el asistente virtual de {practice_name} con un mensaje. Por favor, llámenos al {practice_phone}. Gracias.',
  },
  // A spoken "stop calling".
  opt_out: {
    en: "Got it — we won't call this number again. You can still call us any time. Goodbye.",
    es: 'Entendido — no volveremos a llamar a este número. Puede llamarnos cuando quiera. Adiós.',
  },
};

// Used only when no human contact is set yet, as FD-27's fixed messages do.
const NO_NAME: Record<Lang, string> = { en: 'Our team', es: 'Nuestro equipo' };

export interface CallLineVars {
  humanName: string;
  practiceName: string;
  /** as a caller hears it, e.g. (602) 555-0100 */
  practicePhone?: string;
  firstName?: string | null;
}

export function callLine(key: CallLineKey, lang: Lang, v: CallLineVars): string {
  const unnamed = key === 'voicemail' && !v.firstName?.trim();
  const text = CALL_LINES[unnamed ? 'voicemail_unnamed' : key][lang];
  return fillTemplate(text, {
    human_name: v.humanName.trim() || NO_NAME[lang],
    practice_name: v.practiceName,
    practice_phone: v.practicePhone ?? '',
    first_name: v.firstName?.trim() ?? '',
  });
}
