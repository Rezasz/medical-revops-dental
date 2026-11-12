// The macro store (spec §6.11): an admin's canned replies and short action lists, in the order the admin put them. Every
// rule on what may be saved lives here, so the route and the tests cannot differ from it. A refusal is a MacroError: its
// message is the code, its `field` names the input that was refused and never a value (titles, replies and notes are
// patient-adjacent text and stay out of logs and error bodies).

import { z } from 'zod';
import { MACRO_PLACEHOLDERS, PRIORITIES, type Macro, type MacroAction, type MacroInput } from '../contracts.js';
import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';

export const MACRO_LIMITS = { macros: 50, title: 60, body: 1600, actions: 5, note: 1000 } as const;

export type MacroErrorCode =
  | 'invalid_request'
  | 'unknown_placeholder'
  | 'empty_macro'
  | 'resolve_with_reply'
  | 'unknown_label'
  | 'unknown_team'
  | 'macro_exists'
  | 'macros_full'
  | 'invalid_order'
  | 'not_found'
  | 'macro_stale'
  | 'pending_draft';

export class MacroError extends Error {
  override name = 'MacroError';
  readonly code: MacroErrorCode;
  readonly field: string | undefined;
  constructor(code: MacroErrorCode, field?: string) {
    super(code);
    this.code = code;
    this.field = field;
  }
}

const key = z.string().min(1).max(64);
const note = z.string().refine((s) => s.trim() !== '').pipe(z.string().max(MACRO_LIMITS.note));

const actionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('add_label'), label: key }),
  z.strictObject({ type: z.literal('remove_label'), label: key }),
  z.strictObject({ type: z.literal('set_team'), team: key.nullable() }),
  z.strictObject({ type: z.literal('assign_to_me') }),
  z.strictObject({ type: z.literal('set_priority'), priority: z.enum(PRIORITIES) }),
  z.strictObject({ type: z.literal('add_note'), body: note }),
  z.strictObject({ type: z.literal('resolve') }),
]);

const inputSchema = z.strictObject({
  title: z.string().trim().min(1).max(MACRO_LIMITS.title),
  body: z.string().max(MACRO_LIMITS.body),
  actions: z.array(actionSchema).max(MACRO_LIMITS.actions),
});

interface Row {
  id: number;
  title: string;
  body: string;
  actions: string;
  position: number;
}

const toMacro = (r: Row): Macro => ({ id: r.id, title: r.title, body: r.body, actions: JSON.parse(r.actions) as MacroAction[], position: r.position });

/** One write transaction; IMMEDIATE takes the write lock first, so a count or a check cannot be split from its write. */
const write = <T>(db: Db, fn: () => T): T => db.transaction(fn).immediate();

export function listMacros(db: Db): Macro[] {
  return (db.prepare('SELECT id, title, body, actions, position FROM macros ORDER BY position, id').all() as Row[]).map(toMacro);
}

export function getMacro(db: Db, id: number): Macro | null {
  const row = db.prepare('SELECT id, title, body, actions, position FROM macros WHERE id = ?').get(id) as Row | undefined;
  return row ? toMacro(row) : null;
}

/** The field names a schema refusal is about, once each: nothing that was sent, not even an unknown key, is echoed. */
function fieldsOf(error: z.ZodError): string {
  return [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))].join(', ');
}

/**
 * A reply may hold braces only as the five placeholders, each spelled exactly: any brace left once those are taken out
 * (`{{first_name}}`, `{ first_name }`, `{first_name`, a lone `{`) would reach the patient as raw text.
 */
function unknownPlaceholder(body: string): boolean {
  let rest = body;
  for (const name of MACRO_PLACEHOLDERS) rest = rest.split(`{${name}}`).join('');
  return /[{}]/.test(rest);
}

