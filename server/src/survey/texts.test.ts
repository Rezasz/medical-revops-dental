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

  it("each text's SMS segments, counted by its alphabet: English one, Spanish two", () => {
    // GSM-7 basic set (3GPP TS 23.038), one septet each; the extension set costs two (an escape and the character).
    const GSM7_BASIC = new Set(
      '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
    );
    const GSM7_EXTENSION = new Set('^{}\\[~]|€\f');
    const segments = (text: string): { alphabet: 'GSM-7' | 'UCS-2'; segments: number } => {
      let septets = 0;
      let gsm = true;
      for (const ch of text) {
        if (GSM7_BASIC.has(ch)) septets += 1;
        else if (GSM7_EXTENSION.has(ch)) septets += 2;
        else gsm = false;
      }
      if (gsm) return { alphabet: 'GSM-7', segments: septets <= 160 ? 1 : Math.ceil(septets / 153) };
      // UCS-2 counts UTF-16 code units.
      const units = text.length;
      return { alphabet: 'UCS-2', segments: units <= 70 ? 1 : Math.ceil(units / 67) };
    };

    expect(segments(SURVEY_TEXT.en)).toEqual({ alphabet: 'GSM-7', segments: 1 });
    // "¿" is GSM-7, but "ó" and "á" are not: the whole text goes out as UCS-2.
    expect(segments(SURVEY_TEXT.es)).toEqual({ alphabet: 'UCS-2', segments: 2 });
    for (const lang of ['en', 'es'] as const) {
      expect(SURVEY_TEXT[lang].length, `text ${lang}`).toBeGreaterThan(0);
      // The STOP line stays: an opt-out is always offered (spec §6.3).
      expect(SURVEY_TEXT[lang]).toContain('STOP');
    }
    expect(SURVEY_TEXT.en).toBe('Thanks for contacting us. How did we do? Reply 1 (poor) to 5 (great). Reply STOP to opt out.');
    expect(SURVEY_TEXT.es).toBe('Gracias por escribirnos. ¿Cómo lo hicimos? Responda del 1 (mal) al 5 (excelente). Responda STOP para no recibir más.');
    expect(SURVEY_THANKS).toEqual({ en: 'Thank you for letting us know.', es: 'Gracias por decírnoslo.' });
    expect(SURVEY_SUBJECT).toEqual({ en: 'How did we do?', es: '¿Cómo lo hicimos?' });
  });
});
