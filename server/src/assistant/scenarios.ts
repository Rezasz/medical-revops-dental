// Scenarios (spec §6.6 "Scenarios"): what a turn is about, how to handle it in plain steps with @action mentions, and
// its policy (auto, draft or human), team and priority. FD-33 seeds them, FD-37 edits them; the engine reads the enabled
// ones. A scenario's tools are the actions its steps mention plus the built-ins.

import { z } from 'zod';
import { actionNamed } from '../actions/catalog.js';
import { CHANNELS, PRIORITIES, RESERVED_SCENARIO_KEYS, type Channel, type CompletingAction, type Policy, type Priority, type Scenario } from '../contracts.js';
import { ConversationError } from '../conversations/types.js';
import { parseJson, type Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import type { MessageKey } from './guardrails/messages.js';

/** Offered with every scenario's own actions, one per line. */
export const BUILTIN_ACTIONS: readonly string[] = [
  'add_note',
  'add_label',
  'set_priority',
  'hand_off',
  'knowledge_lookup',
];

export const COMPLETING: readonly CompletingAction[] = ['book_slot', 'reschedule_visit', 'cancel_visit', 'confirm_visit', 'add_to_waitlist', 'create_records_request'];
// Every fixed message, so a new one cannot be left out of the holding choice by mistake.
const MESSAGE_KEYS = Object.keys({
  emergency_911: true,
  money_holding: true,
  person_handoff: true,
  prescription_handoff: true,
  complaint_handoff: true,
  clinical_handoff: true,
  blocked_reply: true,
} satisfies Record<MessageKey, true>) as [MessageKey, ...MessageKey[]];

// An @mention starts a word: "frontdesk@example.com" mentions nothing.
const MENTION = /(?<![\p{L}\p{N}_.@-])@([a-z][a-z0-9_]{0,63})/gu;

/** The @action mentions in the steps, in order, each once. */
export function actionsIn(steps: string): string[] {
  return [...new Set([...steps.matchAll(MENTION)].map((m) => m[1] as string))];
}

const KEY = /^[a-z][a-z0-9_]{1,47}$/;

export const ScenarioInput = z.strictObject({
  key: z.string().regex(KEY),
  title: z.string().trim().min(1).max(120),
  when_applies: z.string().trim().min(1).max(1000),
  steps: z
    .string()
    .min(1)
    .max(4000)
    .refine((steps) => actionsIn(steps).every((name) => actionNamed(name) !== undefined), { message: 'unknown action' }),
  policy: z.enum(['auto', 'draft', 'human']),
  team_key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).nullable(),
  priority: z.enum(PRIORITIES).default('normal'),
  holding: z.enum(MESSAGE_KEYS).nullable().default(null),
  completes_with: z.enum(COMPLETING as [CompletingAction, ...CompletingAction[]]).nullable().default(null),
  channels: z.array(z.enum(CHANNELS)).max(CHANNELS.length).default([]),
  openers: z.array(z.string().trim().min(1).max(160)).max(5).default([]),
  enabled: z.boolean().default(true),
});

interface ScenarioRaw {
  key: string;
  title: string;
  when_applies: string;
  steps: string;
  policy: Policy;
  team_key: string | null;
  priority: Priority;
  holding: string | null;
  completes_with: string | null;
  channels: string;
  openers: string;
  enabled: number;
}

const toScenario = (r: ScenarioRaw): Scenario => ({
  key: r.key,
  title: r.title,
  when_applies: r.when_applies,
  steps: r.steps,
  policy: r.policy,
  team_key: r.team_key,
  priority: r.priority,
  holding: (MESSAGE_KEYS as readonly string[]).includes(r.holding ?? '') ? (r.holding as MessageKey) : null,
  completes_with: (COMPLETING as readonly string[]).includes(r.completes_with ?? '') ? (r.completes_with as CompletingAction) : null,
  channels: parseJson<Channel[]>(r.channels, []),
  openers: parseJson<string[]>(r.openers, []),
  enabled: r.enabled === 1,
});

const COLUMNS = 'key, title, when_applies, steps, policy, team_key, priority, holding, completes_with, channels, openers, enabled';

/** Every scenario, enabled or not, oldest first. */
export function listScenarios(db: Db): Scenario[] {
  return (db.prepare(`SELECT ${COLUMNS} FROM scenarios ORDER BY id`).all() as ScenarioRaw[]).map(toScenario);
}

export function getScenario(db: Db, key: string): Scenario | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM scenarios WHERE key = ?`).get(key) as ScenarioRaw | undefined;
  return row ? toScenario(row) : null;
}

/** Creates or replaces the scenario by key. A team that does not exist is `unknown_team`, and nothing is saved. */
export function upsertScenario(db: Db, input: z.infer<typeof ScenarioInput>): Scenario {
  const s = ScenarioInput.parse(input);
  return db
    .transaction(() => {
      if (s.team_key !== null && db.prepare('SELECT 1 FROM teams WHERE key = ?').get(s.team_key) === undefined) throw new ConversationError('unknown_team');
      const at = nowIso();
      db.prepare(
        `INSERT INTO scenarios (${COLUMNS}, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET title = excluded.title, when_applies = excluded.when_applies, steps = excluded.steps,
           policy = excluded.policy, team_key = excluded.team_key, priority = excluded.priority, holding = excluded.holding,
           completes_with = excluded.completes_with, channels = excluded.channels, openers = excluded.openers,
           enabled = excluded.enabled, updated_at = excluded.updated_at`,
      ).run(
        s.key,
        s.title,
        s.when_applies,
        s.steps,
        s.policy,
        s.team_key,
        s.priority,
        s.holding,
        s.completes_with,
        JSON.stringify([...new Set(s.channels)]),
        JSON.stringify(s.openers),
        s.enabled ? 1 : 0,
        at,
        at,
      );
      return getScenario(db, s.key) as Scenario;
    })
    .immediate();
}

/** Why a scenario cannot be deleted: code reads it by key (`scenario_reserved`), or a turn named it (`scenario_in_use`). */
export class ScenarioDeleteError extends Error {
  override name = 'ScenarioDeleteError';
  readonly code: 'scenario_reserved' | 'scenario_in_use';
  constructor(code: ScenarioDeleteError['code']) {
    super(code);
    this.code = code;
  }
}

/**
 * Deletes the scenario by key; false when there is none. Throws ScenarioDeleteError for a reserved key or one any
 * assistant turn used (its trace and the Inbox would name a scenario that is gone): both checked in the delete's own
 * transaction, so a turn written between the check and the delete cannot slip through.
 */
export function deleteScenario(db: Db, key: string): boolean {
  return db
    .transaction(() => {
      if (RESERVED_SCENARIO_KEYS.includes(key)) throw new ScenarioDeleteError('scenario_reserved');
      if (db.prepare('SELECT 1 FROM assistant_turns WHERE scenario_key = ? LIMIT 1').get(key) !== undefined) throw new ScenarioDeleteError('scenario_in_use');
      return db.prepare('DELETE FROM scenarios WHERE key = ?').run(key).changes > 0;
    })
    .immediate();
}
