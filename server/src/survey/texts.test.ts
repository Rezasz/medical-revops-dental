import { describe, expect, it } from 'vitest';
import { readScore, SURVEY_SUBJECT, SURVEY_TEXT, SURVEY_THANKS } from './texts.js';

describe('the survey texts', () => {
  it('readScore reads 1–5 with stars, punctuation and emoji, in both languages, and nothing else', () => {
    const reads: [string, number][] = [
      ['5', 5],
      ['1', 1],
      [' 3 ', 3],
      ['4!', 4],
      ['(2)', 2],
      ['5.', 5],
      ['4 stars', 4],
      ['4 Stars!', 4],
      ['STAR 1', 1],
      ['5 estrellas', 5],
      ['3 estrella', 3],
      ['Estrellas: 2', 2],
      ['5 ⭐', 5],
      ['⭐ 4 ⭐', 4],
      ['5 👍', 5],
      ['5️⃣', 5],
      ['¡5!', 5],
      ['\n3\n', 3],
    ];
    for (const [text, score] of reads) expect(readScore(text), JSON.stringify(text)).toBe(score);

    const nulls = ['5/5', '10', '0', '6', '9', '45', '4.5', 'five', 'five stars', '5 but the wait was long', 'cinco', 'I give it a 5', 'yes', '', '  ', '⭐⭐⭐⭐⭐', '1 2', '5th', 'STOP'];
    for (const text of nulls) expect(readScore(text), JSON.stringify(text)).toBeNull();
  });

  it('the texts fit 160 characters', () => {
    for (const lang of ['en', 'es'] as const) {
      expect(SURVEY_TEXT[lang].length, `text ${lang}`).toBeGreaterThan(0);
      expect(SURVEY_TEXT[lang].length, `text ${lang}`).toBeLessThanOrEqual(160);
      // The STOP line stays: an opt-out is always offered (spec §6.3).
      expect(SURVEY_TEXT[lang]).toContain('STOP');
    }
    expect(SURVEY_TEXT.en).toBe('Thanks for contacting us. How did we do? Reply 1 (poor) to 5 (great). Reply STOP to opt out.');
    expect(SURVEY_TEXT.es).toBe('Gracias por escribirnos. ¿Cómo lo hicimos? Responda del 1 (mal) al 5 (excelente). Responda STOP para no recibir más.');
    expect(SURVEY_THANKS).toEqual({ en: 'Thank you for letting us know.', es: 'Gracias por decírnoslo.' });
    expect(SURVEY_SUBJECT).toEqual({ en: 'How did we do?', es: '¿Cómo lo hicimos?' });
  });
});
