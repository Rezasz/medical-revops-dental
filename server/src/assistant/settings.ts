// The assistant's settings (spec §6.6 "Setup") and the guardrail switches (FD-38 writes them). Neutral defaults: no
// practice or staff name; the Atlantic values are FD-33's install seed. A saved value that no longer validates reads as
// the default, so a bad row never stops a turn.

import { z } from 'zod';
import type { AssistantSettings } from '../contracts.js';
import type { Db } from '../db/core.js';
import { FIXED_WORDING, GUARDRAIL_CARDS, type GuardrailCard, type GuardrailId } from './guardrails/cards.js';

const ASSISTANT_KEY = 'assistant';
const GUARDRAILS_KEY = 'guardrails';
/** FD-168: the admin's wording of built-in rules and the practice's own cards. Absent until the first edit. */
const GUARDRAIL_EDITS_KEY = 'guardrail_rules';

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  name: 'Virtual assistant',
  job: 'Scheduling, rescheduling, reminders and practice questions.',
  guidelines: [
    'Short, warm and plain.',
    'At most three options, using the slot labels word for word.',
    'Confirm a booked time in one sentence.',
    'One question at a time.',
  ],
  human_name: 'Dana',
  languages: ['en'],
  greetings: {
    text: "Hi, this is the practice's virtual assistant. I can book or move a visit and answer questions. Reply DANA any time to reach Dana.",
    chat: "Hi! I'm the practice's virtual assistant — I can book your visit in under a minute or answer a question.",
    after_hours: "We're closed right now, but I can still book or move your visit. Dana will follow up on anything else when we open.",
  },
};

const Line = z.string().trim().min(1);
const settingsSchema = z.strictObject({
  name: Line.max(80),
  job: Line.max(300),
  guidelines: z.array(Line.max(300)).max(20),
  human_name: z.string().trim().max(80),
  languages: z.array(z.enum(['en', 'es'])).min(1).max(2),
  greetings: z.strictObject({ text: Line.max(500), chat: Line.max(500), after_hours: Line.max(500) }),
  greetings_es: z.strictObject({ text: Line.max(500), after_hours: Line.max(500) }).optional(),
});

const GUARDRAIL_IDS = GUARDRAIL_CARDS.map((c) => c.id) as [GuardrailId, ...GuardrailId[]];
const togglesSchema = z.strictObject({ off: z.array(z.enum(GUARDRAIL_IDS)) });
const ALWAYS_ON: ReadonlySet<GuardrailId> = new Set(GUARDRAIL_CARDS.filter((c) => c.alwaysOn).map((c) => c.id));

