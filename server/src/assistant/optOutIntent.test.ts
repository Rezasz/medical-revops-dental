import { describe, expect, it } from 'vitest';
import { detectOptOutIntent } from './optOutIntent.js';

describe('opt-out intent', () => {
  it('finds opt-out sentences in English and Spanish and leaves ordinary ones alone', () => {
    const hits: [string, 'en' | 'es'][] = [
      ['please stop texting me', 'en'],
      ['take me off your list', 'en'],
      ['no me manden más mensajes', 'es'],
      ['Can you QUIT messaging me already', 'en'],
      ["Don't text me again.", 'en'],
      ['remove my number from your system', 'en'],
      ['unsubscribe me please', 'en'],
      ['opt me out', 'en'],
      ['No more texts!', 'en'],
      ['lose my number', 'en'],
      ['Ya no quiero recibir mensajes', 'es'],
      ['Dejen de escribirme por favor', 'es'],
      ['Sáquenme de la lista', 'es'],
      ['denme de baja', 'es'],
    ];
    for (const [text, lang] of hits) expect.soft(detectOptOutIntent(text)?.lang, text).toBe(lang);
    expect(detectOptOutIntent('please stop texting me')).toEqual({ lang: 'en', match: 'stop texting' });

    const misses = [
      "please don't stop sending me reminders",
      "Don't forget to text me the address",
      'No me mandaron el recordatorio',
      'Can you text me the address?',
      'I need to stop by the office',
      'Stop',
      'Please email me the forms',
      'Me envían la dirección?',
    ];
    for (const text of misses) expect.soft(detectOptOutIntent(text), text).toBeNull();
  });
});
