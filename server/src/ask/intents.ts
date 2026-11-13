// Intents (plan FD-59, pure): the suggestion chips and a few plain phrasings run a tool with no model choosing it.
// Anything else is a free question, and routing a free question is the model's job (or, with no key, a search). The
// patterns are strict on purpose: a question that merely starts like a chip ("find out why …", "who is waiting longest
// and why") is not one.

export interface Intent {
  tool: string;
  input: Record<string, unknown>;
}

const TODAY = [
  /^(?:summari[sz]e|recap|sum up) (?:today|my day|the day|this morning)$/,
  /^(?:give me )?(?:a |the )?(?:summary|recap) of (?:today|my day|the day)$/,
  /^how(?:'s| is) (?:today|the day|my day) (?:going|looking)$/,
  /^today(?:'s)? (?:summary|recap)$/,
];
const WAITING = [/^who(?:'s| is) waiting(?: for (?:a|an) (?:reply|answer|response|person))?$/, /^who needs (?:a |an )?(?:reply|answer|response|person|me|us|help|attention)$/];
const HUDDLE = [/^(?:what(?:'s| is) in |show (?:me )?|open |read )?the (?:morning )?huddle$/, /^morning huddle$/];
const WORKFLOWS = [/^how are (?:my|the|our) workflows doing$/, /^workflows? status$/];
// FD-60: makes the waitlist proposal (nothing runs before the OK). It takes no input: code picks every recipient.
const TEXT_WAITLIST = /^text (?:the )?waitlist(?: patients)?$/;
// "find Maribel Quenby", "find patient 555-0142", "look up Odile", and the chip's bare "Find a patient".
const FIND = /^(?:find|look up|lookup|search for)(?: (?:a|the))?(?: patients?)?(?: (?:named|called))?(?: (.+))?$/i;

// Words a name or a phone number never holds: a remainder with one is a question, not a lookup.
const NOT_A_NAME = new Set(
  ('out time times slot slots me my all every any how why what when where who which whose that with without about for overdue due recall appointment appointments visit visits ' +
    'patients today tomorrow yesterday next last by in on at is are was were and or to of from the has have had it this these those there their them they').split(' '),
);
const NAME_TOKEN = /^[\p{L}\p{M}'.-]+$/u;
const PHONE_TOKEN = /^[\d()+.-]{4,}$/;

/** The query of a "find …" phrasing, or null when what follows is not a name or a phone number. */
function lookupOf(rest: string | undefined): string | null {
  const query = (rest ?? '').trim();
  if (query === '') return '';
  const tokens = query.split(/\s+/);
  if (tokens.length > 3 || query.length > 60) return null;
  if (tokens.length === 1 && PHONE_TOKEN.test(query)) return query;
  if (tokens.some((t) => !NAME_TOKEN.test(t) || NOT_A_NAME.has(t.toLowerCase()))) return null;
  return query;
}

/** The tool a question runs by itself, with its input, or null: a free question. */
export function matchIntent(q: string): Intent | null {
  const text = q
    .replace(/[‘’]/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?!.,;:\s]+$/, '');
  if (text === '') return null;
  const lower = text.toLowerCase();
  if (TODAY.some((r) => r.test(lower))) return { tool: 'today_summary', input: {} };
  if (WAITING.some((r) => r.test(lower))) return { tool: 'who_is_waiting', input: {} };
  if (HUDDLE.some((r) => r.test(lower))) return { tool: 'huddle', input: {} };
  if (WORKFLOWS.some((r) => r.test(lower))) return { tool: 'workflow_status', input: {} };
  if (TEXT_WAITLIST.test(lower)) return { tool: 'propose_text_waitlist', input: {} };
  const find = FIND.exec(text);
  if (find) {
    const query = lookupOf(find[1]);
    if (query !== null) return { tool: 'find_patients', input: { query } };
  }
  return null;
}
