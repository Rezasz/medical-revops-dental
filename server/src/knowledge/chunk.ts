// Practice knowledge, pure (FD-39): a document's text as stored, its passages, and a patient's question as an FTS5
// query. No database here; store.ts indexes what chunkText returns and runs what ftsQuery returns.

import { foldText } from '../assistant/guardrails/fold.js';

/** A chunk joins blocks while it stays within this many characters. */
export const CHUNK_JOIN_MAX = 900;
/** No chunk is longer: a block over it splits at sentence ends, and a sentence over it at this length. */
export const CHUNK_MAX = 1200;
/** At most this many words of a question reach the index. */
const QUERY_WORDS_MAX = 12;

/**
 * The text as stored: line endings as `\n`, and without U+0002 and U+0003, which are highlight()'s hit markers — a
 * body holding them would fake a hit in the search's parts.
 */
export function cleanText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0002\u0003]/g, '');
}

// `#` to `######`, then a space or the line's end (CommonMark): `#nospace` and `#######` are text.
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?[ \t]*$/;

/** The heading's text without its closing `#`s; null for an empty heading. */
function headingText(line: string): string | null | undefined {
  const m = HEADING.exec(line);
  if (!m) return undefined;
  const text = (m[1] ?? '').replace(/(?:^|[ \t]+)#+$/, '').trim();
  return text === '' ? null : text;
}

/** A block over CHUNK_MAX as pieces: whole sentences joined within CHUNK_JOIN_MAX, a longer sentence cut at CHUNK_MAX. */
function splitLong(block: string): string[] {
  const pieces: string[] = [];
  let cur = '';
  const flush = (): void => {
    if (cur !== '') pieces.push(cur);
    cur = '';
  };
  for (const sentence of block.split(/(?<=[.!?…。])\s+/)) {
    if (sentence === '') continue;
    if (sentence.length > CHUNK_MAX) {
      flush();
      for (let i = 0; i < sentence.length; i += CHUNK_MAX) pieces.push(sentence.slice(i, i + CHUNK_MAX));
      continue;
    }
    if (cur !== '' && cur.length + 1 + sentence.length > CHUNK_JOIN_MAX) flush();
    cur = cur === '' ? sentence : `${cur} ${sentence}`;
  }
  flush();
  return pieces;
}

/** One section's text (the lines under one heading) as chunk bodies. */
function sectionBodies(text: string): string[] {
  const units = text
    .split(/\n[ \t]*\n/)
    .map((b) => b.trim())
    .filter((b) => b !== '')
    .flatMap((b) => (b.length > CHUNK_MAX ? splitLong(b) : [b]));
  const bodies: string[] = [];
  let cur = '';
  for (const unit of units) {
    if (cur !== '' && cur.length + 2 + unit.length > CHUNK_JOIN_MAX) {
      bodies.push(cur);
      cur = '';
    }
    cur = cur === '' ? unit : `${cur}\n\n${unit}`;
  }
  if (cur !== '') bodies.push(cur);
  return bodies;
}

/**
 * A document's passages: blocks split at blank lines; a Markdown heading line starts a new section and is the heading
 * of the chunks under it, never part of a body; blocks join while a chunk stays within 900 characters; no chunk is over
 * 1 200 or empty.
 */
export function chunkText(body: string): { heading: string | null; body: string }[] {
  const chunks: { heading: string | null; body: string }[] = [];
  let heading: string | null = null;
  let lines: string[] = [];
  const close = (): void => {
    for (const b of sectionBodies(lines.join('\n'))) chunks.push({ heading, body: b });
    lines = [];
  };
  for (const line of cleanText(body).split('\n')) {
    const h = headingText(line);
    if (h === undefined) {
      lines.push(line);
      continue;
    }
    close();
    heading = h;
  }
  close();
  return chunks;
}

// Words that say nothing about a topic, in English and Spanish (folded, as ftsQuery compares them).
const STOP_WORDS = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
    'me my no not of on or our she so that the their them then there these they this to too us was we were what when ' +
    'where which who why will with would you your yours am any some about also just get got please hi hello thanks ' +
    'al como con de del el en es esta este hay la las lo los me mi mis o para pero por que se si su sus te tu un una ' +
    'uno unos y ya yo hola gracias'
  ).split(' '),
);

/**
 * A patient's question as an FTS5 query: folded words of two characters or more, stop words out, each once, at most
 * twelve, each quoted as a prefix term and OR-joined. FTS syntax in the question is only words; null when no word is
 * left.
 */
export function ftsQuery(q: string): string | null {
  const words = new Set<string>();
  for (const m of foldText(cleanText(q)).matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    if (w.length < 2 || STOP_WORDS.has(w)) continue;
    words.add(w);
    if (words.size === QUERY_WORDS_MAX) break;
  }
  if (words.size === 0) return null;
  // Letters and digits only, so a quote cannot appear inside one.
  return [...words].map((w) => `"${w}"*`).join(' OR ');
}
