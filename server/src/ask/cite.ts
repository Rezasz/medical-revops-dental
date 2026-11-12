// Cites and the number guard (plan FD-59, pure). The model names records as [[p:<id>]], [[c:<id>]], [[w:<key>]] and
// [[s:<key>]]; a cite survives only when a tool of this ask returned that id, and its label and link come from that
// tool's data, never from the model's text. The guard keeps a count the model invented off the screen.

import type { AnswerSegment, Cite } from '../contracts.js';

const PREFIX: Record<Cite['kind'], string> = { patient: 'p', conversation: 'c', workflow: 'w', scenario: 's' };

/** The key a cite is looked up by: the prefix the model writes, and the id. */
export const citeKey = (c: Pick<Cite, 'kind' | 'id'>): string => `${PREFIX[c.kind]}:${c.id}`;

// A token is exactly [[x:id]]: anything the model adds inside it ("|label", " href=…") is not a cite.
const TOKEN = /\[\[([pcws]):([A-Za-z0-9_.-]{1,64})\]\]/g;

/**
 * The prose as segments. A cite whose id no tool returned is dropped, markup and all: an id means nothing to a person,
 * and the model's own words are never turned into a chip. Adjacent text is one segment.
 */
export function toSegments(text: string, allowed: ReadonlyMap<string, Cite>): AnswerSegment[] {
  const out: AnswerSegment[] = [];
  let buffer = '';
  const flush = (): void => {
    if (buffer !== '') out.push({ text: buffer });
    buffer = '';
  };
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    buffer += text.slice(last, m.index);
    last = (m.index ?? 0) + m[0].length;
    const cite = allowed.get(`${m[1]}:${m[2]}`);
    if (cite) {
      flush();
      out.push({ cite });
    }
  }
  buffer += text.slice(last);
  flush();
  return out;
}

// ───────────── the number guard ─────────────

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
// What is not a count: a clock time ("9:00", "9 AM"), and a date ("Nov 12", "Nov 12th", "12 Nov").
const NOT_COUNTS = [
  /\b\d{1,2}(?::\d{2})+\s?(?:a\.?m\.?|p\.?m\.?)?(?![\w:])/gi,
  /\b\d{1,2}\s?(?:a\.?m\.?|p\.?m\.?)(?![a-z])/gi,
  new RegExp(`\\b${MONTH}\\.? \\d{1,2}(?:st|nd|rd|th)?\\b`, 'gi'),
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH}\\b`, 'gi'),
];
// A standalone integer: not part of a word or an id (pat_0042, p-12), a date (2026-11-12, 11/12), a time (9:00), a
// decimal (2.5) or a percentage (40%). A sentence's closing full stop is not a decimal point.
const INTEGER = /(?<![\w.:/-])(\d{1,3}(?:,\d{3})+|\d+)(?![\w:/%-]|\.\d|,\d)/g;

const isYear = (n: number): boolean => n >= 1900 && n <= 2100;

/** The standalone counts a text states. */
function countsIn(text: string): number[] {
  let t = text.replace(TOKEN, ' ');
  for (const r of NOT_COUNTS) t = t.replace(r, ' ');
  const out: number[] = [];
  for (const m of t.matchAll(INTEGER)) {
    const n = Number((m[1] as string).replace(/,/g, ''));
    if (Number.isSafeInteger(n) && !isYear(n)) out.push(n);
  }
  return out;
}

// A field that names a record carries digits that are not counts.
const ID_KEY = /(^|_)(id|ids|key|href)$/;

function collect(value: unknown, key: string | null, out: Set<number>): void {
  if (key !== null && ID_KEY.test(key)) return;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) out.add(value);
  } else if (typeof value === 'string') {
    for (const n of countsIn(value)) out.add(n);
  } else if (Array.isArray(value)) {
    for (const v of value) collect(v, null, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) collect(v, k, out);
  }
}

/** True when every standalone count in the prose appears in the tools' data of this ask. */
export function numberGuard(text: string, data: readonly unknown[]): boolean {
  const stated = countsIn(text);
  if (stated.length === 0) return true;
  const known = new Set<number>();
  for (const d of data) collect(d, null, known);
  return stated.every((n) => known.has(n));
}
