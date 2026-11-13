// The public reply check (FD-70, M5b C2): what the practice may not say in public about a person who is usually its
// patient. Pure: it reads only its text and the names it is handed. Every phrase is matched on FD-27's `foldText`, as a
// whole word or run of words, in English and Spanish. `reputation/draft.ts`' `publicReplyHits` adds FD-27's
// `detectOutbound` and reads the staff names; drafting and posting both enforce it, and nothing overrides it.

import type { OutboundKey } from './detect.js';
import { foldText } from './fold.js';

export type PublicRule = 'patient_relationship' | 'treatment' | 'billing' | 'staff_name' | 'visit_time';
export type PublicCheckKey = PublicRule | OutboundKey;

export const PUBLIC_RULES: readonly PublicRule[] = ['patient_relationship', 'treatment', 'billing', 'staff_name', 'visit_time'];

export const PUBLIC_CHECK_LABELS: Readonly<Record<PublicCheckKey, string>> = {
  patient_relationship: 'Confirms they are a patient',
  treatment: 'Mentions treatment',
  billing: 'Mentions billing',
  staff_name: 'Names a staff member',
  visit_time: 'Mentions when they visited',
  amount: 'Mentions a price',
  diagnosis: 'Mentions a diagnosis',
  necessity: 'Says treatment is needed',
  guarantee: 'Makes a promise',
  impersonation: 'Claims to be a person',
};

// Folded spellings (lower case, no accents). One phrase per line.
const PATIENT_RELATIONSHIP: readonly string[] = [
  'your visit',
  'your appointment',
  'your treatment',
  'your procedure',
  'your care',
  'your dentist',
  'your hygienist',
  'your provider',
  'your doctor',
  'your last',
  'your next',
  "your child's",
  'our patient',
  'as a patient',
  'a patient of ours',
  'welcome back',
  'see you again',
  'see you next',
  'when you came in',
  'while you were here',
  'we treated',
  'we saw you',
  'su cita',
  'su visita',
  'su tratamiento',
  'nuestro paciente',
  'nuestra paciente',
  'lo atendimos',
  'la atendimos',
  'cuando vino',
];

const TREATMENT: readonly string[] = [
  'cleaning',
  'deep cleaning',
  'crown',
  'filling',
  'root canal',
  'implant',
  'extraction',
  'wisdom tooth',
  'wisdom teeth',
  'invisalign',
  'aligner',
  'braces',
  'whitening',
  'veneer',
  'bridge',
  'denture',
  'x-ray',
  'x ray',
  'xray',
  'scaling',
  'periodontal',
  'sedation',
  'anesthesia',
  'numbing',
  'cavity',
  'cavities',
  'your teeth',
  'your tooth',
  'your gums',
  'limpieza',
  'corona',
  'empaste',
  'endodoncia',
  'implante',
  'extraccion',
  'extracciones',
  'muela',
  'frenos',
  'blanqueamiento',
  'radiografia',
  'anestesia',
  'caries',
];

const BILLING: readonly string[] = [
  'your bill',
  'your balance',
  'your statement',
  'your payment',
  'your insurance',
  'your coverage',
  'your claim',
  'your copay',
  'your account',
  'your estimate',
  'you were billed',
  'you were charged',
  'we charged',
  'we billed',
  'refund',
  'deductible',
  'collections',
  'su factura',
  'su saldo',
  'su seguro',
  'su pago',
  'reembolso',
  'le cobramos',
];

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DIAS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const VISIT_TIME: readonly string[] = [
  'yesterday',
  'this morning',
  'this afternoon',
  'last week',
  'last time',
  ...WEEKDAYS.map((d) => `on ${d}`),
  'ayer',
  'esta manana',
  'esta tarde',
  'la semana pasada',
  'la ultima vez',
  ...DIAS.map((d) => `el ${d}`),
];