function read(db: Db, key: string): unknown {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key) as string | undefined;
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function write(db: Db, key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

/** The saved settings, or a fresh copy of the default when none are saved or the saved ones do not validate. */
export function getAssistantSettings(db: Db): AssistantSettings {
  const parsed = settingsSchema.safeParse(read(db, ASSISTANT_KEY));
  return parsed.success ? parsed.data : structuredClone(DEFAULT_ASSISTANT_SETTINGS);
}

/** Validates, then saves. Throws on invalid settings and saves nothing. */
export function saveAssistantSettings(db: Db, s: AssistantSettings): void {
  write(db, ASSISTANT_KEY, settingsSchema.parse(s));
}

/** The switched-off cards; an always-on card in the saved list is dropped on read. Default: none off. */
export function getGuardrailToggles(db: Db): { off: GuardrailId[] } {
  const parsed = togglesSchema.safeParse(read(db, GUARDRAILS_KEY));
  if (!parsed.success) return { off: [] };
  return { off: [...new Set(parsed.data.off)].filter((id) => !ALWAYS_ON.has(id)) };
}

/** Validates, then saves. Throws on an unknown card id. */
export function saveGuardrailToggles(db: Db, t: { off: GuardrailId[] }): void {
  write(db, GUARDRAILS_KEY, togglesSchema.parse(t));
}

// One line each: a rule is a "- " line of the prompt's Rules section, so a line break could open a section of its own.
// Every character a reader may break a line at, Unicode's line and paragraph separators included.
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/;
const OneLine = z.string().trim().min(1).refine((v) => !LINE_BREAK.test(v), 'one line');
export const GuardrailRule = OneLine.max(300);
export const GuardrailTitle = OneLine.max(60);
export const MAX_CUSTOM_GUARDRAILS = 20;
const customSchema = z.strictObject({
  id: z.string().regex(/^custom_[1-9]\d*$/),
  title: GuardrailTitle,
  rule: GuardrailRule,
  team_key: z.string().min(1).max(32).nullable(),
});
const REWORDABLE_IDS = GUARDRAIL_IDS.filter((id) => !FIXED_WORDING.has(id)) as [GuardrailId, ...GuardrailId[]];
const editsSchema = z.strictObject({
  rules: z.partialRecord(z.enum(REWORDABLE_IDS), GuardrailRule),
  custom: z.array(customSchema).max(MAX_CUSTOM_GUARDRAILS),
  /** the next custom card's number: a deleted card's id is never handed out again */
  next: z.number().int().min(1),
});
export type CustomGuardrail = z.infer<typeof customSchema>;
export type GuardrailEdits = z.infer<typeof editsSchema>;

/**
 * The saved edits, read entry by entry: a rule for a card that no longer exists, or a card that does not validate, is
 * dropped and the rest kept, so one stale entry never takes the practice's other rules out of the prompt. `next` stays
 * past every custom id the row holds, readable or not, so no id is handed out twice.
 */
export function getGuardrailEdits(db: Db): GuardrailEdits {
  const raw = read(db, GUARDRAIL_EDITS_KEY);
  const row = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const storedRules = row.rules !== null && typeof row.rules === 'object' ? (row.rules as Record<string, unknown>) : {};
  const rules: GuardrailEdits['rules'] = {};
  for (const id of REWORDABLE_IDS) {
    const rule = GuardrailRule.safeParse(storedRules[id]);
    if (rule.success) rules[id] = rule.data;
  }
  const custom: CustomGuardrail[] = [];
  let top = 0;
  for (const entry of Array.isArray(row.custom) ? (row.custom as unknown[]) : []) {
    const id = entry !== null && typeof entry === 'object' ? (entry as { id?: unknown }).id : undefined;
    const n = typeof id === 'string' ? /^custom_([1-9]\d*)$/.exec(id) : null;
    if (n) top = Math.max(top, Number(n[1]));
    const card = customSchema.safeParse(entry);
    if (card.success && custom.length < MAX_CUSTOM_GUARDRAILS && !custom.some((c) => c.id === card.data.id)) custom.push(card.data);
  }
  const next = typeof row.next === 'number' && Number.isInteger(row.next) && row.next >= 1 ? row.next : 1;
  return { rules, custom, next: Math.max(next, top + 1) };
}

/** Validates, then saves. Throws on an unknown card id or a rule that is not one line. */
export function saveGuardrailEdits(db: Db, e: GuardrailEdits): void {
  write(db, GUARDRAIL_EDITS_KEY, editsSchema.parse(e));
}

/** GUARDRAIL_CARDS minus the switched-off ones, each with the admin's wording of its rule when there is one. */
export function enabledCards(db: Db): readonly GuardrailCard[] {
  const off = new Set(getGuardrailToggles(db).off);
  const { rules } = getGuardrailEdits(db);
  return GUARDRAIL_CARDS.filter((c) => !off.has(c.id)).map((c) => {
    const rule = rules[c.id];
    return rule === undefined ? c : { ...c, rule };
  });
}

/**
 * The practice's own cards as prompt rule lines. A card with a team names the hand_off call by the team's key, the
 * argument hand_off takes; a team that no longer exists is left out, so the model is never told to use it.
 */
export function customRuleLines(db: Db): string[] {
  const teams = new Set(db.prepare('SELECT key FROM teams').pluck().all() as string[]);
  return getGuardrailEdits(db).custom.map((c) =>
    c.team_key !== null && teams.has(c.team_key) ? `${c.rule} When this applies, call hand_off with team "${c.team_key}".` : c.rule,
  );
}

/** The setup fingerprint's part: undefined while nothing is edited, so a practice that never edits keeps its runs current. */
export function guardrailEditsPart(db: Db): unknown {
  const { rules, custom } = getGuardrailEdits(db);
  if (Object.keys(rules).length === 0 && custom.length === 0) return undefined;
  return { rules, custom: custom.map(({ title, rule, team_key }) => ({ title, rule, team_key })) };
}

/** The human contact's first name: the person-request word and {human_name} in fixed messages. */
export function humanFirstName(s: Pick<AssistantSettings, 'human_name'>): string {
  return s.human_name.trim().split(/\s+/)[0] ?? '';
}
