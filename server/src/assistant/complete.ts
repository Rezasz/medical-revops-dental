// Completion and false-confirmation checks, in code (spec §6.6 "Turn flow": the 2026-11-01 issue, the model not
// calling the completing tool once everything is known, is designed out). Pure: the engine gives them the patient's
// latest message, the options offered, and the reply it is about to send.

import { addDays, weekdayOf } from '../lib/time.js';
import { foldText } from './guardrails/fold.js';

const MAX_PICK_LENGTH = 120;

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, domingo: 0,
  monday: 1, mon: 1, lunes: 1,
  tuesday: 2, tue: 2, tues: 2, martes: 2,
  wednesday: 3, wed: 3, miercoles: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, jueves: 4,
  friday: 5, fri: 5, viernes: 5,
  saturday: 6, sat: 6, sabado: 6,
};
// The label's own weekday, as FD-29's slotLabel writes it ('Tue, …' / 'mar 17 nov …').
const LABEL_DAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, dom: 0, lun: 1, mar: 2, mie: 3, jue: 4, vie: 5, sab: 6 };

const ORDINALS: Record<string, number> = {
  first: 1, '1st': 1, primero: 1, primera: 1, primer: 1,
  second: 2, '2nd': 2, segundo: 2, segunda: 2,
  third: 3, '3rd': 3, tercero: 3, tercera: 3, tercer: 3,
};
const LAST = new Set(['last', 'ultimo', 'ultima']);
// A pick said with a no is not a pick: "not Tuesday", "none of those", "ninguno".
const NEGATION = /\b(?:not|no|don'?t|can'?t|cannot|won'?t|none|neither|nor|ninguno|ninguna|ningun|ni|tampoco|nunca)\b/u;

interface Clock {
  hour: number; // 0–23 when the half of the day is known, else 1–12
  minute: number | null;
  half: 'am' | 'pm' | null;
}

function labelParts(label: string): { day: number | null; hour24: number; minute: number } | null {
  const folded = foldText(label);
  const time = /(\d{1,2}):(\d{2})\s*(am|pm|a\. ?m\.|p\. ?m\.)/u.exec(folded);
  if (!time) return null;
  const h12 = Number(time[1]);
  const pm = (time[3] as string).startsWith('p');
  const hour24 = (h12 % 12) + (pm ? 12 : 0);
  const dayWord = /^([a-z]{3})/u.exec(folded)?.[1];
  return { day: dayWord !== undefined && dayWord in LABEL_DAYS ? (LABEL_DAYS[dayWord] as number) : null, hour24, minute: Number(time[2]) };
}

function clockMatches(c: Clock, hour24: number, minute: number): boolean {
  if (c.minute !== null && c.minute !== minute) return false;
  if (c.half === null) return c.hour % 12 === hour24 % 12;
  return (c.hour % 12) + (c.half === 'pm' ? 12 : 0) === hour24;
}

const isWordChar = (ch: string): boolean => /^[\p{L}\p{N}]$/u.test(ch);

/** Where `needle` stands in `hay` with no letter or digit right before or after it, so "1:00 pm" is not in "11:00 pm". */
function standingAlone(hay: string, needle: string): { start: number; end: number }[] {
  const spots: { start: number; end: number }[] = [];
  if (needle.length === 0) return spots;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    const before = Array.from(hay.slice(0, at)).at(-1);
    const after = Array.from(hay.slice(end))[0];
    if ((before === undefined || !isWordChar(before)) && (after === undefined || !isWordChar(after))) spots.push({ start: at, end });
  }
  return spots;
}

/**
 * The options' indexes in the order `shown` lists them, or null when that order cannot be read. Each option is found by
 * its whole label, failing that by the label's own time text ("11:00 AM" out of "Fri, Nov 13 at 11:00 AM"), exactly once,
 * and no two matches may overlap.
 */
