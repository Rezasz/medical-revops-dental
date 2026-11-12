import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import { MACRO_PLACEHOLDERS, type MacroInput } from '../contracts.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { createMacro, deleteMacro, getMacro, listMacros, MacroError, reorderMacros, updateMacro } from './store.js';

let tmp: TmpDb | undefined;
let restore: (() => void) | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  restore?.();
  restore = undefined;
});

function fresh(): TmpDb {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  tmp = tmpDb();
  createLabel(tmp.db, { key: 'balance', name: 'Balance', color: 'amber' });
  createLabel(tmp.db, { key: 'recall', name: 'Recall', color: 'blue' });
  createTeam(tmp.db, { key: 'billing', name: 'Billing' });
  return tmp;
}

/** The code and field a refusal carries; a value that is not a MacroError is reported as such. */
function refusal(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof MacroError ? `${e.code}${e.field ? `:${e.field}` : ''}` : `other:${(e as Error).message}`;
  }
  return undefined;
}

const input = (over: Partial<MacroInput> = {}): MacroInput => ({ title: 'Balance reply', body: 'Hi {first_name}, thanks.', actions: [], ...over });
const titles = (db: TmpDb['db']): string[] => listMacros(db).map((m) => m.title);

describe('macro store', () => {
  it('keeps macros in the admin order and reads them back as written', () => {
    const { db } = fresh();
    const a = createMacro(db, input({ title: 'First', actions: [{ type: 'add_label', label: 'balance' }, { type: 'set_team', team: null }] }));
    const b = createMacro(db, input({ title: 'Second', body: '', actions: [{ type: 'add_note', body: 'Called back' }, { type: 'resolve' }] }));
    expect(a).toEqual({
      id: a.id,
      title: 'First',
      body: 'Hi {first_name}, thanks.',
      actions: [{ type: 'add_label', label: 'balance' }, { type: 'set_team', team: null }],
      position: 0,
    });
    expect(b.position).toBe(1);
    expect(listMacros(db)).toEqual([a, b]);
    expect(getMacro(db, b.id)).toEqual(b);
    expect(getMacro(db, 999)).toBeNull();

    expect(reorderMacros(db, [b.id, a.id]).map((m) => m.title)).toEqual(['Second', 'First']);
    expect(titles(db)).toEqual(['Second', 'First']);
    // A macro made after a reorder goes last.
    createMacro(db, input({ title: 'Third' }));
    expect(titles(db)).toEqual(['Second', 'First', 'Third']);
    // A delete leaves the others in their order, and the next one still goes last.
    deleteMacro(db, a.id);
    createMacro(db, input({ title: 'Fourth' }));
    expect(titles(db)).toEqual(['Second', 'Third', 'Fourth']);
    expect(refusal(() => deleteMacro(db, a.id))).toBe('not_found');
  });

  it('writes the title trimmed and a blank body as empty', () => {
    const { db } = fresh();
    const m = createMacro(db, input({ title: '  Padded  ', body: '   ', actions: [{ type: 'resolve' }] }));
    expect(m.title).toBe('Padded');
    expect(m.body).toBe('');
  });

  it('placeholders, action order and limits are enforced', () => {
    const { db } = fresh();
    // Placeholders: only the five fixed ones, each written exactly.
    for (const name of MACRO_PLACEHOLDERS) expect(refusal(() => createMacro(db, input({ title: name, body: `{${name}}` })))).toBeUndefined();
    expect(refusal(() => createMacro(db, input({ title: 'x1', body: 'Hi {patient_name}' })))).toBe('unknown_placeholder:body');
    expect(refusal(() => createMacro(db, input({ title: 'x2', body: 'Hi {First_Name}' })))).toBe('unknown_placeholder:body');
    expect(refusal(() => createMacro(db, input({ title: 'x3', body: 'Hi { first_name }' })))).toBe('unknown_placeholder:body');
    expect(refusal(() => createMacro(db, input({ title: 'x4', body: 'Hi {first_name} and {nope}' })))).toBe('unknown_placeholder:body');
    // A brace left once the five are taken out is a near miss that would reach the patient as raw text.
    ['{{first_name}}', '{ first_name }', '{first_name', 'first_name}', 'Use { for a set', 'Use } alone', 'Hi {first_name}}'].forEach((body, i) =>
      expect(refusal(() => createMacro(db, input({ title: `brace${i}`, body }))), body).toBe('unknown_placeholder:body'),
    );
    expect(refusal(() => createMacro(db, input({ title: 'x6', body: '{first_name} {practice_name}' })))).toBeUndefined();
    expect(refusal(() => createMacro(db, input({ title: 'x7', body: 'Hi {first_name}{first_name}, call {practice_phone}.' })))).toBeUndefined();

    // A body or at least one action.
    expect(refusal(() => createMacro(db, input({ title: 'e1', body: '', actions: [] })))).toBe('empty_macro');
    expect(refusal(() => createMacro(db, input({ title: 'e2', body: '  \n ', actions: [] })))).toBe('empty_macro');
    expect(refusal(() => createMacro(db, input({ title: 'e3', body: '', actions: [{ type: 'assign_to_me' }] })))).toBeUndefined();

    // Resolve: last, and only with no reply.
    expect(refusal(() => createMacro(db, input({ title: 'r1', body: '', actions: [{ type: 'assign_to_me' }, { type: 'resolve' }] })))).toBeUndefined();
    expect(refusal(() => createMacro(db, input({ title: 'r2', body: '', actions: [{ type: 'resolve' }, { type: 'assign_to_me' }] })))).toBe('resolve_with_reply:actions');
    expect(refusal(() => createMacro(db, input({ title: 'r3', body: '', actions: [{ type: 'resolve' }, { type: 'resolve' }] })))).toBe('resolve_with_reply:actions');
    expect(refusal(() => createMacro(db, input({ title: 'r4', body: 'Done.', actions: [{ type: 'resolve' }] })))).toBe('resolve_with_reply:body');

    // Labels and teams exist at save; `set_team` with null is allowed.
    expect(refusal(() => createMacro(db, input({ title: 'l1', actions: [{ type: 'add_label', label: 'nope' }] })))).toBe('unknown_label:actions.0');
    expect(refusal(() => createMacro(db, input({ title: 'l2', actions: [{ type: 'assign_to_me' }, { type: 'remove_label', label: 'nope' }] })))).toBe('unknown_label:actions.1');
    expect(refusal(() => createMacro(db, input({ title: 't1', actions: [{ type: 'set_team', team: 'nope' }] })))).toBe('unknown_team:actions.0');
    expect(refusal(() => createMacro(db, input({ title: 't2', actions: [{ type: 'set_team', team: 'billing' }] })))).toBeUndefined();
    expect(refusal(() => createMacro(db, input({ title: 't3', actions: [{ type: 'set_team', team: null }] })))).toBeUndefined();

    // Everything refused wrote nothing.
    expect(titles(db)).not.toContain('x1');
    expect(titles(db)).not.toContain('e1');
    expect(titles(db)).not.toContain('r2');
    expect(titles(db)).not.toContain('l1');
  });

  it('holds titles to 1-60 characters, bodies to 1600, notes to 1-1000 and actions to five', () => {
    const { db } = fresh();
    expect(refusal(() => createMacro(db, input({ title: '' })))).toBe('invalid_request:title');
    expect(refusal(() => createMacro(db, input({ title: '   ' })))).toBe('invalid_request:title');
    expect(refusal(() => createMacro(db, input({ title: 'a'.repeat(61) })))).toBe('invalid_request:title');
    expect(refusal(() => createMacro(db, input({ title: 'a'.repeat(60) })))).toBeUndefined();
    // 60 after trimming is fine: the limit is on the title as saved.
    expect(refusal(() => createMacro(db, input({ title: ` ${'b'.repeat(60)} ` })))).toBeUndefined();

    expect(refusal(() => createMacro(db, input({ title: 'body ok', body: 'a'.repeat(1600) })))).toBeUndefined();
    expect(refusal(() => createMacro(db, input({ title: 'body big', body: 'a'.repeat(1601) })))).toBe('invalid_request:body');

    const note = (body: string): MacroInput => input({ title: `note ${body.length}`, body: '', actions: [{ type: 'add_note', body }] });
    expect(refusal(() => createMacro(db, note('n'.repeat(1000))))).toBeUndefined();
    expect(refusal(() => createMacro(db, note('n'.repeat(1001))))).toBe('invalid_request:actions.0.body');
    expect(refusal(() => createMacro(db, note('')))).toBe('invalid_request:actions.0.body');
    expect(refusal(() => createMacro(db, note('   ')))).toBe('invalid_request:actions.0.body');

    const five = Array.from({ length: 5 }, (_, i) => ({ type: 'add_note' as const, body: `step ${i}` }));
    expect(refusal(() => createMacro(db, input({ title: 'five', body: '', actions: five })))).toBeUndefined();
    expect(refusal(() => createMacro(db, input({ title: 'six', body: '', actions: [...five, { type: 'add_note', body: 'step 5' }] })))).toBe('invalid_request:actions');
  });

  it('refuses a shape it does not know, naming fields and never a value', () => {
    const { db } = fresh();
    const bad = (raw: unknown) => refusal(() => createMacro(db, raw));
    expect(bad({ title: 'x', body: '', actions: [{ type: 'send_reply' }] })).toBe('invalid_request:actions.0.type');
    expect(bad({ title: 'x', body: 'hi', actions: [], extra: 1 })).toBe('invalid_request:body');
    expect(bad({ title: 'x', body: 'hi', actions: [{ type: 'resolve', extra: 'secret value' }] })).toBe('invalid_request:actions.0');
    expect(bad({ title: 'x', body: 'hi', actions: [{ type: 'set_priority', priority: 'asap' }] })).toBe('invalid_request:actions.0.priority');
    expect(bad({ title: 'x', body: 'hi', actions: [{ type: 'set_team' }] })).toBe('invalid_request:actions.0.team');
    expect(bad(null)).toBe('invalid_request:body');
    expect(bad({ title: 'x', body: 'hi' })).toBe('invalid_request:actions');
    // The message is the code only.
    try {
      createMacro(db, { title: 'x', body: 'hi', actions: [{ type: 'add_note', body: 'private text here'.repeat(100) }] });
    } catch (e) {
      expect((e as Error).message).toBe('invalid_request');
    }
  });

  it('keeps at most 50 macros, counting and inserting in one step', () => {
    const { db } = fresh();
    for (let i = 0; i < 50; i++) createMacro(db, input({ title: `Macro ${i}` }));
    expect(listMacros(db)).toHaveLength(50);
    expect(refusal(() => createMacro(db, input({ title: 'Macro 50' })))).toBe('macros_full');
    expect(listMacros(db)).toHaveLength(50);
    // One goes, and there is room again for exactly one.
    deleteMacro(db, listMacros(db)[0]!.id);
    expect(refusal(() => createMacro(db, input({ title: 'Macro 50' })))).toBeUndefined();
    expect(refusal(() => createMacro(db, input({ title: 'Macro 51' })))).toBe('macros_full');
    // Editing is not creating.
    expect(refusal(() => updateMacro(db, listMacros(db)[0]!.id, input({ title: 'Renamed' })))).toBeUndefined();
  });

  it('titles are unique whatever the case, and a macro may keep its own', () => {
    const { db } = fresh();
    const a = createMacro(db, input({ title: 'Balance reply' }));
    const b = createMacro(db, input({ title: 'Recall reply' }));
    expect(refusal(() => createMacro(db, input({ title: 'BALANCE REPLY' })))).toBe('macro_exists:title');
    expect(refusal(() => createMacro(db, input({ title: '  balance reply ' })))).toBe('macro_exists:title');
    expect(refusal(() => updateMacro(db, b.id, input({ title: 'balance Reply' })))).toBe('macro_exists:title');
    // Its own title, in another case, is its own to change.
    expect(refusal(() => updateMacro(db, a.id, input({ title: 'BALANCE reply' })))).toBeUndefined();
    expect(getMacro(db, a.id)?.title).toBe('BALANCE reply');
  });

  it('an update replaces the fields, keeps the position and says which fields changed', () => {
    const { db } = fresh();
    const a = createMacro(db, input({ title: 'A' }));
    createMacro(db, input({ title: 'B' }));

    const same = updateMacro(db, a.id, input({ title: 'A' }));
    expect(same.changed).toEqual([]);
    expect(same.macro).toEqual(a);

    const body = updateMacro(db, a.id, input({ title: 'A', body: 'New words' }));
    expect(body.changed).toEqual(['body']);
    const all = updateMacro(db, a.id, { title: 'A2', body: '', actions: [{ type: 'set_priority', priority: 'high' }] });
    expect(all.changed).toEqual(['title', 'body', 'actions']);
    expect(all.macro).toEqual({ id: a.id, title: 'A2', body: '', actions: [{ type: 'set_priority', priority: 'high' }], position: 0 });
    // Action order is part of the actions.
    const two: MacroInput = { title: 'A2', body: '', actions: [{ type: 'assign_to_me' }, { type: 'set_priority', priority: 'high' }] };
    updateMacro(db, a.id, two);
    expect(updateMacro(db, a.id, { ...two, actions: [...two.actions].reverse() }).changed).toEqual(['actions']);

    expect(refusal(() => updateMacro(db, 999, input()))).toBe('not_found');
    // A refused update leaves the macro as it was.
    expect(refusal(() => updateMacro(db, a.id, input({ title: 'A2', body: '{bad}' })))).toBe('unknown_placeholder:body');
    expect(getMacro(db, a.id)?.body).toBe('');
  });

  it('a new order names every macro exactly once', () => {
    const { db } = fresh();
    const [a, b, c] = ['A', 'B', 'C'].map((title) => createMacro(db, input({ title })));
    const before = titles(db);
    expect(refusal(() => reorderMacros(db, [a!.id, b!.id]))).toBe('invalid_order');
    expect(refusal(() => reorderMacros(db, [a!.id, b!.id, b!.id]))).toBe('invalid_order');
    expect(refusal(() => reorderMacros(db, [a!.id, b!.id, c!.id, c!.id]))).toBe('invalid_order');
    expect(refusal(() => reorderMacros(db, [a!.id, b!.id, 999]))).toBe('invalid_order');
    expect(refusal(() => reorderMacros(db, []))).toBe('invalid_order');
    expect(titles(db)).toEqual(before);
    expect(reorderMacros(db, [c!.id, a!.id, b!.id]).map((m) => m.title)).toEqual(['C', 'A', 'B']);
    expect(listMacros(db).map((m) => m.position)).toEqual([0, 1, 2]);
  });
});
