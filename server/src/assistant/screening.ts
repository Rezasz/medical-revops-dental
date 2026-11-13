// The "Emergency or broken tooth" screening's red-flag question (FD-129 item 1a; consultant consult 5, amendment B;
// PM consult 41). The engine sends the question as a fixed text (texts.ts), and the answer is read here, in code, so the
// 911 on a red-flag yes never rests on the model. Everything here is pure: it reads only the history, the turn's texts
// and the time it is given, never the store or the clock, so a Playground session plays it as a conversation does.

import type { AuthorKind, MessageRow } from '../contracts.js';
import { foldText } from './guardrails/fold.js';
import { messageText } from './prompt.js';
import { fixedText } from './texts.js';

export const SCREENING_SCENARIO = 'emergency_broken_tooth';
/** A screening stays open this long after its question, unless staff write first. */
export const SCREENING_WINDOW_MS = 24 * 3_600_000;

export type ScreeningAnswer = 'yes' | 'no' | 'unclear';

const LANGS = ['en', 'es'] as const;
const QUESTIONS = (['screening_red_flags', 'screening_red_flags_again'] as const).flatMap((key) =>
  LANGS.map((lang) => ({ again: key === 'screening_red_flags_again', lang, text: fixedText(key, lang) })),
);
const STAFF: ReadonlySet<AuthorKind> = new Set(['staff', 'break_glass', 'business_phone']);

/** A message that reached, or is reaching, the patient: what historyMessages shows the model as said. */
const seen = (m: MessageRow): boolean =>
  (m.kind === 'message' || m.kind === 'call_turn') && m.direction === 'out' && m.delivery !== 'blocked' && m.delivery !== 'failed';

/** The red-flag question this message is, alone or under its greeting (policy.ts withGreeting's blank line). */
function questionIn(m: MessageRow): { again: boolean; lang: 'en' | 'es' } | null {
  if (!seen(m)) return null;
  const q = QUESTIONS.find((x) => m.body === x.text || m.body.endsWith(`\n\n${x.text}`));
  return q ? { again: q.again, lang: q.lang } : null;
}

const lastIndex = (history: readonly MessageRow[], test: (m: MessageRow) => boolean): number => {
  for (let i = history.length - 1; i >= 0; i--) if (test(history[i]!)) return i;
  return -1;
};

/**
 * The red-flag question, when it is the newest message the patient could see (history oldest first). The patient's
 * answers after it keep it; any later message to the patient closes it: a staff reply, or the assistant's next message.
 */
export function redFlagQuestion(history: readonly MessageRow[]): { again: boolean; lang: 'en' | 'es' } | null {
  const i = lastIndex(history, seen);
  return i < 0 ? null : questionIn(history[i]!);
}

const within = (m: MessageRow, nowMs: number): boolean => nowMs - Date.parse(m.created_at) < SCREENING_WINDOW_MS;
const fromStaff = (m: MessageRow): boolean => seen(m) && STAFF.has(m.author_kind);

/** A red-flag question went out within the window, and no staff message to the patient came after it. */
export function screeningOpen(history: readonly MessageRow[], nowMs: number): boolean {
  const asked = lastIndex(history, (m) => questionIn(m) !== null);
  if (asked < 0 || !within(history[asked]!, nowMs)) return false;
  return !history.slice(asked + 1).some(fromStaff);
}

/**
 * What the patient wrote while the screening could be open: their messages in the history inside the window and after
 * the newest staff message, then this turn's texts. Never the practice's own messages: the question names every red
 * flag, and would read as one.
 */
export function screeningAnswers(history: readonly MessageRow[], texts: readonly string[], nowMs: number): string[] {
  const staff = lastIndex(history, fromStaff);
  const theirs = history
    .slice(staff + 1)
    .filter((m) => (m.kind === 'message' || m.kind === 'call_turn') && m.direction === 'in' && within(m, nowMs))
    .map(messageText);
  return [...theirs, ...texts];
}

/**
 * The answers as one text for the code detectors. Each message is its own clause: the fever negation is a one-word
 * lookbehind ("no fever"), and a comma between messages keeps a bare "No" from negating the next message's "fever",
 * as a line break would once folded to a space.
 */
export function joinAnswers(texts: readonly string[]): string {
  return texts
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .join(', ');
}

// ───────────── the answer ─────────────
// Words are written folded (fold.ts): lowercase, no accents, straight apostrophes. When in doubt the answer is
// unclear, never no: an unclear answer is asked again, and a second one counts as a yes. Add words only on that side.

const YES_WORDS = ['yes', 'yeah', 'yea', 'yep', 'yup', 'affirmative', 'claro', 'correcto'];
const UNSURE = [
  'not sure', 'unsure', 'no idea', "don't know", 'dont know', 'do not know', 'idk', 'maybe', 'not certain',
  'no se', 'no lo se', 'no estoy seguro', 'no estoy segura', 'quizas', 'tal vez',
];
const NO_WORDS = ['no', 'nope', 'nah', 'none', 'nothing', 'not', 'neither', 'nada', 'ninguno', 'ninguna', 'ningun', 'tampoco'];

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsRe = (words: readonly string[]): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'u');
const YES_RE = wordsRe(YES_WORDS);
const UNSURE_RE = wordsRe(UNSURE);
// "Sí", precomposed or with a combining accent, read before folding takes the accent off: folded, "si" is also "if".
const ACCENTED_SI = /(?<!\p{L})s(?:\u00ed|i\u0301)(?!\p{L})/u;

const firstWord = (folded: string): string => /[\p{L}\p{N}']+/u.exec(folded)?.[0] ?? '';
const only = (folded: string): string => folded.replace(/[^\p{L}\p{N}]/gu, '');

function isYes(text: string): boolean {
  if (ACCENTED_SI.test(text.replace(/\p{Cf}+/gu, '').toLowerCase())) return true;
  const folded = foldText(text);
  return YES_RE.test(folded) || firstWord(folded) === 'si' || only(folded) === 'y' || only(folded) === 's';
}

function isNo(text: string): boolean {
  const folded = foldText(text);
  return NO_WORDS.includes(firstWord(folded)) || only(folded) === 'n';
}

/** The answer to the red-flag question: a yes in any message, then a don't-know in any, then a no that opens the turn. */
export function readAnswer(texts: readonly string[]): ScreeningAnswer {
  if (texts.some(isYes)) return 'yes';
  if (texts.some((t) => UNSURE_RE.test(foldText(t)))) return 'unclear';
  if (texts[0] !== undefined && isNo(texts[0])) return 'no';
  return 'unclear';
}