/** Everything a macro must satisfy before it is saved; refuses with the first problem, in the order a person fixes them. */
function check(db: Db, raw: unknown): MacroInput {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) throw new MacroError('invalid_request', fieldsOf(parsed.error));
  const { title, actions } = parsed.data;
  const body = parsed.data.body.trim() === '' ? '' : parsed.data.body;
  if (unknownPlaceholder(body)) throw new MacroError('unknown_placeholder', 'body');
  if (body === '' && actions.length === 0) throw new MacroError('empty_macro');
  const resolveAt = actions.findIndex((a) => a.type === 'resolve');
  // A resolve is the last step, and a macro that resolves writes no reply: send first, then resolve.
  if (resolveAt !== -1 && resolveAt !== actions.length - 1) throw new MacroError('resolve_with_reply', 'actions');
  if (resolveAt !== -1 && body !== '') throw new MacroError('resolve_with_reply', 'body');
  actions.forEach((a, i) => {
    if (a.type === 'add_label' || a.type === 'remove_label') {
      if (!db.prepare('SELECT 1 FROM labels WHERE key = ?').get(a.label)) throw new MacroError('unknown_label', `actions.${i}`);
    } else if (a.type === 'set_team' && a.team !== null) {
      if (!db.prepare('SELECT 1 FROM teams WHERE key = ?').get(a.team)) throw new MacroError('unknown_team', `actions.${i}`);
    }
  });
  return { title, body, actions };
}

/** Case-insensitive, over the whole list (at most 50): the column's own UNIQUE is exact-case only. */
function titleTaken(db: Db, title: string, exceptId: number | null): boolean {
  const rows = db.prepare('SELECT id, title FROM macros').all() as { id: number; title: string }[];
  const wanted = title.toLowerCase();
  return rows.some((r) => r.id !== exceptId && r.title.toLowerCase() === wanted);
}

export function createMacro(db: Db, raw: unknown): Macro {
  const input = check(db, raw);
  return write(db, () => {
    const { n, last } = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS last FROM macros').get() as { n: number; last: number };
    if (n >= MACRO_LIMITS.macros) throw new MacroError('macros_full');
    if (titleTaken(db, input.title, null)) throw new MacroError('macro_exists', 'title');
    const at = nowIso();
    const info = db
      .prepare('INSERT INTO macros (title, body, actions, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(input.title, input.body, JSON.stringify(input.actions), last + 1, at, at);
    return getMacro(db, Number(info.lastInsertRowid))!;
  });
}

/** Replaces the macro's fields; `changed` names the ones whose value differs (title, body, actions), none when nothing did. */
export function updateMacro(db: Db, id: number, raw: unknown): { macro: Macro; changed: string[] } {
  const input = check(db, raw);
  return write(db, () => {
    const current = getMacro(db, id);
    if (!current) throw new MacroError('not_found');
    if (titleTaken(db, input.title, id)) throw new MacroError('macro_exists', 'title');
    const changed = [
      input.title !== current.title ? 'title' : null,
      input.body !== current.body ? 'body' : null,
      JSON.stringify(input.actions) !== JSON.stringify(current.actions) ? 'actions' : null,
    ].filter((f): f is string => f !== null);
    if (changed.length > 0) {
      db.prepare('UPDATE macros SET title = ?, body = ?, actions = ?, updated_at = ? WHERE id = ?').run(input.title, input.body, JSON.stringify(input.actions), nowIso(), id);
    }
    return { macro: getMacro(db, id)!, changed };
  });
}

export function deleteMacro(db: Db, id: number): void {
  write(db, () => {
    if (db.prepare('DELETE FROM macros WHERE id = ?').run(id).changes === 0) throw new MacroError('not_found');
  });
}

/** `ids` must be every macro's id exactly once, first to last. */
export function reorderMacros(db: Db, ids: number[]): Macro[] {
  return write(db, () => {
    const all = db.prepare('SELECT id FROM macros').pluck().all() as number[];
    if (ids.length !== all.length || new Set(ids).size !== ids.length || !ids.every((id) => all.includes(id))) throw new MacroError('invalid_order');
    const set = db.prepare('UPDATE macros SET position = ? WHERE id = ?');
    ids.forEach((id, position) => set.run(position, id));
    return listMacros(db);
  });
}
