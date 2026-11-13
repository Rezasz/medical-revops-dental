import { z } from 'zod';
import type { AppointmentTypeRule, SchedulingRules } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { Logger } from '../deps.js';
import { isOnlineBookable } from '../booking/types.js';
import { AppointmentType, BlockKind } from '../integrations/contracts/pms.js';

// The app's half of scheduling (spec §6.7), stored under one settings key outside AppSettings, as the practice profile is.
// Dentrix owns the blocks and the free time; these rules say which visit type may use which block, and for how long.
const KEY = 'scheduling_rules';

const DAY_MINUTES = 24 * 60;

type Block = AppointmentTypeRule['blocks'][number];
const hygiene: Block[] = ['hygiene'];
const dentist = { kind: 'dentist' } as const;

function rule(
  type: AppointmentType,
  label: string,
  minutes: number,
  provider: AppointmentTypeRule['provider'],
  blocks: Block[],
  more: Partial<Pick<AppointmentTypeRule, 'production' | 'self_bookable' | 'min_notice_minutes'>> = {},
): AppointmentTypeRule {
  return { type, label, minutes, provider, blocks, production: false, self_bookable: false, min_notice_minutes: 120, note: null, ...more };
}

// The lengths and blocks the Dentrix dataset books (FD-8), in the order of AppointmentType. Self-bookable types and
// notice are the practice's call: the three types a new or returning patient may book online, two hours' notice, and
// half an hour for an emergency.
export const DEFAULT_SCHEDULING_RULES: SchedulingRules = {
  types: [
    rule('prophy', 'Cleaning', 60, { kind: 'hygienist' }, hygiene, { self_bookable: true }),
    rule('perio_maint', 'Periodontal maintenance', 60, { kind: 'hygienist' }, hygiene),
    rule('new_patient_exam', 'New patient exam', 60, { kind: 'hygienist' }, hygiene, { self_bookable: true }),
    rule('emergency', 'Emergency visit', 30, dentist, ['emergency_reserve'], { min_notice_minutes: 30 }),
    rule('crown_prep', 'Crown preparation', 90, dentist, ['major_production'], { production: true }),
    rule('crown_seat', 'Crown seat', 30, dentist, ['restorative', 'major_production']),
    rule('implant_crown', 'Implant crown', 60, dentist, ['major_production'], { production: true }),
    rule('bridge', 'Bridge', 90, dentist, ['major_production'], { production: true }),
    rule('denture', 'Denture', 60, dentist, ['major_production'], { production: true }),
    rule('filling', 'Filling', 60, dentist, ['restorative']),
    rule('root_canal', 'Root canal', 90, dentist, ['major_production'], { production: true }),
    rule('extraction', 'Extraction', 60, dentist, ['restorative']),
    rule('consult', 'Consultation', 30, dentist, ['restorative'], { self_bookable: true }),
  ],
  max_offers: 3,
  step_minutes: 15,
  spread_minutes: 60,
};

const ruleSchema = z.strictObject({
  type: AppointmentType,
  label: z.string().trim().min(1).max(60),
  minutes: z
    .number()
    .int()
    .min(15)
    .max(240)
    .refine((m) => m % 15 === 0, 'must be a multiple of 15'),
  provider: z.union([z.strictObject({ kind: z.enum(['dentist', 'hygienist']) }), z.strictObject({ id: z.string().trim().min(1).max(64) })]),
  blocks: z
    .array(BlockKind.exclude(['lunch']))
    .min(1)
    .max(4)
    .refine((b) => new Set(b).size === b.length, 'must not repeat a block'),
  production: z.boolean(),
  self_bookable: z.boolean(),
  min_notice_minutes: z.number().int().min(0).max(30 * DAY_MINUTES),
  note: z.string().trim().min(1).max(200).nullable(),
});

/** The rules as stored: a value saved before FD-69's rule below still reads, with that rule applied (getSchedulingRules). */
const storedRulesSchema = z.strictObject({
  types: z.array(ruleSchema).refine((rules) => {
    const seen = rules.map((r) => r.type);
    return seen.length === AppointmentType.options.length && AppointmentType.options.every((t) => seen.filter((s) => s === t).length === 1);
  }, 'must hold exactly one rule per appointment type'),
  max_offers: z.number().int().min(1).max(10),
  step_minutes: z.literal(15),
  spread_minutes: z.number().int().min(0).max(8 * 60),
});

/** What may be saved: FD-69 (D7) lets only a type bookable online be self-bookable; the others need a plan first. */
export const schedulingRulesSchema = storedRulesSchema.refine(
  (r) => r.types.every((t) => !t.self_bookable || isOnlineBookable(t.type)),
  'self_bookable only on a type bookable online',
);

/**
 * The saved rules, or a copy of the defaults when none are saved or the saved value no longer validates (logged as a
 * warning with the error class only). Always a fresh object, so a caller changing it cannot change the defaults or a
 * later read.
 */
export function getSchedulingRules(db: Db, log?: Pick<Logger, 'warn'>): SchedulingRules {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return structuredClone(DEFAULT_SCHEDULING_RULES);
  let errClass: string;
  try {
    const parsed = storedRulesSchema.safeParse(JSON.parse(row.value));
    // A stored true on a type that needs a plan first reads false: the rest of the saved rules still hold.
    if (parsed.success) return { ...parsed.data, types: parsed.data.types.map((t) => (t.self_bookable && !isOnlineBookable(t.type) ? { ...t, self_bookable: false } : t)) };
    errClass = parsed.error.name;
  } catch (err) {
    errClass = err instanceof Error ? err.name : 'error';
  }
  const message = 'scheduling rules are invalid, using the defaults';
  // No logger passed: stderr, so the fallback is never silent.
  if (log) log.warn({ err: errClass }, message);
  else console.warn(JSON.stringify({ level: 'warn', err: errClass, msg: message }));
  return structuredClone(DEFAULT_SCHEDULING_RULES);
}

/** Validates, then saves. Throws on invalid rules and saves nothing. */
export function saveSchedulingRules(db: Db, rules: SchedulingRules): void {
  const valid = schedulingRulesSchema.parse(rules);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(valid));
}
