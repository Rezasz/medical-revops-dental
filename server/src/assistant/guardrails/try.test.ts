import { describe, expect, it } from 'vitest';
import { foldText } from './fold.js';
import { locateMatch, tryHits } from './try.js';

/** Places `match` and checks the one thing every span must hold: its text folds to the match. Returns that text. */
function placed(text: string, match: string): string {
  const span = locateMatch(text, match);
  expect(span, match).not.toBeNull();
  const [i, j] = span ?? [0, 0];
  expect(foldText(text.slice(i, j))).toBe(match);
  return text.slice(i, j);
}

describe('locateMatch', () => {
  it('matches are placed in the typed text through accents, case, ¿ ¡, curly quotes and runs of spaces', () => {
    expect(locateMatch('¿CUÁNTO   cuesta?', 'cuanto cuesta')).toEqual([1, 16]);
    expect(placed('¡Hola! ¿CUÁNTO   cuesta?', 'cuanto cuesta')).toBe('CUÁNTO   cuesta');
    // A decomposed accent (a base letter, then a combining mark) folds the same way.
    expect(placed('¿CUÁNTO cuesta?', 'cuanto cuesta')).toBe('CUÁNTO cuesta');
    expect(placed('I can’t breathe right now', "can't breathe")).toBe('can’t breathe');
    expect(placed('She said “ouch” and left', '"ouch"')).toBe('“ouch”');
    expect(placed('Cuánto\n\tcuesta', 'cuanto cuesta')).toBe('Cuánto\n\tcuesta');
  });

  it("'last' places the last slice, under the same whole-word and tight rules", () => {
    const text = 'Dana here. Dana says hi. Dana';
    expect(locateMatch(text, 'dana')).toEqual([0, 4]);
    expect(locateMatch(text, 'dana', 'first')).toEqual([0, 4]);
    expect(locateMatch(text, 'dana', 'last')).toEqual([text.lastIndexOf('Dana'), text.length]);
    // The last whole word, not a longer word that ends the text.
    expect(locateMatch('Dana and Danae', 'dana', 'last')).toEqual([0, 4]);
    expect(locateMatch('hello there', 'dana', 'last')).toBeNull();
  });

  it('a match that cannot be placed is null, never a wrong span', () => {
    // Two matches joined by the detector are in no single slice of the text.
    expect(locateMatch('My face is swollen and I have a fever', 'swollen + fever')).toBeNull();
    expect(locateMatch('hello there', 'cuanto cuesta')).toBeNull();
    expect(locateMatch('Thanks!\nDana', '!\ndana')).toBeNull();
    expect(locateMatch('', 'cuesta')).toBeNull();
    expect(locateMatch('cuesta', '')).toBeNull();
  });

  it('a match is placed on whole words only', () => {
    const text = 'La encuesta dice que cuesta mucho';
    const at = text.lastIndexOf('cuesta');
    expect(locateMatch(text, 'cuesta')).toEqual([at, at + 'cuesta'.length]);
    expect(locateMatch('las encuestas', 'cuesta')).toBeNull();
    expect(locateMatch('cuestas', 'cuesta')).toBeNull();
    expect(locateMatch('call 6025550142 now', '555')).toBeNull();
  });

  it('invisible characters and full-width forms fold as the detectors see them', () => {
    expect(placed('how​much is a crown?', 'howmuch')).toBe('how​much');
    expect(placed('Es ＄１２００ en total', '$1200')).toBe('＄１２００');
    // The span is tight: it neither starts nor ends on a character that folds to nothing.
    expect(locateMatch('​howmuch​?', 'howmuch')).toEqual([1, 8]);
    expect(locateMatch('¿¿cuesta??', 'cuesta')).toEqual([2, 8]);
  });
});

describe('tryHits on an outbound reply', () => {
  // The assistant's human_name is "Dana Smith"; the route hands the detectors its first name (humanFirstName).
  const opts = { langs: ['en'], humanName: 'Dana' } as const;

  it('an impersonation span is where the sign-off is, not on the first copy of the name', () => {
    const text = 'Dana Smith will call you. Thanks!\nDana';
    const hit = tryHits(text, 'out', opts).find((h) => h.key === 'impersonation');
    expect(hit?.span, 'the sign-off is placed').not.toBeNull();
    const [i, j] = hit?.span ?? [0, 0];
    expect(text.slice(i, j)).toBe('Dana');
    expect(i).toBe(text.lastIndexOf('Dana'));
  });

  it('a money word said twice keeps its span on the first', () => {
    const text = 'The crown is $800 today. Yes, $800 in all.';
    const hit = tryHits(text, 'out', opts).find((h) => h.key === 'amount');
    expect(hit?.span).toEqual([text.indexOf('$800'), text.indexOf('$800') + '$800'.length]);
  });
});
