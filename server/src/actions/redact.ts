// What the model may see (spec §6.6: actions redact balance amounts, clinical note text and medical-alert details).
// overviewForModel lives in overview.ts and is re-exported here; maskArgs keeps only the parts of an action's arguments
// a trace may hold, field by field from an allowlist.

import { z } from 'zod';
import { actionNamed } from './catalog.js';

export { overviewForModel, type ModelOverview } from './overview.js';

// ───────────── trace arguments ─────────────

/** Keys whose values are ids, keys and enum values: kept as they are when they parse under the action's own field. */
const KEPT: ReadonlySet<string> = new Set([
  'type',
  'from',
  'to',
  'prefer',
  'exclude_slot_ids',
  'slot_id',
  'appointment_id',
  'label',
  'priority',
  'team',
  'carrier',
  'plan_type',
  'what',
]);
const NAMES: ReadonlySet<string> = new Set(['first_name', 'last_name']);
const DOB_MASK = '••••-••-••';
/** Where keys the action does not have are counted: a key the model made up is its text, so it is never named. */
const OTHER_KEYS = '(other keys)';

/** A value no rule names: its length when it is text, its kind otherwise (a number may be digits of a phone or a date). */
function opaque(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length;
  if (typeof value === 'boolean') return value;
  return Array.isArray(value) ? 'array' : typeof value;
}

function maskField(key: string, value: unknown, field: z.ZodType): unknown {
  // Checked here, not by the caller: the trace keeps input that failed its schema too.
  if (KEPT.has(key)) return field.safeParse(value).success ? value : opaque(value);
  if (key === 'date_of_birth') return DOB_MASK;
  if (typeof value !== 'string') return opaque(value);
  if (NAMES.has(key)) return value.length === 0 ? '' : `${[...value][0]}…`;
  if (key === 'phone') return value.replace(/\D/g, '').slice(-4);
  if (key === 'email') {
    const at = value.lastIndexOf('@');
    return at > 0 ? `${[...value][0]}…${value.slice(at)}` : value.length;
  }
  // body, summary, reason, send_to and anything else: free text, kept as its length
  return value.length;
}

/**
 * An action's arguments as a trace keeps them: no date of birth, whole phone number, email, name or free text. Only the
 * action's own fields are named (an unknown action has none); any other keys are counted under OTHER_KEYS.
 */
export function maskArgs(name: string, args: unknown): unknown {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return opaque(args);
  // hold_slot's other fields are a stranger's name, birth date and number, typed into a chat: not even their shape.
  if (name === 'hold_slot') return Object.hasOwn(args, 'slot_id') ? { slot_id: maskField('slot_id', (args as Record<string, unknown>).slot_id, z.string().max(1024)) } : {};
  const shape: Record<string, z.ZodType> = actionNamed(name)?.input.shape ?? {};
  const masked: Record<string, unknown> = {};
  let others = 0;
  for (const [key, value] of Object.entries(args)) {
    const field = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (field === undefined) others += 1;
    else masked[key] = maskField(key, value, field);
  }
  if (others > 0) masked[OTHER_KEYS] = others;
  return masked;
}