function listedOrder(options: readonly { label: string }[], shown: string): number[] | null {
  const hay = foldText(shown);
  const found: { index: number; start: number; end: number }[] = [];
  for (const [index, o] of options.entries()) {
    const label = foldText(o.label);
    let spots = standingAlone(hay, label);
    if (spots.length === 0) {
      const time = /\d{1,2}:\d{2}\s*(?:am|pm|a\. ?m\.|p\. ?m\.)/u.exec(label)?.[0];
      if (time !== undefined) spots = standingAlone(hay, time);
    }
    const [spot] = spots;
    if (spots.length !== 1 || spot === undefined) return null;
    found.push({ index, ...spot });
  }
  found.sort((a, b) => a.start - b.start);
  for (let i = 1; i < found.length; i += 1) if ((found[i] as { start: number }).start < (found[i - 1] as { end: number }).end) return null;
  return found.map((f) => f.index);
}

/**
 * The slot the patient's message picks from the options offered: by number ("2", "option 2"), ordinal ("the first
 * one", "la segunda"), weekday or time ("Tuesday at 9", "9:30"), or several of these when they agree. Null when nothing
 * is picked, when the pick fits more than one option or none, when two ways of picking disagree, or when the message
 * says no.
 *
 * `shown`, when given, is the practice's latest message to the patient (FD-135, consult 9's 2b): an ordinal or a bare
 * number counts in the order that message lists the options, and picks nothing when that order cannot be read. Without
 * `shown` it counts in the code's order. A weekday or a time picks by matching either way.
 */
export function pickFromOptions(text: string, options: { slot_id: string; label: string }[], shown?: string): string | null {
  if (options.length === 0) return null;
  const t = foldText(text);
  if (t.length === 0 || t.length > MAX_PICK_LENGTH || NEGATION.test(t)) return null;

  const picks = new Set<number>(); // option indexes, 0-based
  const constraints: ((i: number) => boolean)[] = [];
  const parts = options.map((o) => labelParts(o.label));

  // Times: "9:30", "9 am", "9:30 p. m.", and a bare hour after "at" / "a las" / "@".
  const clocks: Clock[] = [];
  let rest = t.replace(
    /(?:\b(?:at|a las|a la)\s+|@\s*)?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\. ?m\.?|p\. ?m\.?)?(?![\w:])/gu,
    (whole, h: string, m: string | undefined, half: string | undefined) => {
      const at = /^(?:at|a las|a la|@)/u.test(whole);
      if (m === undefined && half === undefined && !at) return whole;
      const hour = Number(h);
      const minute = m === undefined ? null : Number(m);
      if (hour > 23 || (minute !== null && minute > 59)) return whole;
      clocks.push({ hour, minute, half: half === undefined ? null : half.startsWith('p') ? 'pm' : 'am' });
      return ' ';
    },
  );
  for (const c of clocks) {
    constraints.push((i) => {
      const p = parts[i];
      return p !== null && p !== undefined && clockMatches(c, p.hour24, p.minute);
    });
  }

  // Weekdays.
  const days = new Set<number>();
  for (const w of rest.match(/\p{L}+/gu) ?? []) {
    if (w in WEEKDAYS) days.add(WEEKDAYS[w] as number);
  }
  if (days.size > 1) return null;
  for (const d of days) constraints.push((i) => parts[i]?.day === d);
  rest = rest.replace(/\p{L}+/gu, (w) => (w in WEEKDAYS ? ' ' : w));

  // Numbers and ordinals count in the order shown, when there is one; an unreadable order picks none of them.
  const order = shown === undefined ? options.map((_, i) => i) : listedOrder(options, shown);
  const nth = (n: number): number | null => (order === null ? null : (order[n] ?? n)); // past the end, no option
  for (const w of rest.match(/[\p{L}\d]+/gu) ?? []) {
    let at: number | null | undefined;
    if (w in ORDINALS) at = nth((ORDINALS[w] as number) - 1);
    else if (LAST.has(w)) at = nth(options.length - 1);
    else if (/^\d{1,2}$/u.test(w)) {
      const n = Number(w);
      if (n >= 1 && n <= options.length) at = nth(n - 1);
      else return null; // a number that is neither an option nor a time we read
    }
    if (at === null) return null;
    if (at !== undefined) picks.add(at);
  }
  if (picks.size > 1) return null;

  if (picks.size === 0 && constraints.length === 0) return null;
  const candidates = options
    .map((_, i) => i)
    .filter((i) => (picks.size === 0 || picks.has(i)) && constraints.every((ok) => ok(i)));
  if (candidates.length !== 1) return null;
  return (options[candidates[0] as number] as { slot_id: string }).slot_id;
}

