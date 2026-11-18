// Completion and false-confirmation checks, in code (spec §6.6 "Turn flow": the 2026-11-01 issue, the model not
// calling the completing tool once everything is known, is designed out). Pure: the engine gives them the patient's
// latest message, the options offered, and the reply it is about to send.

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

/** Whether a sentence ends at `i`: a line break, "!" or "?", or a "." after a word of three or more letters, a number,
 * "AM", "PM", or the "m" of "a. m." / "p. m." (FD-162 fix 2), so "Dr." and the inner "a." / "p." run on. */
function endsSentence(hay: string, i: number): boolean {
  const ch = hay[i];
  if (ch === '\n' || ch === '!' || ch === '?') return true;
  if (ch !== '.') return false;
  const word = /[\p{L}\p{N}]*$/u.exec(hay.slice(0, i))?.[0] ?? '';
  return word.length >= 3 || /^\d+$/u.test(word) || word === 'am' || word === 'pm' || /[ap]\. ?m$/u.test(hay.slice(0, i));
}

/** The sentence of `hay` around [start, end). */
function sentenceAround(hay: string, start: number, end: number): string {
  let from = start;
  while (from > 0 && !endsSentence(hay, from - 1)) from -= 1;
  // The match may end on its own period ("p. m."): that one can end the sentence too.
  let to = end - 1;
  while (to < hay.length && !endsSentence(hay, to)) to += 1;
  return hay.slice(from, to);
}

/** Whether `sentence` names the label's own day: its weekday, in any form the pick reads, or its date as written. */
function namesDay(sentence: string, label: string): boolean {
  const day = labelParts(label)?.day ?? null;
  if (day !== null && (sentence.match(/\p{L}+/gu) ?? []).some((w) => WEEKDAYS[w] === day)) return true;
  // 'tue, dec 8 at …' / 'mar 8 dic a las …'
  const date = /^[a-z]{3}, ([a-z]{3} \d{1,2})\b/u.exec(label)?.[1] ?? /^[a-z]{3} (\d{1,2} [a-z]+)\b/u.exec(label)?.[1];
  return date !== undefined && standingAlone(sentence, date).length > 0;
}

/**
 * The options `shown` carries, in the order it lists them (FD-162). Each is found by its whole label; failing that, by
 * its own time text standing alone exactly once, outside every other option's whole label, in a sentence that names
 * the option's day (FD-135's listedOrder rule, plus the day). An option the message does not carry was never read.
 */
