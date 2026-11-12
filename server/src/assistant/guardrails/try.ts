// Try a phrase (plan FD-38): the guardrail detectors run as they are on text a person types, and each hit is placed back
// in that text so the page can highlight it. Pure: nothing is stored or logged here.

import type { TryHit } from '../../contracts.js';
import { GUARDRAIL_CARDS } from './cards.js';
import { detectInbound, detectOutbound, type Lang } from './detect.js';
import { foldText } from './fold.js';

const WORD_CHAR = /[\p{L}\p{N}]/u;
// Everything before the name in a sign-off match: the mark, a line break, ". " before an introduction.
const LEADING_MARKS = /^[^\p{L}\p{N}]+/u;

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** The code point that starts at `i`, as a string (two units for a surrogate pair). */
function charAt(text: string, i: number): string {
  return String.fromCodePoint(text.codePointAt(i) ?? 0);
}

/** The code point that ends just before `i`, or '' at the start. */
function charBefore(text: string, i: number): string {
  if (i <= 0) return '';
  const back = i >= 2 && isLow(text.charCodeAt(i - 1)) && isHigh(text.charCodeAt(i - 2)) ? 2 : 1;
  return text.slice(i - back, i);
}

/** Whether `i` falls between the two halves of a surrogate pair. */
function splitsPair(text: string, i: number): boolean {
  return i > 0 && i < text.length && isLow(text.charCodeAt(i)) && isHigh(text.charCodeAt(i - 1));
}

const isWordChar = (ch: string): boolean => ch !== '' && WORD_CHAR.test(ch);

/**
 * Where `match` (a detector's folded match) sits in `text`: the first slice `[i, j)` that folds to it (the last, with
 * `from = 'last'`), on whole words (the characters just outside are not letters or digits) and tight (it starts and ends
 * on a character that folds to something). The comparison calls foldText itself, so the span stays right whatever
 * folding does; a match that no slice folds to is null, never a guess.
 */
export function locateMatch(text: string, match: string, from: 'first' | 'last' = 'first'): [number, number] | null {
  if (match === '' || text === '') return null;
  let last: [number, number] | null = null;
  for (let i = 0; i < text.length; i++) {
    if (splitsPair(text, i) || isWordChar(charBefore(text, i))) continue;
    const first = foldText(charAt(text, i));
    // Folding a slice starts with its first character's fold, so only a start whose fold begins the match can place it.
    if (first === '' || !match.startsWith(first)) continue;
    for (let j = i + 1; j <= text.length; j++) {
      if (splitsPair(text, j)) continue;
      const folded = foldText(text.slice(i, j));
      if (folded.length > match.length) break;
      if (folded !== match) continue;
      if (foldText(charBefore(text, j)) === '') continue; // ends on a character that folds to nothing or a space
      if (isWordChar(j < text.length ? charAt(text, j) : '')) continue;
      if (from === 'first') return [i, j];
      last = [i, j];
      break; // a longer slice from this start cannot fold to the match again
    }
  }
  return last;
}

/** The match the page shows and places: a sign-off's leading mark, line breaks and ". " are not part of what was said. */
function shownMatch(key: TryHit['key'], match: string): string {
  return key === 'impersonation' ? match.replace(LEADING_MARKS, '') : match;
}

/** The detectors' hits on `text`, each placed in it; an inbound hit names the card whose detector it is. */
export function tryHits(text: string, direction: 'in' | 'out', opts: { langs: readonly Lang[]; humanName: string }): TryHit[] {
  if (direction === 'in') {
    return detectInbound(text, { langs: opts.langs, humanName: opts.humanName }).map((h) => ({
      direction,
      key: h.key,
      lang: h.lang,
      match: h.match,
      span: locateMatch(text, h.match),
      card: GUARDRAIL_CARDS.find((c) => c.detector === h.key)?.id ?? null,
    }));
  }
  return detectOutbound(text, { humanName: opts.humanName }).map((h) => {
    const match = shownMatch(h.key, h.match);
    // A sign-off is at the end of the reply: the name earlier in the text is the sentence about the person, not the hit.
    return { direction, key: h.key, lang: h.lang, match, span: locateMatch(text, match, h.key === 'impersonation' ? 'last' : 'first'), card: null };
  });
}
