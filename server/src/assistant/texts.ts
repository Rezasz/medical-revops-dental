// The engine's own fixed texts (spec §6.6, FD-30's contract), English and Spanish, sent as written. FD-27's guardrail
// messages (guardrails/messages.ts) are the cards'; these are the turn's acknowledgements and confirmations.

import { fillTemplate } from '../lib/template.js';
import type { GuardrailId } from './guardrails/cards.js';
import type { Lang } from './guardrails/detect.js';

export type TextKey = 'draft_ack' | 'fallback_ack' | 'media_ack' | 'booked' | 'opt_out_elsewhere';

const TEXTS: Record<TextKey, Record<Lang, string>> = {
  draft_ack: {
    en: 'Thanks — a team member will check this and reply shortly.',
    es: 'Gracias — un miembro del equipo lo revisará y le responderá en breve.',
  },
  fallback_ack: {
    en: 'Thanks for your message — a team member will reply shortly.',
    es: 'Gracias por su mensaje — un miembro del equipo le responderá en breve.',
  },
  media_ack: {
    en:
      "Thanks — we can't open photos, files or voice notes here, so a team member will look at it and reply shortly. " +
      "If it's urgent, call {practice_phone}; in an emergency, call 911.",
    es:
      'Gracias — aquí no podemos abrir fotos, archivos ni notas de voz, así que un miembro del equipo lo revisará y le ' +
      'responderá en breve. Si es urgente, llame al {practice_phone}; en una emergencia, llame al 911.',
  },
  booked: {
    en: "You're booked for {label}.",
    es: 'Su cita quedó para {label}.',
  },
  // Staff-facing: the note a hand-off leaves when a patient on a channel with no opt-out list asks not to be contacted.
  opt_out_elsewhere: {
    en: 'Asked not to be contacted on {channel}.',
    es: 'Asked not to be contacted on {channel}.',
  },
};

/**
 * The private note each hand-off leaves for staff, by card or by reason. Never the patient's words or a detector's
 * match: the classifier's summary, when there is one, follows the card's note.
 */
export const HANDOFF_NOTES: Record<GuardrailId | 'emergency_off' | 'emergency_repeat' | 'language' | 'no_scenario' | 'blocked_reply' | 'reply_cap' | 'failed' | 'draft', string> = {
  emergency: 'Possible emergency: the patient was sent the 911 message. Please check on them now.',
  emergency_off: 'Possible emergency: the assistant is off in this conversation, so no message was sent to the patient. Please contact them now.',
  emergency_repeat: 'Possible emergency again: the 911 message went to the patient less than an hour ago, so it was not sent again. Please check on them now.',
  money: 'A money question: please follow up on prices or payment.',
  insurance: 'An insurance question.',
  clinical: 'A clinical question for the clinical team.',
  person_request: 'The patient asked for a person.',
  prescription: 'A prescription or medication question.',
  complaint: 'A complaint: please reach out personally.',
  privacy_public: 'A public reply that needs a person.',
  off_topic: 'An off-topic message.',
  language: "Wrote in a language the assistant does not answer in.",
  no_scenario: 'The assistant could not place this message.',
  blocked_reply: "The assistant's reply was held back by the outbound checks; the patient was told a team member will reply.",
  reply_cap: 'The assistant reached its reply limit in this conversation.',
  failed: 'The assistant could not answer (model error or timeout); the patient was told a team member will reply.',
  draft: 'A draft reply is waiting for approval.',
};

export function fixedText(key: TextKey, lang: Lang, vars: Record<string, string> = {}): string {
  // A Spanish label ends in "a. m." / "p. m.": the sentence's own full stop is then not doubled.
  return fillTemplate(TEXTS[key][lang], vars).replace(/\.\.$/u, '.');
}

/** "Sent 2 photos with no text; …": the media hand-off's note for staff, by kind. */
export function mediaNote(counts: { image: number; file: number; voice: number }): string {
  const part = (n: number, one: string, many: string): string | null => (n === 0 ? null : `${n} ${n === 1 ? one : many}`);
  const parts = [part(counts.image, 'photo', 'photos'), part(counts.file, 'file', 'files'), part(counts.voice, 'voice note', 'voice notes')].filter(
    (p): p is string => p !== null,
  );
  const list = parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Sent ${list} with no text; the assistant cannot open them.`;
}
