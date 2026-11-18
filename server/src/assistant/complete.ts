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

const CLAIMS: readonly RegExp[] = [
  // English
  /\byou(?:'re| are) (?:all )?(?:booked|scheduled|confirmed|rescheduled|set for|on the wait ?list)\b/u,
  /\byou(?:'re| are) all set\b/u,
  /\b(?:i'?ve|i have|we'?ve|we have) (?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed|added you|put you)\b/u,
  /\b(?:i|we) (?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed|added you|put you)\b/u,
  /\b(?:was|has been|have been) (?:now )?(?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed|requested|submitted)\b/u,
  // "is scheduled" is how a reply states a visit already on the books, so the present tense is the done words only.
  /\bis (?:now )?(?:booked|confirmed|rescheduled|cancell?ed)\b/u,
  /\b(?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed) (?:you|it|your (?:visit|appointment|cleaning))\b/u,
  /\badded (?:you )?to the wait ?list\b/u,
  // Spanish
  /\b(?:esta|quedo|queda|ha sido|fue) (?:ya )?(?:confirmad|agendad|programad|reservad|reprogramad|cancelad)[ao]s?\b/u,
  /\bsu cita (?:quedo|queda|esta)\b/u,
  // Folding drops the accent of "reservé" (done), which then reads like "que le reserve" (an offer): not after "que".
  /(?<!\bque )\b(?:le|lo|la) (?:agende|programe|reserve|reprograme|confirme|anote|apunte|agregue|registre|puse)\b/u,
  /(?<!\bque )\b(?:agende|programe|reserve|reprograme|cancele|confirme) su cita\b/u,
  /\b(?:ya|listo,?) (?:esta|quedo) (?:agendad|programad|reservad|confirmad)[ao]\b/u,
  /\b(?:en|a) la lista de espera\b.*\b(?:agregue|anote|puse|quedo|esta)\b|\b(?:agregue|anote|puse)\b.*\blista de espera\b/u,
];

// FD-157: after register_new_patient succeeded this turn, "you're all set up" is true. These phrases, and only these,
// are cut from a reply before its claim is read again. A phrase that runs on into a time or another verb ("all set for
// Tuesday", "set up and booked") is no registration phrase, so it stays and still claims. Bare "you're all set" is how
// a reply says "booked", so it is never cut (REV-156-157). Each lookahead also bars the words an optional tail would
// have taken, so a tail that runs on ("as a new patient for Tuesday") cannot be dropped to leave a shorter phrase.
const REGISTERED: readonly RegExp[] = [
  // English
  /\byou(?:'re| are) (?:now )?(?:all )?set up(?: (?:as an? (?:new )?patient|in our system|with us))?\b(?! (?:for|to|on|at|with|and|in|as)\b)/gu,
  /\b(?:i'?ve|i have|we'?ve|we have|i|we) (?:just |now )?(?:added|put) you (?:as an? (?:new )?patient|(?:in|into|to) our (?:system|records|patient (?:list|records)))\b(?! (?:for|on|at|and)\b)/gu,
  // Spanish
  /(?<!\bque )\b(?:ya )?(?:le|lo|la) (?:agregue|anote|apunte|registre|puse) (?:como (?:nuev[ao] )?paciente(?: nuev[ao])?|en nuestro (?:sistema|registro))\b(?! (?:y|para|nuev[ao])\b)/gu,
];

// Where a registration phrase was cut: a private-use character. Every private-use character is stripped from a reply
// before it is read (PRIVATE_USE), so the only one left is this marker.
const CUT = '\u{F8FF}';

// Private-use characters (U+E000-U+F8FF and planes 15-16): typed by a model inside a word ("boo\u{F8FF}ked") or for a
// space ("See\u{F8FF}you") one would hide that word from every list (REV-157 B5). A reply that carries one is read both
// ways, the character dropped and the character as a space, and either reading that claims refuses it.
const PRIVATE_USE = /\p{Co}+/gu;

// What a booking, a move, a cancellation, a confirmation or a wait list says once done: once the registration phrases
// are cut, any of these left in the reply still refuses it, even where CLAIMS would not read it ("all set up, booked
// for Tuesday").
const DONE_WORDS = /\b(?:booked|scheduled|confirmed|moved|rescheduled|cancell?ed|reserved|wait ?listed)\b|\bwait ?list\b|\b(?:confirmad|agendad|programad|reservad|reprogramad|cancelad)[ao]s?\b|\blista de espera\b/u;

// An arrival or an appointment stated as fact (REV-156-157): left in the reply once the registration phrases are cut,
// it is a booking that did not happen ("You're all set up! See you Tuesday at 9"). An offer of times says none of these.
// FD-157 fix 2 adds the wording the re-review found ("Looking forward to seeing you", "Su cita: martes"). A visit word
// followed by punctuation other than "?" reads as a label for a time ("Your appointment — Tuesday 9:00 AM"); "?" is the
// offer "What day works best for your first visit?".
const VISIT = '(?:appointment|visit|cleaning|exam|check-?up|consult(?:ation)?|spot|slot|booking|reservation)s?';
const ARRIVAL = new RegExp(
  [
    "\\bsee(?:ing)? (?:you|ya)\\b|\\blook(?:ing)? forward to\\b|\\bexpecting you\\b|\\bmeet you\\b|\\bcome in\\b",
    `\\byour (?:[\\w-]+ ){0,2}${VISIT}(?:'s| (?:is|was|has been|will be)\\b|\\s*(?!\\?)[\\p{P}\\p{S}])`,
    `(?<!\\b(?:do|if|when|whether) )\\byou(?:'ve| have)(?: got)? (?:an? |your )(?:[\\w-]+ ){0,2}${VISIT}\\b`,
    "\\bis (?:off|on for)\\b|\\b(?:have|got) you (?:down|on|for|in)\\b|\\bpencil+ed\\b|\\blocked in\\b|\\b(?:is|are|will be) held\\b",
    "\\bkeep (?:[\\w:'-]+ ){1,4}for you\\b|\\b(?:is|it's) yours\\b|\\bready for\\b|\\bit is\\b",
    // Spanish
    "\\b(?:lo|la|le|los|las) (?:esperamos|vemos|veremos)\\b|\\bnos vemos\\b|\\bhasta (?:el|la|manana|entonces)\\b",
    "\\bsu (?:cita|visita|limpieza|consulta|reserva)(?: (?:es|esta|quedo|queda|sera)\\b|\\s*(?!\\?)[\\p{P}\\p{S}])",
    "\\btiene (?:su |una )?cita\\b|\\blist[oa]s? para\\b|\\b(?:pase|venga)\\b",
  ].join('|'),
  'u',
);

// A day, a date or a clock time right after a registration phrase, with only punctuation, a dash or an emoji between:
// "You're all set up – Tuesday 9am" states the visit. "You're all set up! I have Tuesday at 9:00 AM or …" does not.
const DATE_AFTER_CUT = new RegExp(
  `${CUT}[\\s\\p{P}\\p{S}]*(?:(?:on|for|at|this|next|the|el|la|para|este|a las) )*` +
    '(?:\\d|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun|today|tonight|tomorrow' +
    '|jan(?:uary)?|feb(?:ruary)?|march|apr(?:il)?|may \\d|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|noon' +
    '|lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\\b)',
  'u',
);

// The mirror: a time right before a registration phrase ("Tuesday at 9:00 AM — you're all set up!"). Refused even with a
// question after it, which an offer of one time would otherwise pass ("… all set up! Any questions?").
const DATE_BEFORE_CUT = new RegExp(
  '(?:\\d(?: ?[ap]\\.? ?m\\b)?|\\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun|today|tonight|tomorrow' +
    '|noon|morning|afternoon|evening|o\'?clock|[ap]\\.? ?m|lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana|tarde|noche)\\b)' +
    `[\\s\\p{P}\\p{S}]*${CUT}`,
  'u',
);

// A time in a reply: a weekday, a month, a date, a clock time, a time in words, today or tomorrow, a relative date
// (FD-157 fix 2). One global pattern, read left to right; each match's group names its kind, and `num` is a bare number
// or number word that only counts as a mention. A month name needs a day number or "in", "of", "en", "de" next to it:
// "Jan", "April" and "Abril" are also first names.
const TIME_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const ES_HOUR = '(?:una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)';
const MERIDIEM = '[ap]\\.? ?m\\b\\.?';
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|march|apr(?:il)?|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre';
const MENTION = new RegExp(
  [
    `(?<rel>\\b(?:(?:next|this|coming|following) (?:week(?:end)?|month)|in (?:an?|one|two|three|four|five|six|seven|a few|a couple(?: of)?|\\d{1,2}) (?:days?|weeks?|months?)` +
      `|(?:proxima|siguiente|esta) semana|semana (?:que viene|proxima)|fin de semana|dentro de|en (?:\\d{1,2}|un|una|dos|tres|unos|unas|pocos|un par de) (?:dias|semanas|meses))\\b)`,
    `(?<date>\\b(?:\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?|\\d{4}-\\d{2}-\\d{2}|(?:${MONTH}|may|mar) \\d{1,2}(?:st|nd|rd|th)?\\b|(?:in|of|early|late|mid-?) (?:${MONTH})\\b` +
      `|(?:\\d{1,2} de|en|de|este|el proximo) (?:${MES})\\b|\\d{1,2}(?:st|nd|rd|th)\\b|(?:the|el|dia) \\d{1,2}\\b(?![:\\d])))`,
    `(?<clock>\\b(?:\\d{1,2}:\\d{2}(?: ?${MERIDIEM})?|\\d{1,2} ?${MERIDIEM}|(?:at|by|around|from) (?:\\d{1,2}\\b(?![:\\d])|${TIME_WORD}\\b)` +
      `|${TIME_WORD} (?:o'?clock\\b|${MERIDIEM}|thirty\\b|fifteen\\b|forty-five\\b)|(?:a|para|desde) las? (?:\\d{1,2}\\b(?![:\\d])|${ES_HOUR}\\b)` +
      `|(?:noon|midnight|o'?clock|mediodia|medianoche)\\b))`,
    '(?<day>\\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun|today|tonight|tomorrow|tmrw' +
      '|lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana)s?\\b)',
    '(?<part>\\b(?:morning|afternoon|evening|tarde|noche)s?\\b)',
    `(?<num>(?<![+\\d.,:/-])\\b\\d{1,2}\\b(?![\\d:/-])|\\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\b)`,
  ].join('|'),
  'gu',
);

// Between two times, what makes them two choices: "or" (or "o"), or a comma, a semicolon or a new line (an option per
// line, a bullet allowed), each with an optional "on", "at", "el"...
const LINK = '(?:(?:on|at|for|the|el|la|las|los|a|para|de|this|next|este|esta)\\s+)*';
const OR_GAP = new RegExp(`^[\\s\\p{P}\\p{S}]*\\b(?:or|o|u)\\s+${LINK}$`, 'u');
const LIST_GAP = new RegExp(`^[^\\S\\n]*(?:[,;/|]|\\n)[\\s\\p{P}\\p{S}]*${LINK}$`, 'u');

/**
 * The reply names a time (FD-157 fix 2) and does not offer it: after a registration that is how a booking that never
 * happened reads ("You're all set up! Looking forward to Tuesday at 9"). An offer is a "?" ending the sentence that
 * names the last time, or two or more different times given as choices. "Here are", "I have" or "tengo" with one time is no offer. `lines` is the
 * folded reply with its line breaks kept, so an option per line still reads as a list.
 */
function statesTime(lines: string): boolean {
  const found = [...lines.matchAll(MENTION)].map((m) => {
    const kind = Object.entries(m.groups ?? {}).find(([, v]) => v !== undefined)?.[0] ?? 'num';
    return { kind, text: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length };
  });
  const last = found.at(-1);
  if (last === undefined) return false;
  // One time is an offer only when a "?" ends the sentence that names it: "Would Tuesday at 9 work?" asks, while
  // "Looking forward to Tuesday at 9! Any questions?" states it (FD-157 fix 2b). "Dr." ends no sentence, and a time's
  // own last dot ("9:00 AM.", "a. m.") ends one only when more words follow it before the "?".
  const q = lines.indexOf('?', last.end);
  const tail = lines.slice(last.text.endsWith('.') ? last.end - 1 : last.end, q).replace(/\b(?:dr|mr|mrs|ms|st)\./gu, '');
  const asks = q >= 0 && !/[.!\n](?=\s*\S)/u.test(tail);
  // Group the times into choices. "or" always starts a new one. A comma or a new line starts one only where a kind
  // repeats, so "Tuesday, Nov 17 at 9:00 AM" stays one choice and "Tuesday at 9:00 AM, Wednesday at 2:00 PM" is two.
  const choices: { kinds: Set<string>; texts: string[] }[] = [];
  let prevEnd = -1;
  for (const f of found) {
    const cur = choices.at(-1);
    const gap = prevEnd < 0 ? '' : lines.slice(prevEnd, f.start);
    const fresh =
      cur === undefined || (gap.length <= 40 && (OR_GAP.test(gap) || (LIST_GAP.test(gap) && cur.kinds.has(f.kind))));
    if (fresh) choices.push({ kinds: new Set([f.kind]), texts: [f.text] });
    else {
      cur.kinds.add(f.kind);
      cur.texts.push(f.text);
    }
    prevEnd = f.end;
  }
  return !asks && new Set(choices.map((c) => c.texts.join(' '))).size < 2;
}

/**
 * The reply says something was done — booked, moved, cancelled, confirmed, wait-listed, requested. `registered`: a
 * register_new_patient succeeded this turn, so its own wording is no claim (FD-157); anything else the reply claims is.
 */
export function claimsCompletion(reply: string, o: { registered?: boolean } = {}): boolean {
  const readings = [...new Set([reply.replace(PRIVATE_USE, ''), reply.replace(PRIVATE_USE, ' ')])];
  if (!readings.some((r) => CLAIMS.some((re) => re.test(foldText(r))))) return false;
  if (o.registered !== true) return true;
  return readings.some(claimsBesideRegistration);
}

/** One reading of a reply after a registration this turn: what is left once its registration phrases are cut. */
function claimsBesideRegistration(plain: string): boolean {
  const rest = REGISTERED.reduce((s, re) => s.replace(re, ` ${CUT} `), foldText(plain));
  if (CLAIMS.some((re) => re.test(rest)) || DONE_WORDS.test(rest) || ARRIVAL.test(rest)) return true;
  if (DATE_AFTER_CUT.test(rest) || DATE_BEFORE_CUT.test(rest)) return true;
  // When in doubt, refuse: any time the reply names, before or after the phrase, must read as an offer.
  return statesTime(plain.split(/\r\n?|[\n\u0085\u2028\u2029]/u).map(foldText).join('\n'));
}

const MEDIA_WORDS =
  /\b(?:photos?|pictures?|pics?|images?|videos?|files?|attachments?|attached|documents?|screenshots?|voice ?notes?|recordings?|audios?|fotos?|imagen(?:es)?|archivos?|documentos?|adjuntos?|adjunta|capturas?|notas? de voz)\b/u;

/** The reply names an attachment of some kind: blocked when the patient sent media the assistant cannot open. */
export function mentionsMedia(reply: string): boolean {
  return MEDIA_WORDS.test(foldText(reply));
}