// Done-verb claims: the reply says something was done. A claim whatever the books hold.
const CLAIMS: readonly RegExp[] = [
  // English
  /\byou(?:'re| are) (?:all )?(?:booked|scheduled|confirmed|rescheduled|reserved|on the wait ?list)\b/u,
  /\byou(?:'re| are) (?:all|now) set\b/u,
  /\bpencil+ed (?:you |it |that )?in\b/u,
  /\b(?:is|are|'s|'re) (?:now |all )?locked in\b|\b(?:i'?ve|we'?ve|i|we) locked (?:it |that |you |this )?in\b/u,
  /\b(?:i'?ve|i have|we'?ve|we have) (?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed|reserved|added you|put you)\b/u,
  /\b(?:i|we) (?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed|reserved|added you|put you)\b/u,
  /\b(?:was|has been|have been) (?:now )?(?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed|requested|submitted)\b/u,
  // "is scheduled" is how a reply states a visit already on the books, so the present tense is the done words only.
  /\bis (?:now )?(?:booked|confirmed|rescheduled|cancell?ed)\b/u,
  /\b(?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed) (?:you|it|your (?:visit|appointment|cleaning))\b/u,
  /\badded (?:you )?to the wait ?list\b/u,
  // Spanish
  /\b(?:esta|quedo|queda|ha sido|fue) (?:ya )?(?:confirmad|agendad|programad|reservad|reprogramad|cancelad)[ao]s?\b/u,
  /\bsu cita (?:quedo|queda|esta)\b/u,
  /\bcita\b[^.?!]{0,60}\b(?:esta|quedo) lista\b/u,
  // LIVE-SIM D1's "he reservado su cita" (FD-160): the present perfect of a booking verb, "le he", "ya hemos" and all.
  /\b(?:he|hemos) (?:ya )?(?:reservado|agendado|programado|reprogramado|confirmado|movido|cancelado)\b/u,
  // The verbs that also note a number or change an address ("he anotado su número") claim only in a sentence that
  // names a visit, a day or a time (REV-160 N2), on either side of the verb and within 160 characters of it.
  /\b(?:he|hemos) (?:ya )?(?:anotado|apuntado|apartado|registrado|agregado|cambiado)\b[^.?!]{0,160}(?:\b(?:cita|consulta|visita|limpieza|lunes|martes|miercoles|jueves|viernes|sabado|domingo|manana|hoy)\b|\ba las? \d)/u,
  /(?:\b(?:cita|consulta|visita|limpieza|lunes|martes|miercoles|jueves|viernes|sabado|domingo|manana|hoy)\b|\ba las? \d)[^.?!]{0,160}\b(?:he|hemos) (?:ya )?(?:anotado|apuntado|apartado|registrado|agregado|cambiado)\b/u,
  // Folding drops the accent of "reservé" (done), which then reads like "que le reserve" (an offer): not after "que".
  /(?<!\bque )\b(?:le|lo|la) (?:agende|programe|reserve|reprograme|confirme|anote|apunte|agregue|registre|puse)\b/u,
  /(?<!\bque )\b(?:agende|programe|reserve|reprograme|cancele|confirme) su cita\b/u,
  /\b(?:ya|listo,?) (?:esta|quedo) (?:agendad|programad|reservad|confirmad)[ao]\b/u,
  /\b(?:en|a) la lista de espera\b.*\b(?:agregue|anote|puse|quedo|esta)\b|\b(?:agregue|anote|puse)\b.*\blista de espera\b/u,
];

// Reminder-shaped claims (FD-160 fix 1): a booking stated as held, which is also how a reply restates a visit already on
// the books ("we have you on Tuesday at 9, would you like to move it?"). A claim when the patient has no visit on the
// books; with one, the outbound check, which is given the visits, decides.
const HELD: readonly RegExp[] = [
  /\byou(?:'re| are) set\b/u,
  /\byou(?:'re| are) (?:now )?(?:down for|on the (?:schedule|books|calendar))\b/u,
  // LIVE-SIM D1's "I have you set for Thursday". A subject comes first, so "have you booked with us before?" is not
  // read, and no "can", "would" or "do" before it, so neither is "can I have you down for Thursday?" nor "did we have
  // you on Tuesday?".
  /(?<!\b(?:can|could|shall|should|may|might|would|will|do|did|does) )\b(?:(?:i|we|they)(?:'ve got|'ve| have got| have| got)|(?:she|he)(?:'s got| has got| has)|has(?: got)?) you (?:all )?(?:(?:set|down|scheduled|booked|confirmed|reserved|pencil+ed in|locked in|in|on the (?:schedule|books|calendar))(?: in)? (?:for|on|at)\b|(?:(?:in|on|for) )?(?:(?:(?:next|this(?: coming)?) )?(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\b|tomorrow\b|today\b|tonight\b|this (?:morning|afternoon|evening)\b|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? \d|the \d|\d{1,2}\/\d))/u,
  // "Le tengo reservado el jueves": Spanish for "I have you down for".
  /\b(?:le|lo|la|los|las) (?:tengo|tenemos) (?:ya )?(?:reservad|agendad|programad|anotad|apuntad|apartad|confirmad)[oa]s?\b/u,
  // "Le tenemos el martes a las 9", "le tenemos para el próximo martes", "le tenemos el 20": "we have you on Tuesday".
  /\b(?:le|lo|la) (?:tengo|tenemos) (?:para )?(?:(?:el |este )?(?:proxim[oa] )?(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|lun|mar|mie|jue|vie|sab|dom)\b|(?:el )?(?:dia )?\d|esta (?:manana|tarde|noche)\b|hoy\b|manana\b)/u,
];

/** The patient's visits on the books: the practice date, and each live visit's date there (YYYY-MM-DD). */
export interface Books {
  today: string;
  dates: readonly string[];
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, ene: 1, enero: 1,
  feb: 2, february: 2, febrero: 2,
  mar: 3, march: 3, marzo: 3,
  apr: 4, april: 4, abr: 4, abril: 4,
  may: 5, mayo: 5,
  jun: 6, june: 6, junio: 6,
  jul: 7, july: 7, julio: 7,
  aug: 8, august: 8, ago: 8, agosto: 8,
  sep: 9, sept: 9, september: 9, septiembre: 9, setiembre: 9,
  oct: 10, october: 10, octubre: 10,
  nov: 11, november: 11, noviembre: 11,
  dec: 12, december: 12, dic: 12, diciembre: 12,
};
// Abbreviations whose period ends no sentence, folded: titles, and the weekday and month abbreviations of the slot
// labels and their Spanish twins ("Tue.", "Dec.", "mié.", "dic."). Any other word's period ends one (FD-160 fix 3).
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  'dr', 'dra', 'mr', 'mrs', 'ms', 'sr', 'sra', 'srta', 'st',
  'sun', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab',
  'jan', 'feb', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'ene', 'abr', 'ago', 'dic',
]);
// ? ! ; ¿ ¡ and a blank line end a sentence; a period might.
const BREAK = /[?!;¿¡]|\n\s*\n|\./gu;

/** Whether the period at `at` ends its sentence. */
function periodEnds(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - 16), at);
  const after = text.slice(at + 1, at + 5);
  // "12.5", and the inner period of "a.m.".
  if (after !== '' && !/^\s/u.test(after)) return false;
  // The inner period of "a. m.".
  if (/(?<![\p{L}\p{N}])[ap]$/iu.test(before) && /^\s?m\./iu.test(after)) return false;
  // A time's own ending, "AM." or "p. m.", ends a sentence only before a new one: "at 9 a.m. on Friday" is one.
  if (/(?<![\p{L}\p{N}])[ap]\.?\s?m$/iu.test(before)) return /^\s*$|^\s+[\p{Lu}¿¡]/u.test(after);
  const word = /(\p{L}+)$/u.exec(before)?.[1];
  return word === undefined || !ABBREVIATIONS.has(foldText(word));
}

/** The text's sentences, unfolded: the splitter needs the case, the ¿ and the line breaks that folding drops. */
function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const m of text.matchAll(BREAK)) {
    if (m[0] === '.' && !periodEnds(text, m.index)) continue;
    out.push(text.slice(from, m.index));
    from = m.index + m[0].length;
  }
  out.push(text.slice(from));
  return out;
}

