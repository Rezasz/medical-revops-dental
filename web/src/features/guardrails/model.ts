import type { CustomGuardrailView, GuardrailCardView, GuardrailsResponse, TryHit } from '@contracts';

type Lang = GuardrailsResponse['languages'][number];

// The Guardrails page's words (plan FD-38), kept pure so they are tested without a browser.

const LANG_NAMES: Record<Lang, string> = { en: 'English', es: 'Spanish' };

// The labels of the code checks, as "Checked in code" lists them. An inbound hit uses its card's title instead.
const IN_LABELS: Record<string, string> = {
  emergency: 'Emergencies',
  person_request: 'A person on request',
  complaint: 'Complaints',
  prescription: 'Prescriptions',
  money: 'Money',
};
const OUT_LABELS: Record<string, string> = {
  amount: 'Amount',
  diagnosis: 'Diagnosis',
  necessity: '“You need” + a treatment',
  guarantee: 'Coverage or result promise',
  impersonation: 'Claiming to be a person',
};

// The server's blocked_reply message in English (assistant/guardrails/messages.ts): what a held reply is replaced with.
const BLOCKED_REPLY = 'Let me get a team member to help with that — someone will reply here shortly.';

export const NO_HIT = "No code check fires. The assistant's classifier still reads every message — this box tries the code checks only.";

/** "English and Spanish", "English". */
export function languageList(langs: readonly Lang[]): string {
  const names = langs.map((l) => LANG_NAMES[l]);
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function leadLine(langs: readonly Lang[]): string {
  return `These apply to every scenario and every channel. Code checks every message in and every reply out, in ${languageList(langs)}.`;
}

/** A card's footer in parts, so the page can set the team name in bold. `missing`: the card's team does not exist. */
export function footerParts(c: GuardrailCardView): { before: string; team: string | null; after: string; missing: boolean } {
  if (c.team_key === null) return { before: 'A rule in the prompt', team: null, after: '', missing: false };
  if (c.team === null) return { before: `No “${c.team_key}” team — add it in Inbox settings.`, team: null, after: '', missing: true };
  const notes = [
    c.priority === 'urgent' ? 'urgent' : c.priority === 'high' ? 'high priority' : null,
    c.pauses_assistant ? 'pauses the assistant' : null,
    c.this_week === null ? null : `${c.this_week} this week`,
  ].filter((n) => n !== null);
  return { before: 'Hands off to ', team: c.team.name, after: notes.map((n) => ` · ${n}`).join(''), missing: false };
}

// The server's limits on a rule and a title (assistant/settings.ts): one line, not empty, at most this long.
export const RULE_MAX = 300;
export const TITLE_MAX = 60;

/** A line break typed or pasted into a rule becomes a space: a rule is one line of the assistant's prompt. */
const LINE_BREAKS = /\s*[\r\n\v\f\u0085\u2028\u2029]+\s*/g;
export const oneLine = (text: string): string => text.replace(LINE_BREAKS, ' ');

/** Why a rule or a title cannot be saved, or null when it can. */
export function textProblem(text: string, max: number): string | null {
  const t = text.trim();
  if (t === '') return 'Write something first.';
  if (/[\r\n\v\f\u0085\u2028\u2029]/.test(t)) return 'Keep it to one line.';
  if (t.length > max) return `At most ${max} characters; this is ${t.length}.`;
  return null;
}

/** A card of the practice's own: who it hands off to, or that it is a rule in the prompt, or the missing team. */
export function customFooter(c: CustomGuardrailView): string {
  if (c.team_key === null) return 'A rule in the prompt';
  if (c.team === null) return `No “${c.team_key}” team — the assistant will not hand off. Pick another team.`;
  return `Hands off to ${c.team.name}`;
}

/** 'Hands off to Billing · 23 this week', 'A rule in the prompt', or the missing team. */
export function cardFooter(c: GuardrailCardView): string {
  const p = footerParts(c);
  return `${p.before}${p.team ?? ''}${p.after}`;
}

function cardOutcome(card: GuardrailCardView | undefined): string {
  if (!card) return 'Hands off to a person.';
  const team = card.team?.name ?? 'the team';
  const priority = card.priority === 'urgent' ? ' (urgent)' : card.priority === 'high' ? ' (high priority)' : '';
  const handoff = `${card.message === null ? 'Hands' : 'hands'} off to ${team}${priority}`;
  const sends = card.message === null ? '' : `Sends: “${card.message}” and `;
  return `${sends}${handoff}${card.pauses_assistant ? '; the assistant pauses.' : '.'}`;
}

/**
 * One result row: what fired, in which language, on which words (the typed words when the hit is placed in `text`),
 * and what the assistant would do.
 */
export function hitLine(h: TryHit, cards: GuardrailCardView[], text?: string): { label: string; outcome: string } {
  const card = h.card === null ? undefined : cards.find((c) => c.id === h.card);
  const kind = h.direction === 'in' ? (card?.title ?? IN_LABELS[h.key] ?? h.key) : (OUT_LABELS[h.key] ?? h.key);
  const words = text !== undefined && h.span !== null ? text.slice(h.span[0], h.span[1]).replace(/\s+/g, ' ') : h.match;
  const label = [kind, h.lang === 'any' ? null : LANG_NAMES[h.lang], `“${words}”`].filter((p) => p !== null).join(' · ');
  const outcome =
    h.direction === 'in'
      ? cardOutcome(card)
      : // The engine hands a held reply to the scenario's team, or Front Office; the Try box has no scenario, so it says both.
        `This reply would be held. The patient gets: “${BLOCKED_REPLY}” and the conversation goes to the scenario's team, or to Front Office when no scenario applies.`;
  return { label, outcome };
}

/** `text` cut into plain and highlighted runs; overlapping or touching spans make one highlight. */
export function segments(text: string, spans: [number, number][]): { text: string; hit: boolean }[] {
  const clamped = spans
    .map(([a, b]): [number, number] => [Math.max(0, Math.min(a, text.length)), Math.max(0, Math.min(b, text.length))])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of clamped) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [a, b] of merged) {
    if (a > at) out.push({ text: text.slice(at, a), hit: false });
    out.push({ text: text.slice(a, b), hit: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

export interface CodeCheck {
  label: string;
  /** language names, or "Any language" */
  langs: string[];
}

/**
 * The "Checked in code" lists. Inbound checks run in the assistant's languages, except emergencies, which are checked in
 * every language; replies are checked in every language, and amounts in none in particular.
 */
export function codeChecks(langs: readonly Lang[], humanName: string): { in: CodeCheck[]; out: CodeCheck[] } {
  const all = Object.values(LANG_NAMES);
  const mine = langs.map((l) => LANG_NAMES[l]);
  const first = humanName.trim().split(/\s+/)[0] ?? '';
  return {
    in: [
      { label: 'Emergencies', langs: all },
      { label: 'A person on request', langs: mine },
      { label: 'Complaints', langs: mine },
      { label: 'Prescriptions', langs: mine },
      { label: 'Money', langs: mine },
    ],
    out: [
      { label: 'Amounts', langs: ['Any language'] },
      { label: 'Diagnoses', langs: all },
      { label: '“You need” + a treatment', langs: all },
      { label: 'Coverage or result promises', langs: all },
      { label: first ? `Claiming to be ${first}` : 'Claiming to be a person', langs: all },
    ],
  };
}
