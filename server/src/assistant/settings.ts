// The assistant's settings (spec §6.6 "Setup") and the guardrail switches (FD-38 writes them). Neutral defaults: no
// practice or staff name; the Atlantic values are FD-33's install seed. A saved value that no longer validates reads as
// the default, so a bad row never stops a turn.

import { z } from 'zod';
import type { AssistantSettings } from '../contracts.js';
import type { Db } from '../db/core.js';
import { GUARDRAIL_CARDS, type GuardrailCard, type GuardrailId } from './guardrails/cards.js';

const ASSISTANT_KEY = 'assistant';
const GUARDRAILS_KEY = 'guardrails';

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

/** GUARDRAIL_CARDS minus the switched-off ones. */
export function enabledCards(db: Db): readonly GuardrailCard[] {
  const off = new Set(getGuardrailToggles(db).off);
  return GUARDRAIL_CARDS.filter((c) => !off.has(c.id));
}

/** The human contact's first name: the person-request word and {human_name} in fixed messages. */
export function humanFirstName(s: Pick<AssistantSettings, 'human_name'>): string {
  return s.human_name.trim().split(/\s+/)[0] ?? '';
}
