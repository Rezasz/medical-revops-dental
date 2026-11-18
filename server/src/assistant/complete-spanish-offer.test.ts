// REV-160e F1 (non-blocking): a "le tenemos <day>" offer of two times joined by "y", or marked "disponible", or asked
// in the next sentence, is an offer, not a held booking, for a new patient.
import { expect, it } from 'vitest';
import { claimsCompletion } from './complete.js';
it('a "le tenemos" offer without " o " is no claim with no visits (REV-160e F1)', () => {
  for (const text of [
    'Le tenemos el martes a las 9 y el jueves a las 2. ¿Cuál prefiere?',
    'Le tenemos el martes a las 9 disponible.',
    'Le tenemos el martes a las 9. ¿Le sirve?',
  ]) expect.soft(claimsCompletion(text), text).toBe(false);
});
