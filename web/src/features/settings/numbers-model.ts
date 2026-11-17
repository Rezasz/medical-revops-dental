// Parsing a pasted batch of phone numbers for the demo allowlist, and the sentence that reports it. The server is the
// authority on what a phone number is (libphonenumber); this only reads the shape well enough to send E.164 and to put
// a line that is plainly not a number in the result without a round trip.

/** What a piece with no label is listed as. */
const DEFAULT_LABEL = 'Demo guest';
/** The server's label limit (the allowlist body's `label`, 60). */
const LABEL_MAX = 60;
const BAD_SHOWN = 24;

export interface ParsedNumber {
  phone: string;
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

/** E.164 from the digits a piece holds: a + number keeps its country, any other is US (ten digits, or eleven after a 1). */
function toE164(plus: boolean, digits: string): string | null {
  if (plus) return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
  if (/^[2-9]\d{9}$/.test(digits)) return `+1${digits}`;
  if (/^1[2-9]\d{9}$/.test(digits)) return `+${digits}`;
  return null;
}

/** A piece as the result line shows it: cut short, so a pasted paragraph does not fill the screen. */
export function shown(raw: string): string {
  return raw.length > BAD_SHOWN ? `${raw.slice(0, BAD_SHOWN)}…` : raw;
}

export function parseBatch(text: string): ParsedBatch {
  const out: ParsedBatch = { numbers: [], duplicates: 0, bad: [], badRaw: [] };
  const seen = new Set<string>();
  for (const part of text.split(/[\n,;]+/)) {
    const raw = part.trim();
    if (!raw) continue;
    // The number is the leading run of digits and separators; whatever follows is the label
    const m = /^(\+?[\d\s().-]*\d)(?:[\s:;-]+(.*))?$/.exec(raw);
    const phone = m ? toE164(m[1]!.startsWith('+'), m[1]!.replace(/\D/g, '')) : null;
    if (!m || !phone) {
      out.bad.push(shown(raw));
      out.badRaw.push(raw);
      continue;
    }
    if (seen.has(phone)) {
      out.duplicates++;
      continue;
    }
    seen.add(phone);
    const label = (m[2] ?? '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
    out.numbers.push({ phone, label: label || DEFAULT_LABEL, raw });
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