const MONTHS =
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const MESES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre';
const VISIT_TIME_PATTERNS: readonly RegExp[] = [
  // a month followed by a day: "March 3", "mar. 3rd"; and Spanish "3 de marzo"
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?![\\p{L}\\p{N}])`, 'u'),
  new RegExp(`(?<![\\p{L}\\p{N}])\\d{1,2}\\s+de\\s+(?:${MESES})(?![\\p{L}\\p{N}])`, 'u'),
  // a clock time: "10:30", "3 pm", "9am", "10:30 a.m."
  /(?<![\p{L}\p{N}:])\d{1,2}:\d{2}(?![\p{N}])/u,
  /(?<![\p{L}\p{N}])\d{1,2}\s?(?:a\.?m\.?|p\.?m\.?)(?![\p{L}])/u,
];

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A Spanish phrase's plural changes its first word too: "su cita" is "sus citas", "lo atendimos" is "los atendimos", "le
// cobramos" is "les cobramos". "nuestro" is left out: "nuestros pacientes" is generic copy.
const PLURAL_LEAD: Readonly<Record<string, string>> = { su: 'sus', lo: 'los', la: 'las', le: 'les' };
// After a Spanish lead each noun and adjective agrees in number ("las semanas pasadas", "las ultimas veces"); the optional
// ending leaves a verb as it is ("los atendimos").
const pluralWord = (w: string): string => (w.endsWith('z') ? `${w.slice(0, -1)}(?:z|ces)` : `${w}(?:s|es)?`);

/**
 * A whole-word pattern for a folded phrase; with `plural`, its last word also takes +s or +es ("your visits", "root
 * canals"), and after a Spanish lead word every word does ("sus citas"). Words are `gap` apart. An apostrophe right
 * after a letter or digit is inside a word, so "brien" is not looked for in "o'brien"; one that opens a quote ('your
 * visit', which `foldText` makes of ‘your visit’) does not hide the phrase.
 */
function phrasePattern(phrase: string, plural: boolean, gap = '\\s+'): RegExp {
  const words = phrase.split(' ').map(escape);
  const lead = PLURAL_LEAD[words[0] ?? ''];
  const spanish = plural && words.length > 1 && lead !== undefined;
  const body = spanish ? [`(?:${words[0]}|${lead})`, ...words.slice(1).map(pluralWord)].join(gap) : words.join(gap);
  const suffix = plural && !spanish ? '(?:s|es)?' : '';
  return new RegExp(`(?<![\\p{L}\\p{N}])(?<![\\p{L}\\p{N}]')${body}${suffix}(?![\\p{L}\\p{N}])`, 'gu');
}

// The contract keeps "our patient" singular: "our patients" is how a practice speaks of its patients in general. So in
// Spanish: "nuestros pacientes", "nuestras pacientes".
const SINGULAR_ONLY: ReadonlySet<string> = new Set(['our patient', 'nuestro paciente', 'nuestra paciente']);
const compile = (list: readonly string[], plural: boolean): RegExp[] => list.map((p) => phrasePattern(p, plural && !SINGULAR_ONLY.has(p)));
const RULE_PATTERNS: Readonly<Record<Exclude<PublicRule, 'staff_name'>, readonly RegExp[]>> = {
  patient_relationship: compile(PATIENT_RELATIONSHIP, true),
  treatment: compile(TREATMENT, true),
  billing: compile(BILLING, true),
  visit_time: [...compile(VISIT_TIME, true), ...VISIT_TIME_PATTERNS.map((r) => new RegExp(r.source, `${r.flags}g`))],
};

/**
 * A staff name is a word-run: words of letters, digits, apostrophes and hyphens ("o'brien", "mary-ann"). Any other
 * character is a gap between words, in the name ("st. john", "smith, jr.") and in the text ("St.John", "St John").
 */
const NAME_GAP = /[^\p{L}\p{N}'-]+/gu;
const NAME_GAP_IN_TEXT = "[^\\p{L}\\p{N}'-]+";
const nameWords = (name: string): string => foldText(name).replace(NAME_GAP, ' ').trim();
const STAFF_NAME = /^[\p{L}\p{N}'-]+(?: [\p{L}\p{N}'-]+)*$/u;

/** Every match of the patterns in the text, in order of position, each once. */
function matchesOf(patterns: readonly RegExp[], folded: string): string[] {
  const found: { at: number; text: string }[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const m of folded.matchAll(pattern)) found.push({ at: m.index, text: m[0] });
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map((f) => f.text))];
}

/** The display name's first word when it is 2 to 20 letters ("Jen" of "Jen R."); otherwise null. */
export function greetNameOf(author: string): string | null {
  const first = author.trim().split(/\s+/)[0] ?? '';
  return /^\p{L}{2,20}$/u.test(first) ? first : null;
}

/**
 * The public rules' hits in `text`, rule by rule, each distinct match once. `staffNames` are active staff members'
 * first and last names and the providers' names; a name of fewer than 3 letters is not looked for, and one equal to
 * `greetName` is dropped (greeting the reviewer by their first word is allowed).
 */
export function checkPublicText(text: string, ctx: { staffNames: readonly string[]; greetName: string | null }): { key: PublicRule; match: string }[] {
  const folded = foldText(text);
  if (!folded) return [];
  const greet = ctx.greetName === null ? null : foldText(ctx.greetName);
  const names = [...new Set(ctx.staffNames.map(nameWords))].filter((n) => STAFF_NAME.test(n) && n.replace(/ /g, '').length >= 3 && n !== greet);
  const hits: { key: PublicRule; match: string }[] = [];
  for (const key of PUBLIC_RULES) {
    const patterns = key === 'staff_name' ? names.map((n) => phrasePattern(n, false, NAME_GAP_IN_TEXT)) : RULE_PATTERNS[key];
    for (const match of matchesOf(patterns, folded)) hits.push({ key, match });
  }
  return hits;
}
