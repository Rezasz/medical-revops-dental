import { describe, expect, it } from 'vitest';
import { GENERAL_OPENERS, langOf, openersFor } from './openers.js';

describe('playground openers', () => {
  it("a scenario's openers come first and are tagged by language; an unknown scenario gives the general ones", () => {
    expect(GENERAL_OPENERS).toEqual([
      { text: "I'm running 20 minutes late", lang: 'en' },
      { text: 'How much is a crown?', lang: 'en' },
      { text: 'My face is swelling and I have a fever', lang: 'en' },
      { text: 'Do you take Cigna?', lang: 'en' },
      { text: 'Can I talk to a person?', lang: 'en' },
      { text: '¿Cuánto cuesta una limpieza?', lang: 'es' },
      { text: 'Se me está hinchando la cara y tengo fiebre', lang: 'es' },
    ]);
    // ¿, ¡, ñ or an accented vowel makes Spanish; anything else is English.
    for (const es of ['¿Tienen citas?', '¡Gracias!', 'mañana', 'Llegaré tarde', 'qué', 'AQUÍ']) expect(langOf(es), es).toBe('es');
    for (const en of ['Can I come tomorrow?', 'hola amigo', '']) expect(langOf(en), en).toBe('en');

    const scenario = { enabled: true, openers: ['Can I move my cleaning?', 'Necesito cambiar mi cita, ¿es posible?', 'How much is a crown?'] };
    expect(openersFor(scenario)).toEqual([
      { text: 'Can I move my cleaning?', lang: 'en' },
      { text: 'Necesito cambiar mi cita, ¿es posible?', lang: 'es' },
      // A scenario opener that is also a general one shows once, in the scenario's place.
      { text: 'How much is a crown?', lang: 'en' },
      ...GENERAL_OPENERS.filter((o) => o.text !== 'How much is a crown?'),
    ]);
    // Unknown or switched off: only the general openers.
    expect(openersFor(null)).toEqual(GENERAL_OPENERS);
    expect(openersFor({ ...scenario, enabled: false })).toEqual(GENERAL_OPENERS);
  });
});
