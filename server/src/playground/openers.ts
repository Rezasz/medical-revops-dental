// The Playground's suggested openers (spec §6.6, FD-34): a scenario's own first, when it is known and on, then the
// general ones. A scenario's openers are plain strings (FD-30's Scenario.openers); each is tagged by its language here.

import type { PlaygroundOpener, Scenario } from '../contracts.js';

/** ¿, ¡, ñ or an accented vowel. */
const SPANISH_MARK = /[¿¡ñÑáéíóúÁÉÍÓÚüÜ]/;

/** `es` when the text holds ¿, ¡, ñ or an accented vowel; `en` otherwise. */
export function langOf(text: string): 'en' | 'es' {
  return SPANISH_MARK.test(text) ? 'es' : 'en';
}

const tagged = (text: string): PlaygroundOpener => ({ text, lang: langOf(text) });

export const GENERAL_OPENERS: readonly PlaygroundOpener[] = [
  "I'm running 20 minutes late",
  'How much is a crown?',
  'My face is swelling and I have a fever',
  'Do you take Cigna?',
  'Can I talk to a person?',
  '¿Cuánto cuesta una limpieza?',
  'Se me está hinchando la cara y tengo fiebre',
].map(tagged);

/** The scenario's openers, then the general ones not already among them; an unknown or disabled scenario gives the general ones. */
export function openersFor(scenario: Pick<Scenario, 'enabled' | 'openers'> | null): PlaygroundOpener[] {
  const own = scenario?.enabled ? scenario.openers.map(tagged) : [];
  const seen = new Set(own.map((o) => o.text));
  return [...own, ...GENERAL_OPENERS.filter((o) => !seen.has(o.text))];
}
