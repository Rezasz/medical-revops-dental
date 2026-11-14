// The setup page's pure parts (plan FD-40): which fix links to show, the persona's and the hours' checks (the server's
// rules, so a mistake is shown before the save and the server stays the judge), the score's tone, and small helpers.

import { DISCLOSURE_PHRASE, PERSONA_LIMITS, type PersonaInput, type PracticeProfile, type SetupCheckView, type Weekday } from '@contracts';
import { matchPath } from '../../app/router';

type Fix = { path: string; label: string };

/** The check's fix link, or null when nothing fixes it or no route of this build (for this role) serves its path. */
export function fixLink(c: Pick<SetupCheckView, 'fix'>, patterns: string[]): Fix | null {
  if (!c.fix) return null;
  const path = c.fix.path.split('#')[0] ?? '';
  return patterns.some((pattern) => matchPath(pattern, path) !== null) ? c.fix : null;
}

const L = PERSONA_LIMITS;

/** Checked as the server checks: trimmed first, then 1 to `max` characters. */
function lineError(value: string, max: number): string | null {
  const n = value.trim().length;
  if (n === 0) return 'Required.';
  return n > max ? `At most ${max} characters.` : null;
}

const SAYS_IT = 'Say that it is a virtual assistant.';
const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ');

/** Field errors by the server's own field paths (`greetings.text`, `guidelines.0`). The outbound checks stay the server's. */
export function personaErrors(p: PersonaInput): Partial<Record<string, string>> {
  const errors: Partial<Record<string, string>> = {};
  const set = (field: string, error: string | null): void => {
    if (error) errors[field] = error;
  };
  set('name', lineError(p.name, L.name));
  set('job', lineError(p.job, L.job));
  if (p.guidelines.length === 0) errors.guidelines = 'Add at least one guideline.';
  else if (p.guidelines.length > L.guidelines) errors.guidelines = `At most ${L.guidelines} guidelines.`;
  p.guidelines.forEach((g, i) => set(`guidelines.${i}`, lineError(g, L.guideline)));
  set('human_name', lineError(p.human_name, L.human_name));
  set('greetings.text', lineError(p.greetings.text, L.text));
  set('greetings.chat', lineError(p.greetings.chat, L.chat));
  set('greetings.after_hours', lineError(p.greetings.after_hours, L.after_hours));
  // The text and chat greetings say what the sender is (spec §11); the length error, if any, is the one shown first.
  for (const k of ['text', 'chat'] as const) {
    if (!errors[`greetings.${k}`] && !squash(p.greetings[k]).includes(DISCLOSURE_PHRASE)) errors[`greetings.${k}`] = SAYS_IT;
  }
  return errors;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** One message per weekday whose hours the server would refuse: a time that is not HH:MM, or a close that is not after the open. */
export function hoursErrors(h: PracticeProfile['hours']): Partial<Record<Weekday, string>> {
  const errors: Partial<Record<Weekday, string>> = {};
  for (const day of Object.keys(h) as Weekday[]) {
    const range = h[day];
    if (range === null) continue;
    if (!TIME.test(range.open) || !TIME.test(range.close)) errors[day] = 'Use times like 09:00.';
    else if (range.open >= range.close) errors[day] = 'Close after it opens.';
  }
  return errors;
}

export function scoreTone(score: number): 'success' | 'warning' | 'danger' {
  return score >= 80 ? 'success' : score >= 50 ? 'warning' : 'danger';
}

const OUTBOUND_PHRASES: Record<string, string> = {
  amount: 'a price',
  diagnosis: 'a diagnosis',
  necessity: 'a claim that treatment is needed',
  guarantee: 'a promised outcome',
  impersonation: 'speaking as a person',
};

/**
 * What the persona route's refusals name, as a message per field: `invalid: a, b`, `greetings.text, greetings.chat`
 * (disclosure) and `greetings.chat: amount, impersonation; …` (outbound checks). Anything else names no field.
 */
export function serverFieldErrors(code: string, message: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (code === 'invalid_request' && message.startsWith('invalid: ')) {
    for (const field of message.slice('invalid: '.length).split(', ')) out[field] = 'Not accepted.';
  } else if (code === 'greeting_disclosure') {
    for (const field of message.split(', ')) out[field] = SAYS_IT;
  } else if (code === 'greeting_unsafe') {
    for (const part of message.split('; ')) {
      const [field, keys] = part.split(': ');
      if (!field || !keys) continue;
      const phrases = keys.split(', ').map((k) => OUTBOUND_PHRASES[k] ?? k);
      out[field] = `Held by the outbound checks: ${phrases.join(', ')}.`;
    }
  }
  return out;
}

export const SECTION_TITLES: Record<'who' | 'greetings', string> = { who: 'Who it is', greetings: 'What it says first' };

const WHO_LABELS: Record<string, string> = { name: 'Name', job: 'Job', human_name: 'Human contact' };
const GREETING_LABELS: Record<string, string> = { 'greetings.text': 'Text greeting', 'greetings.chat': 'Chat greeting', 'greetings.after_hours': 'After hours' };

/** What the page calls a field the server named by path, and the section that holds it; an unknown path is its own label. */
export function fieldLabel(path: string): { label: string; section: 'who' | 'greetings' | null } {
  const who = WHO_LABELS[path];
  if (who) return { label: who, section: 'who' };
  const greeting = GREETING_LABELS[path];
  if (greeting) return { label: greeting, section: 'greetings' };
  const guideline = /^guidelines\.(\d+)$/.exec(path);
  if (guideline) return { label: `Guideline ${Number(guideline[1]) + 1}`, section: 'who' };
  return { label: path, section: null };
}

const joinLabels = (labels: string[]): string => (labels.length < 2 ? (labels[0] ?? '') : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`);

/**
 * A refusal's fields split for one section: the fields `own` accepts stay beside their inputs; the rest belong to a
 * section on the page that is not showing them (the route checks every section at once), so one message says so.
 */
export function refusalFor(fields: Record<string, string>, own: (path: string) => boolean): { fields: Record<string, string>; message: string | null } {
  const mine: Record<string, string> = {};
  const others = Object.keys(fields).filter((path) => {
    if (own(path)) mine[path] = fields[path] as string;
    return !own(path);
  });
  if (others.length === 0) return { fields: mine, message: null };
  const labelled = others.map(fieldLabel);
  const sections = new Set(labelled.map((l) => l.section));
  const section = sections.size === 1 ? [...sections][0] : null;
  const where = section ? ` in \u201C${SECTION_TITLES[section]}\u201D` : '';
  return { fields: mine, message: `Not saved. ${joinLabels(labelled.map((l) => l.label))}${where} would no longer pass: ${fields[others[0] as string]}` };
}

/** `list` with the item at `from` moved one place up (-1) or down (1); unchanged at either end. */
export function moveItem<T>(list: T[], from: number, direction: -1 | 1): T[] {
  const to = from + direction;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

/** 00:00, 00:15 … 23:45: the opening-hours selects. */
export const QUARTER_HOURS: string[] = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);

/** A typed phone number as the server stores it: +1 and ten digits for a US number. Anything else is left to the server to judge. */
export function toE164(text: string): string {
  const t = text.trim();
  const digits = t.replace(/\D/g, '');
  if (digits === '') return '';
  if (t.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits;
}

/** A calendar date before `today` (both YYYY-MM-DD, in the practice's calendar). */
export const isPastDate = (date: string, today: string): boolean => date < today;
