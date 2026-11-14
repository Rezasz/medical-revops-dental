// The survey's words (FD-84, spec §6.11) and the one reading of a patient's answer. No practice or staff name and no PHI
// in any of them: the question goes to a patient on a thread that already knows who is writing. The question ends with
// the STOP line the gate's channels expect. The English text is GSM-7 and fits one SMS segment (160 characters); the
// Spanish text holds "ó" and "á", which GSM-7 lacks, so a carrier sends it as UCS-2 in two segments (70, then 67 each).

import type { Db } from '../db/core.js';
import { getCrmPatient } from '../crm/read.js';

export type SurveyLang = 'en' | 'es';

export const SURVEY_TEXT: Record<SurveyLang, string> = {
  en: 'Thanks for contacting us. How did we do? Reply 1 (poor) to 5 (great). Reply STOP to opt out.',
  es: 'Gracias por escribirnos. ¿Cómo lo hicimos? Responda del 1 (mal) al 5 (excelente). Responda STOP para no recibir más.',
};

export const SURVEY_THANKS: Record<SurveyLang, string> = {
  en: 'Thank you for letting us know.',
  es: 'Gracias por decírnoslo.',
};

/** An email needs a subject; the practice's name is left out, as it is from the texts. */
export const SURVEY_SUBJECT: Record<SurveyLang, string> = {
  en: 'How did we do?',
  es: '¿Cómo lo hicimos?',
};

/** Spanish when the linked patient's language is Spanish, English for everyone else, and for a thread with no patient. */
export function surveyLang(db: Db, patientId: string | null): SurveyLang {
  return patientId !== null && getCrmPatient(db, patientId)?.preferred_language === 'es' ? 'es' : 'en';
}

const STAR_WORDS = /\b(?:stars?|estrellas?)\b/gi;
// Around the digit: whitespace, punctuation, symbols and emoji (a star, a thumb, a keycap's marks), nothing else.
const FILLER = /^[\s\p{P}\p{S}\p{M}\p{Extended_Pictographic}‍️]*$/u;

/**
 * The score in a patient's whole message, or null. A message reads only when it holds exactly one digit, 1 to 5, and
 * around it nothing but filler and the words star, stars, estrella and estrellas. "5/5", "10", "five" and
 * "5 but the wait was long" are not scores: the turn goes on as any other message.
 */
export function readScore(text: string): 1 | 2 | 3 | 4 | 5 | null {
  const digits = text.match(/[0-9]/g);
  if (digits === null || digits.length !== 1) return null;
  const score = Number(digits[0]);
  if (score < 1 || score > 5) return null;
  const rest = text.replace(/[0-9]/, '').replace(STAR_WORDS, '');
  return FILLER.test(rest) ? (score as 1 | 2 | 3 | 4 | 5) : null;
}
