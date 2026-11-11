import { describe, expect, it } from 'vitest';
import { chunkText, cleanText, ftsQuery } from './chunk.js';

const HEADING_LINE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const squash = (s: string): string => s.replace(/\s+/g, '');

/** A paragraph of exactly n characters: words, no sentence end, no blank line. */
function para(n: number, word = 'lorem'): string {
  let s = '';
  while (s.length < n) s += `${word} `;
  return s.slice(0, n - 1) + 'x';
}

describe('chunkText', () => {
  it('headings carry to the chunks under them and never sit in a body', () => {
    const text = [
      'Before any heading.',
      '',
      '# Location and parking',
      '',
      'We are on the second floor.',
      '',
      'Visitor parking is behind the building.',
      '## Spanish  ##',
      'Hablamos español.',
      '###### Deep',
      '#nospace stays text',
      '####### seven stays text',
      '# Empty section',
      '',
      '   ',
    ].join('\r\n');
    const chunks = chunkText(text);
    expect(chunks).toEqual([
      { heading: null, body: 'Before any heading.' },
      { heading: 'Location and parking', body: 'We are on the second floor.\n\nVisitor parking is behind the building.' },
      { heading: 'Spanish', body: 'Hablamos español.' },
      { heading: 'Deep', body: '#nospace stays text\n####### seven stays text' },
    ]);
    for (const c of chunks) for (const line of c.body.split('\n')) expect(line, c.body).not.toMatch(HEADING_LINE);
  });

  it('chunks stay within 1 200 characters and none is empty', () => {
    // Blocks join while a chunk stays within 900: two 400s join (802), a third starts the next chunk.
    const four = [para(400, 'one'), para(400, 'two'), para(400, 'three')].join('\n\n');
    expect(chunkText(`# Joined\n\n${four}`).map((c) => c.body.length)).toEqual([802, 400]);
    // A block of 1 000 stands alone; the 100 after it does not join it (1 102 is over 900).
    expect(chunkText(`${para(1000)}\n\n${para(100)}`).map((c) => c.body.length)).toEqual([1000, 100]);

    // A block over 1 200 splits at sentence ends; a sentence over 1 200 splits at 1 200.
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence number ${String(i).padStart(2, '0')} says something useful here.`).join(' ');
    expect(sentences.length).toBeGreaterThan(1200);
    const split = chunkText(sentences);
    expect(split.length).toBeGreaterThan(1);
    for (const c of split) expect(c.body.endsWith('.'), c.body).toBe(true);
    const long = 'z'.repeat(3000);
    expect(chunkText(long).map((c) => c.body.length)).toEqual([1200, 1200, 600]);

    const mixed = `${long}\n\n\n\n   \n\n# Heading only\n\n# Next\n\n${sentences}\n\n${four}\n\nTail.`;
    const all = [...chunkText(mixed), ...split, ...chunkText(four)];
    for (const c of all) {
      expect(c.body.trim(), JSON.stringify(c.heading)).not.toBe('');
      expect(c.body.length).toBeLessThanOrEqual(1200);
    }
    expect(chunkText('')).toEqual([]);
    expect(chunkText('\n\n   \n')).toEqual([]);
    expect(chunkText('# Only a heading')).toEqual([]);
  });

  it('the text survives chunking: the bodies joined equal the input without its headings, up to whitespace', () => {
    const sentences = Array.from({ length: 40 }, (_, i) => `Line ${i} of the after-care notes, kept whole.`).join(' ');
    const text = [
      'Opening words before a heading.',
      '# After-care: extractions',
      sentences,
      '',
      'z'.repeat(2500),
      '',
      '## Bleeding',
      'Bite gently on gauze. ¿Preguntas? Llámenos.',
      '',
      para(700),
      '',
      para(700, 'ipsum'),
    ].join('\n');
    const withoutHeadings = text
      .split('\n')
      .filter((l) => !HEADING_LINE.test(l))
      .join('\n');
    expect(squash(chunkText(text).map((c) => c.body).join(''))).toBe(squash(withoutHeadings));
  });

  it('a query becomes quoted, folded words without stop words, and syntax is inert', () => {
    expect(ftsQuery('Where do I PARK?')).toBe('"park"*');
    expect(ftsQuery('¿Cancelación?')).toBe('"cancelacion"*');
    expect(ftsQuery('"parking" OR NEAR(')).toBe('"parking"* OR "near"*');
    expect(ftsQuery('col:umn* ^start -minus AND parking parking')).toBe('"col"* OR "umn"* OR "start"* OR "minus"* OR "parking"*');
    expect(ftsQuery('the a of and is')).toBeNull();
    expect(ftsQuery('x y z')).toBeNull();
    expect(ftsQuery('')).toBeNull();
    expect(ftsQuery('"*():^-+.')).toBeNull();
    const many = Array.from({ length: 20 }, (_, i) => `word${String.fromCharCode(97 + i)}`).join(' ');
    expect(ftsQuery(many)?.split(' OR ')).toHaveLength(12);
  });

  it('the hit markers U+0002 and U+0003 never survive into a stored body', () => {
    expect(cleanText('Ti\u0002tle\u0003\r\nnext\rline')).toBe('Title\nnext\nline');
    const chunks = chunkText('# Head\u0002ing\n\nA \u0002fake\u0003 hit and \u0003another\u0002.');
    expect(chunks).toEqual([{ heading: 'Heading', body: 'A fake hit and another.' }]);
    expect(ftsQuery('\u0002park\u0003')).toBe('"park"*');
  });
});
