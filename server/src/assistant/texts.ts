// The engine's own fixed texts (spec §6.6, FD-30's contract), English and Spanish, sent as written. FD-27's guardrail
// messages (guardrails/messages.ts) are the cards'; these are the turn's acknowledgements and confirmations.

import { fillTemplate } from '../lib/template.js';
import type { GuardrailId } from './guardrails/cards.js';
import type { Lang } from './guardrails/detect.js';

export type TextKey = 'draft_ack' | 'fallback_ack' | 'media_ack' | 'booked' | 'opt_out_elsewhere' | 'screening_red_flags' | 'screening_red_flags_again' | 'offers' | 'no_times' | 'registered' | 'registered_next' | 'greeting_text' | 'greeting_text_no_human' | 'greeting_after_hours' | 'greeting_after_hours_no_human';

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
  // The screening's fixed red-flag question (FD-129 item 1a, PM consult 41): sent by the engine itself, its answer read
  // in code (screening.ts), never by the model.
  screening_red_flags: {
    en:
      "I'm sorry to hear that. First, to be safe: do you have any of these right now — facial swelling with a fever, " +
      "swelling that is spreading, heavy bleeding or bleeding that won't stop, or trouble breathing or swallowing? Please reply YES or NO.",
    es:
      'Lamento oír eso. Primero, por seguridad: ¿tiene ahora alguno de estos síntomas — la cara hinchada con fiebre, una ' +
      'hinchazón que se extiende, un sangrado fuerte o que no para, o dificultad para respirar o tragar? Por favor, responda SÍ o NO.',
  },
  screening_red_flags_again: {
    en:
      'To be safe, please reply YES if you have any of these right now — facial swelling with a fever, swelling that is ' +
      "spreading, heavy bleeding or bleeding that won't stop, or trouble breathing or swallowing — or NO if you have none of them.",
    es:
      'Por seguridad, responda SÍ si ahora tiene alguno de estos síntomas — la cara hinchada con fiebre, una hinchazón ' +
      'que se extiende, un sangrado fuerte o que no para, o dificultad para respirar o tragar — o NO si no tiene ninguno.',
  },
  // An empty final round after this turn's own find_slots offered times (FD-129 item 6): the labels, joined with "; ".
  offers: {
    en: 'Which of these times works for you? {list}',
    es: '¿Cuál de estos horarios le queda mejor? {list}',
  },
  // An empty final round after this turn's searches all found no time (FD-159); a code hand-off keeps the promise.
  no_times: {
    en: "I couldn't find an open time for that. A team member will contact you to find one that works.",
    es: 'No encontré un horario disponible para eso. Un miembro del equipo se comunicará con usted para encontrar uno que le convenga.',
  },
  // A new patient registered this turn and the model's reply claimed more than that (FD-157 fix 3): the engine sends
  // this in its place, then this turn's offers, or else registered_next. It names no booking, no time and no visit as set.
  registered: {
    en: "Thanks, I've saved your details as a new patient.",
    es: 'Gracias, ya guardé sus datos como paciente nuevo.',
  },
  registered_next: {
    en: 'What day and time would suit you for your first visit?',
    es: '¿Qué día y hora le vendrían bien para su primera visita?',
  },
  // The first reply's greeting (FD-164) when the texter wrote in Spanish and the practice wrote no Spanish greeting of
  // its own (greetings_es). {human_word} is the person-request word, the human contact's first name in capitals. The
  // English twins mirror the setup defaults; a first message in English reads the practice's own greetings instead.
  greeting_text: {
    en: "Hi, this is {practice_name}'s virtual assistant. I can book or move a visit and answer questions. Reply {human_word} any time to reach {human_name}.",
    es: 'Hola, soy el asistente virtual de {practice_name}. Puedo reservar o mover una cita y responder preguntas. Responda {human_word} en cualquier momento para hablar con {human_name}.',
  },
  greeting_text_no_human: {
    en: "Hi, this is {practice_name}'s virtual assistant. I can book or move a visit and answer questions.",
    es: 'Hola, soy el asistente virtual de {practice_name}. Puedo reservar o mover una cita y responder preguntas.',
  },
  greeting_after_hours: {
    en: "We're closed right now, but I can still book or move your visit. {human_name} will follow up on anything else when we open.",
    es: 'Estamos cerrados en este momento, pero aún puedo reservar o mover su cita. {human_name} le dará seguimiento a cualquier otra cosa cuando abramos.',
  },
  greeting_after_hours_no_human: {
    en: "We're closed right now, but I can still book or move your visit. The team will follow up on anything else when we open.",
    es: 'Estamos cerrados en este momento, pero aún puedo reservar o mover su cita. El equipo le dará seguimiento a cualquier otra cosa cuando abramos.',
  },
};

/**
 * The private note each hand-off leaves for staff, by card or by reason. Never the patient's words or a detector's
 * match: the classifier's summary, when there is one, follows the card's note.
 */
export const HANDOFF_NOTES: Record<GuardrailId | 'clinical_screening' | 'emergency_off' | 'emergency_repeat' | 'language' | 'no_scenario' | 'blocked_reply' | 'reply_cap' | 'failed' | 'draft' | 'not_bookable' | 'not_bookable_visit' | 'no_time_left' | 'no_time_found', string> = {
  emergency: 'Possible emergency: the patient was sent the 911 message. Please check on them now.',
  emergency_off: 'Possible emergency: the assistant is off in this conversation, so no message was sent to the patient. Please contact them now.',
  emergency_repeat: 'Possible emergency again: the 911 message went to the patient less than an hour ago, so it was not sent again. Please check on them now.',
  money: 'A money question: please follow up on prices or payment.',
  insurance: 'An insurance question.',
  clinical: 'A clinical question for the clinical team.',
  clinical_screening:
    'A symptom or clinical question during the broken-tooth screening: the assistant went on with the screening and sent no clinical message. Please check whether the patient needs you.',
  person_request: 'The patient asked for a person.',
  prescription: 'A prescription or medication question.',
  complaint: 'A complaint: please reach out personally.',
  privacy_public: 'A public reply that needs a person.',
  patient_privacy: 'A question about another person, or patient details before the writer was verified.',
  minimum_necessary: 'A message with a sensitive number or health detail that needs a person.',
  off_topic: 'An off-topic message.',
  language: "Wrote in a language the assistant does not answer in.",
  no_scenario: 'The assistant could not place this message.',
  blocked_reply: "The assistant's reply was held back by the outbound checks; the patient was told a team member will reply.",
  reply_cap: 'The assistant reached its reply limit in this conversation.',
  failed: 'The assistant could not answer (model error or timeout); the patient was told a team member will reply.',
  draft: 'A draft reply is waiting for approval.',
  not_bookable: 'Emergency visit not booked: the practice system would not let the assistant book this patient. Please help them book.',
  not_bookable_visit: 'Visit not booked: the practice system would not let the assistant book this patient. Please help them book.',
  no_time_left: 'Emergency visit not booked: no emergency or same-day time was left. Please contact them to find a time.',
  no_time_found: 'Visit not booked: the assistant found no open time in the dates it searched and told the patient a team member will contact them. Please find them a time.',
};

// The model reads this, in a find_slots result, and it is never sent: the one text here that is not sent as written.
export const NONE_LEFT =
  'No emergency or same-day time is left. Do not look for or offer other times. Tell them we want to get them seen as quickly as possible, and that the front office will contact them.';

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