export function shownOptions<T extends { label: string }>(options: readonly T[], shown: string): T[] {
  // Folded line by line, so a line break still ends a sentence.
  const hay = shown.split('\n').map(foldText).join('\n');
  const labels = options.map((o) => foldText(o.label));
  const whole = labels.map((label) => standingAlone(hay, label));
  const found: { o: T; start: number }[] = [];
  for (const [i, o] of options.entries()) {
    const label = labels[i] as string;
    let spot = whole[i]?.[0];
    if (spot === undefined) {
      const time = /\d{1,2}:\d{2}\s*(?:am|pm|a\. ?m\.|p\. ?m\.)/u.exec(label)?.[0];
      const alone = time === undefined ? [] : standingAlone(hay, time);
      const only = alone.length === 1 ? alone[0] : undefined;
      const inside = only !== undefined && whole.some((spots, j) => j !== i && spots.some((w) => only.start < w.end && w.start < only.end));
      if (only !== undefined && !inside && namesDay(sentenceAround(hay, only.start, only.end), label)) spot = only;
    }
    if (spot !== undefined) found.push({ o, start: spot.start });
  }
  return found.sort((a, b) => a.start - b.start).map((f) => f.o);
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
  /(?<!\b(?:can|could|shall|should|may|might|would|will|do|did|does) )\b(?:(?:i|we|they)(?:'ve got|'ve| have got| have| got)|(?:she|he)(?:'s got| has got| has)|has(?: got)?) you (?:all )?(?:(?:set|down|scheduled|booked|confirmed|reserved|pencil+ed in|locked in|in|on the (?:schedule|books|calendar))(?: in)? (?:for|on|at)\b|(?:(?:in|on|for) )?(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|tomorrow|today|tonight)\b)/u,
  // "Le tengo reservado el jueves": Spanish for "I have you down for".
  /\b(?:le|lo|la|los|las) (?:tengo|tenemos) (?:ya )?(?:reservad|agendad|programad|anotad|apuntad|apartad|confirmad)[oa]s?\b/u,
];

// Held lines that name only a date (FD-160 fix 3, R3). An offer is worded the same way ("le tenemos el 20 a las 9, ¿le
// sirve?", "we have you on Nov 20 or Nov 21"), so these count only in a sentence that neither asks nor offers an
// alternative (FD-160 fix 4).
const HELD_DATED: readonly RegExp[] = [
  // "We have you on Nov 20", "I have you for the 20th", "we have you next Tuesday".
  /(?<!\b(?:can|could|shall|should|may|might|would|will|do|did|does) )\b(?:(?:i|we|they)(?:'ve got|'ve| have got| have| got)|(?:she|he)(?:'s got| has got| has)|has(?: got)?) you (?:all )?(?:(?:in|on|for) )?(?:(?:next|this(?: coming)?) (?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\b|this (?:morning|afternoon|evening)\b|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? \d|the \d|\d{1,2}\/\d)/u,
  // "Le tenemos el martes a las 9", "le tenemos para el próximo martes", "le tenemos el (día) 20". Not "le tengo": that
  // is how Spanish offers a time ("le tengo un espacio el martes"). "el" or "día" before a number, so "le tenemos 2
  // espacios" is a count (REV-160d B3).
  /\b(?:le|lo|la) tenemos (?:para )?(?:(?:el |este )?(?:proxim[oa] )?(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|lun|mar|mie|jue|vie|sab|dom)\b|el (?:dia )?\d|dia \d|esta (?:manana|tarde|noche)\b|hoy\b|manana\b)/u,
];
const ASKS_OR_OFFERS = /\?$| o | or /u;

/**
 * A dated held line in a sentence that states it. Sentences end at a line break, ".", "?" or "!": a period that ends
 * none ("Dr.", "a.m.") only shortens what is read for a question or an alternative, so it can block, never clear.
 */
function heldDated(reply: string): boolean {
  for (const line of reply.split(/[\n\r\u2028\u2029]/u)) {
    for (const s of foldText(line).split(/(?<=[.?!])/u)) {
      const t = s.trim();
      if (HELD_DATED.some((re) => re.test(t)) && !ASKS_OR_OFFERS.test(t)) return true;
    }
  }
  return false;
}

// Private-use characters (U+E000-U+F8FF and planes 15-16): typed by a model inside a word ("boo\u{F8FF}ked") or for a
// space ("I\u{F8FF}booked") one would hide that word from every list (REV-157 B5). A reply that carries one is read both
// ways, the character dropped and the character as a space, and either reading that claims refuses it.
const PRIVATE_USE = /\p{Co}+/gu;

/**
 * The reply says something was done — booked, moved, cancelled, confirmed, wait-listed, requested — or, when `onBooks`
 * is not set, states a booking as held. `onBooks`: the patient has a live visit on the books, so a reminder-shaped line
 * alone is left to the outbound check, which is given the visits; a done verb in the same reply still claims.
 */
export function claimsCompletion(reply: string, o: { onBooks?: boolean } = {}): boolean {
  const held = o.onBooks !== true;
  const readings = new Set([reply.replace(PRIVATE_USE, ''), reply.replace(PRIVATE_USE, ' ')]);
  return [...readings].some((r) => {
    const t = foldText(r);
    return CLAIMS.some((re) => re.test(t)) || (held && (HELD.some((re) => re.test(t)) || heldDated(r)));
  });
}

const MEDIA_WORDS =
  /\b(?:photos?|pictures?|pics?|images?|videos?|files?|attachments?|attached|documents?|screenshots?|voice ?notes?|recordings?|audios?|fotos?|imagen(?:es)?|archivos?|documentos?|adjuntos?|adjunta|capturas?|notas? de voz)\b/u;

/** The reply names an attachment of some kind: blocked when the patient sent media the assistant cannot open. */
export function mentionsMedia(reply: string): boolean {
  return MEDIA_WORDS.test(foldText(reply));
}
