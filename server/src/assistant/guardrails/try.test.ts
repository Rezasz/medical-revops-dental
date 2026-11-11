import { describe, expect, it } from 'vitest';
import { foldText } from './fold.js';
import { locateMatch } from './try.js';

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
