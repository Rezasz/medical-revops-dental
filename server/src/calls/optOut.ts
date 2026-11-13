// A spoken "stop calling" (FD-64, spec §6.10): the caller asks for no more calls. Pure: the folded text, phrases on word
// boundaries, English and Spanish. It stops calls only; an SMS STOP stops texts (and dials, the gate's rule 4).

import { foldText } from '../assistant/guardrails/fold.js';

const ENGLISH: readonly RegExp[] = [
  /\bstop calling\b/,
  /\b(?:don'?t|do not) call me\b/,
  /\bno more calls\b/,
  /\b(?:take|remove) me (?:off|from) (?:your|the) (?:call(?:ing)? )?list\b/,
];
const SPANISH: readonly RegExp[] = [/\bno me llamen?\b/, /\bdejen? de llamarme\b/, /\bno mas llamadas\b/, /\bquiteme de (?:su|la) lista\b/];

/** The opt-out's language, for the confirmation; null when the text is no opt-out. */
export function spokenOptOutLanguage(text: string): 'en' | 'es' | null {
  const folded = foldText(text);
  if (SPANISH.some((p) => p.test(folded))) return 'es';
  if (ENGLISH.some((p) => p.test(folded))) return 'en';
  return null;
}

export function isSpokenOptOut(text: string): boolean {
  return spokenOptOutLanguage(text) !== null;
}
