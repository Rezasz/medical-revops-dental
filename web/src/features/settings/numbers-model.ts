// Parsing a pasted batch of phone numbers for the demo allowlist, and the sentence that reports it. The server is the
// authority on what a phone number is (libphonenumber), so each number goes to it as typed. This only splits a paste into
// numbers and labels, calls bad what holds no number at all, and keys each number the way the server would store it, to
// spot a repeat inside one paste and against the list.

/** What a piece with no label is listed as. */
const DEFAULT_LABEL = 'Demo guest';
/** The server's label limit (the allowlist body's `label`, 60). */
const LABEL_MAX = 60;
const BAD_SHOWN = 24;

export interface ParsedNumber {
  /** the number as typed, trimmed: what is sent */
  phone: string;
  /** the number as the server would most likely store it (E.164), or the typed text when that is unclear: for repeats only */
  key: string;
  label: string;
  /** the piece as typed, kept so a failed one can go back into the field */
  raw: string;
}

export interface ParsedBatch {
  numbers: ParsedNumber[];
  /** pieces that repeat a number earlier in the same batch */
  duplicates: number;
  /** pieces that are not a phone number, cut short for the result line */
  bad: string[];
  /** the same pieces as typed */
  badRaw: string[];
}

/**
 * The key a typed number is compared by. Never sent: a + or 00 number keeps its country, ten digits are US, eleven or more
 * already carry a country code. Anything else keys as its own text, so two different oddities are never called one number.
 */
function keyOf(typed: string): string {
  const digits = typed.replace(/\D/g, '');
  const intl = typed.startsWith('+') ? digits : typed.startsWith('00') ? digits.slice(2) : null;
  if (intl !== null) return /^[1-9]\d{6,14}$/.test(intl) ? `+${intl}` : typed;
  if (/^[2-9]\d{9}$/.test(digits)) return `+1${digits}`;
  if (/^[1-9]\d{10,14}$/.test(digits)) return `+${digits}`;
  return typed;
}

/** A piece as the result line shows it: cut short, so a pasted paragraph does not fill the screen. */
export function shown(raw: string): string {
  return raw.length > BAD_SHOWN ? `${raw.slice(0, BAD_SHOWN)}…` : raw;
}

export function parseBatch(text: string): ParsedBatch {
  const out: ParsedBatch = { numbers: [], duplicates: 0, bad: [], badRaw: [] };
  const seen = new Set<string>();
  // A comma ends a piece only when another number starts after it; any other comma belongs to the label before it
  for (const part of text.split(/[\n;]+|,(?=\s*\+?\(?\d[\d\s().-]{5,}\d)/)) {
    const raw = part.trim();
    if (!/[^\s,;]/.test(raw)) continue;
    // The number is the leading run of digits and separators; whatever follows is the label
    const m = /^(\+?[(\d](?:[\d\s().-]*\d)?)(?:[\s:,;-]+(.*))?$/.exec(raw);
    if (!m) {
      out.bad.push(shown(raw));
      out.badRaw.push(raw);
      continue;
    }
    const phone = m[1]!.trim();
    const key = keyOf(phone);
    if (seen.has(key)) {
      out.duplicates++;
      continue;
    }
    seen.add(key);
    const label = (m[2] ?? '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
    out.numbers.push({ phone, key, label: label || DEFAULT_LABEL, raw });
  }
  return out;
}

export interface BatchResult {
  added: number;
  listed: number;
  bad: string[];
  /** numbers the server could not take for a reason other than the two above (a network error, a 5xx) */
  failed: number;
}

export function resultLine(r: BatchResult): string {
  const parts = [
    r.added > 0 && `Added ${r.added}.`,
    r.listed > 0 && `Already listed ${r.listed}.`,
    r.bad.length > 0 && `Not a phone number: ${r.bad.map((b) => `'${b}'`).join(', ')}.`,
    r.failed > 0 && `Could not add ${r.failed}: try again.`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : 'Nothing to add.';
}