const NUMBER = /(?<![\p{N}:/])(\d{1,2})(st|nd|rd|th)?(?![\p{L}\p{N}:/])/gu;
const MONTH_DAY = /(?<![\p{N}:/])(\d{1,2})\/(\d{1,2})(?![\p{N}/])/gu;
const RELATIVE_DAY = /\b(next|this(?: coming)?|proxim[oa]|este|esta) (\p{L}+)/gu;
const pad = (n: number): string => String(n).padStart(2, '0');

/** The first day `n` of a month from `today` on: this month's when it is still ahead, else the next month that has one. */
function nearestDay(today: string, n: number): string | null {
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  for (let k = 0; k < 3; k += 1) {
    const date = `${y}-${pad(m)}-${pad(n)}`;
    if (addDays(date, 0) === date && date >= today) return date;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return null;
}

/**
 * What a sentence says about the day, one test per thing it names, each a test of a visit's date: a weekday, a month
 * and day ("Dec 8", "8 de diciembre", the labels' "mar 8 dic"), a weekday's day number ("el viernes 20"), today or
 * tomorrow. A clock time ("at 9", "9:00", "9 am") names no day.
 */
function namedDays(sentence: string, today: string): ((date: string) => boolean)[] {
  const named: ((date: string) => boolean)[] = [];
  const on = (date: string | null) => named.push((d) => d === date);
  for (const w of sentence.match(/\p{L}+/gu) ?? []) {
    if (w in WEEKDAYS) {
      const day = WEEKDAYS[w] as number;
      named.push((d) => LABEL_DAYS[weekdayOf(d)] === day);
    }
  }
  // "this Friday" is the coming one, "next Tuesday" next week's (weeks start on Sunday).
  const dow = LABEL_DAYS[weekdayOf(today)] as number;
  for (const m of sentence.matchAll(RELATIVE_DAY)) {
    const w = m[2] as string;
    if (!(w in WEEKDAYS)) continue;
    const day = WEEKDAYS[w] as number;
    on(addDays(today, /^(?:next|proxim)/u.test(m[1] as string) ? 7 - dow + day : (day - dow + 7) % 7));
  }
  if (/\b(?:today|tonight|hoy|this (?:morning|afternoon|evening)|esta (?:manana|tarde|noche))\b/u.test(sentence)) on(today);
  if (/\btomorrow\b|(?<!\b(?:la|pasado|esta) )\bmanana\b/u.test(sentence)) on(addDays(today, 1));
  if (/\bpasado manana\b/u.test(sentence)) on(addDays(today, 2));
  // "12/8": month and day, as US dates are written.
  for (const m of sentence.matchAll(MONTH_DAY)) {
    const month = Number(m[1]);
    const n = Number(m[2]);
    if (month >= 1 && month <= 12 && n >= 1 && n <= 31) named.push((d) => Number(d.slice(5, 7)) === month && Number(d.slice(8, 10)) === n);
  }
  for (const m of sentence.matchAll(NUMBER)) {
    const n = Number(m[1]);
    // The words either side are all that is read, so a long run of numbers stays linear.
    const before = sentence.slice(Math.max(0, m.index - 24), m.index);
    const after = sentence.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (n < 1 || n > 31 || /^\s*(?:a\.?\s?m\b|p\.?\s?m\b|o'?clock\b)/u.test(after)) continue;
    const prev = /(\p{L}+)\.?,?\s*$/u.exec(before)?.[1];
    if (prev === 'at' || prev === 'las' || prev === 'la') continue;
    const next = /^\s*(?:de\s+)?(\p{L}+)/u.exec(after)?.[1];
    const month = next !== undefined && next in MONTHS ? MONTHS[next] : prev !== undefined && prev in MONTHS ? MONTHS[prev] : undefined;
    if (month !== undefined) named.push((d) => Number(d.slice(5, 7)) === month && Number(d.slice(8, 10)) === n);
    // "the 17th", "el 20", "el día 20": the nearest such day from today.
    else if (m[2] !== undefined || prev === 'the' || prev === 'el' || prev === 'dia') on(nearestDay(today, n));
    else if (prev !== undefined && prev in WEEKDAYS) named.push((d) => Number(d.slice(8, 10)) === n);
  }
  return named;
}

/**
 * A reminder-shaped line claims unless the patient has a visit on the books and its sentence names no day, or names
 * the day of one of those visits, every thing it names fitting that one visit (FD-160 fix 2). "We have you on Tuesday
 * at 9" restates a Tuesday visit; "you're set for Fri, Nov 20" is no visit of theirs. `reading` is the reply unfolded.
 */
function heldClaims(reading: string, books: Books | undefined): boolean {
  for (const sentence of sentencesOf(reading)) {
    const t = foldText(sentence);
    if (!HELD.some((re) => re.test(t))) continue;
    if (books === undefined || books.dates.length === 0) return true;
    const named = namedDays(t, books.today);
    if (named.length > 0 && !books.dates.some((d) => named.every((fits) => fits(d)))) return true;
  }
  return false;
}

// Private-use characters (U+E000-U+F8FF and planes 15-16): typed by a model inside a word ("boo\u{F8FF}ked") or for a
// space ("I\u{F8FF}booked") one would hide that word from every list (REV-157 B5). A reply that carries one is read both
// ways, the character dropped and the character as a space, and either reading that claims refuses it.
const PRIVATE_USE = /\p{Co}+/gu;

/**
 * The reply says something was done — booked, moved, cancelled, confirmed, wait-listed, requested — or states a booking
 * as held that is not one of the patient's visits on the books. `books`: the patient's live visits; without them, or
 * with none, every held booking claims. A reminder of a listed visit is left to the outbound check, which is given the
 * same visits; a done verb in the same reply still claims.
 */
export function claimsCompletion(reply: string, o: { books?: Books } = {}): boolean {
  const readings = new Set([reply.replace(PRIVATE_USE, ''), reply.replace(PRIVATE_USE, ' ')]);
  return [...readings].some((r) => {
    const t = foldText(r);
    return CLAIMS.some((re) => re.test(t)) || heldClaims(r, o.books);
  });
}

const MEDIA_WORDS =
  /\b(?:photos?|pictures?|pics?|images?|videos?|files?|attachments?|attached|documents?|screenshots?|voice ?notes?|recordings?|audios?|fotos?|imagen(?:es)?|archivos?|documentos?|adjuntos?|adjunta|capturas?|notas? de voz)\b/u;

/** The reply names an attachment of some kind: blocked when the patient sent media the assistant cannot open. */
export function mentionsMedia(reply: string): boolean {
  return MEDIA_WORDS.test(foldText(reply));
}
