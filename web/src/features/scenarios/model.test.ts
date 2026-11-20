import type { ActionInfo, Scenario, ScenarioListItem } from '@contracts';
import { describe, expect, it } from 'vitest';
import { insertMention, keyFromTitle, listLine, mentionAt, pickerOptions, scenarioErrors, serverErrors, stepLines, whoMayUse } from './model';

const action = (name: string, over: Partial<ActionInfo> = {}): ActionInfo => ({
  name,
  kind: 'read',
  description: `Does ${name}.`,
  group: 'practice',
  tiers: ['verified'],
  channels: ['phone', 'other'],
  ...over,
});

describe('mentionAt', () => {
  it('an @ being typed is found at the caret, and not inside an email address', () => {
    const text = 'Find them with @fi';
    expect(mentionAt(text, text.length)).toEqual({ start: 15, query: 'fi' });
    // A bare @ opens the picker with nothing typed yet.
    expect(mentionAt('Use @', 5)).toEqual({ start: 4, query: '' });
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' });
    // At the start of a line, and after punctuation that is not part of a word.
    expect(mentionAt('1. Ask\n2. @ad', 13)).toEqual({ start: 10, query: 'ad' });
    expect(mentionAt('(@ad', 4)).toEqual({ start: 1, query: 'ad' });
    // The caret inside a mention: the part before it is the query.
    expect(mentionAt('Use @find_slots now', 7)).toEqual({ start: 4, query: 'fi' });
    // An email address mentions nothing, whether the caret is in its domain or just after the @.
    expect(mentionAt('Write to frontdesk@exa', 22)).toBeNull();
    expect(mentionAt('Write to frontdesk@', 19)).toBeNull();
    expect(mentionAt('a.b@c', 5)).toBeNull();
    // No @ before the caret, a space between the @ and the caret, or a caret before the @.
    expect(mentionAt('Find them', 9)).toBeNull();
    expect(mentionAt('Use @find slots', 15)).toBeNull();
    expect(mentionAt('Use @find', 2)).toBeNull();
    // Only a-z, digits and _ continue a name.
    expect(mentionAt('Use @fi-nd', 10)).toBeNull();
    expect(mentionAt('Use @9', 6)).toBeNull();
  });
});

describe('pickerOptions', () => {
  it('picker options: prefix before substring, built-ins first', () => {
    const actions = [
      action('xx_note'),
      action('note_add'),
      action('add_note', { group: 'builtin', kind: 'write' }),
      action('hand_off', { group: 'builtin', kind: 'write' }),
      action('find_slots'),
      action('add_label', { group: 'builtin', kind: 'write' }),
    ];
    // Nothing typed: every action, built-ins first, each group in catalog order.
    expect(pickerOptions(actions, '').map((a) => a.name)).toEqual(['add_note', 'hand_off', 'add_label', 'xx_note', 'note_add', 'find_slots']);
    // A prefix match comes before a substring match inside a group, and built-ins stay ahead of the practice's.
    expect(pickerOptions(actions, 'note').map((a) => a.name)).toEqual(['add_note', 'note_add', 'xx_note']);
    expect(pickerOptions(actions, 'add').map((a) => a.name)).toEqual(['add_note', 'add_label', 'note_add']);
    expect(pickerOptions(actions, 'ADD').map((a) => a.name)).toEqual(['add_note', 'add_label', 'note_add']);
    expect(pickerOptions(actions, 'zzz')).toEqual([]);
    // The practice group alone, prefix first.
    expect(pickerOptions([action('xx_note'), action('note_add')], 'note').map((a) => a.name)).toEqual(['note_add', 'xx_note']);
  });
});

describe('insertMention', () => {
  it('inserting a mention replaces the typed part and places the caret after it', () => {
    expect(insertMention('Find them with @fi', { start: 15, query: 'fi' }, 'find_slots')).toEqual({ text: 'Find them with @find_slots ', caret: 27 });
    // The rest of the text is kept; the caret lands after the inserted name and its space.
    expect(insertMention('Use @ then stop', { start: 4, query: '' }, 'add_note')).toEqual({ text: 'Use @add_note then stop', caret: 14 });
    // Text that follows the typed part directly (a mention being edited) keeps a space between.
    expect(insertMention('Use @fi.', { start: 4, query: 'fi' }, 'find_slots')).toEqual({ text: 'Use @find_slots .', caret: 16 });
    const at = mentionAt('1. Try @hand', 12);
    expect(at).not.toBeNull();
    if (at) expect(insertMention('1. Try @hand', at, 'hand_off').text).toBe('1. Try @hand_off ');
  });
});

describe('stepLines', () => {
  const known = ['find_slots', 'book_slot'];
  it('step lines split numbered steps into text and action chips, marking unknown ones', () => {
    const lines = stepLines('1. Offer times with @find_slots.\n2. Book it with @book_slot, or use @launch_rockets.\n\n3. Say thanks.', known);
    expect(lines).toEqual([
      { n: 1, parts: [{ text: 'Offer times with ' }, { action: 'find_slots', known: true }, { text: '.' }] },
      {
        n: 2,
        parts: [{ text: 'Book it with ' }, { action: 'book_slot', known: true }, { text: ', or use ' }, { action: 'launch_rockets', known: false }, { text: '.' }],
      },
      { n: 3, parts: [{ text: 'Say thanks.' }] },
    ]);
  });

  it('numbers lines that carry no number, and leaves an email address as text', () => {
    expect(stepLines('Greet them.\nWrite to frontdesk@example.com.', known)).toEqual([
      { n: 1, parts: [{ text: 'Greet them.' }] },
      { n: 2, parts: [{ text: 'Write to frontdesk@example.com.' }] },
    ]);
    expect(stepLines('', known)).toEqual([]);
    expect(stepLines('   \n  ', known)).toEqual([]);
    expect(stepLines('@find_slots', known)).toEqual([{ n: 1, parts: [{ action: 'find_slots', known: true }] }]);
  });
});

describe('scenarioErrors', () => {
  const actions = [action('find_slots'), action('book_slot', { kind: 'write' }), action('add_note', { group: 'builtin', kind: 'write' })];
  const ok: Scenario = {
    key: 'lab_results',
    title: 'Lab results',
    when_applies: 'A patient asks where their lab results are.',
    steps: '1. Offer times with @find_slots.\n2. Book it with @book_slot.',
    policy: 'auto',
    team_key: 'front_office',
    priority: 'normal',
    holding: null,
    completes_with: 'book_slot',
    channels: ['sms'],
    openers: ['Where are my results?'],
    enabled: true,
  };
  const ctx = { actions, teams: ['front_office', 'billing'], isNew: true, keys: ['running_late'] };

  it("errors mirror the server's rules", () => {
    expect(scenarioErrors(ok, ctx)).toEqual({});
    expect(scenarioErrors(ok, { ...ctx, isNew: false, keys: ['lab_results'] })).toEqual({});

    const e = (over: Partial<Scenario>, c = ctx) => scenarioErrors({ ...ok, ...over }, c);
    // Title and when it applies: 1 to 80 and 1 to 300 once trimmed.
    expect(Object.keys(e({ title: '   ' }))).toEqual(['title']);
    expect(e({ title: 'T'.repeat(80) })).toEqual({});
    expect(Object.keys(e({ title: 'T'.repeat(81) }))).toEqual(['title']);
    expect(Object.keys(e({ when_applies: '' }))).toEqual(['when_applies']);
    expect(e({ when_applies: 'W'.repeat(300) })).toEqual({});
    expect(Object.keys(e({ when_applies: 'W'.repeat(301) }))).toEqual(['when_applies']);
    // Steps: 1 to 4000, every @mention in the catalog.
    expect(Object.keys(e({ steps: '', completes_with: null }))).toEqual(['steps']);
    expect(Object.keys(e({ steps: 'x'.repeat(4001), completes_with: null }))).toEqual(['steps']);
    expect(e({ steps: '1. Use @launch_rockets.', completes_with: null }).steps).toMatch(/launch_rockets/);
    // An email address mentions nothing.
    expect(e({ steps: 'Write to frontdesk@example.com.', completes_with: null })).toEqual({});
    // Team: required, and one that exists.
    expect(Object.keys(e({ team_key: null }))).toEqual(['team_key']);
    expect(Object.keys(e({ team_key: 'nobody' }))).toEqual(['team_key']);
    // Holding only with a human policy; the completing action among the steps' mentions.
    expect(Object.keys(e({ holding: 'money_holding' }))).toEqual(['holding']);
    expect(e({ policy: 'human', holding: 'money_holding', completes_with: null })).toEqual({});
    expect(Object.keys(e({ completes_with: 'cancel_visit' }))).toEqual(['completes_with']);
    // Channels: at least one. Openers: up to five, 1 to 160 each.
    expect(Object.keys(e({ channels: [] }))).toEqual(['channels']);
    expect(Object.keys(e({ openers: ['a', 'b', 'c', 'd', 'e', 'f'] }))).toEqual(['openers']);
    expect(e({ openers: ['a', 'b', 'c', 'd', 'e'] })).toEqual({});
    expect(Object.keys(e({ openers: ['x'.repeat(161)] }))).toEqual(['openers']);
    expect(Object.keys(e({ openers: ['ok', '  '] }))).toEqual(['openers']);
    // A new key: the pattern, and one not taken. An existing scenario's key is never checked.
    expect(Object.keys(e({ key: 'Lab results' }))).toEqual(['key']);
    expect(Object.keys(e({ key: 'a' }))).toEqual(['key']);
    expect(Object.keys(e({ key: 'running_late' }))).toEqual(['key']);
    expect(Object.keys(e({ key: 'x'.repeat(49) }))).toEqual(['key']);
    expect(e({ key: 'running_late' }, { ...ctx, isNew: false })).toEqual({});
  });
});

describe('keyFromTitle', () => {
  it('keys from titles', () => {
    expect(keyFromTitle('Call me if earlier opens')).toBe('call_me_if_earlier_opens');
    expect(keyFromTitle('  Records or x-rays request!  ')).toBe('records_or_x_rays_request');
    expect(keyFromTitle('Post-op check-in')).toBe('post_op_check_in');
    expect(keyFromTitle('Café — ¿cuánto?')).toBe('cafe_cuanto');
    // A key starts with a letter and holds at most 48 characters, with no trailing underscore.
    expect(keyFromTitle('1st visit')).toBe('st_visit');
    const long = keyFromTitle('word '.repeat(30));
    expect(long.length).toBeLessThanOrEqual(48);
    expect(long.endsWith('_')).toBe(false);
    expect(keyFromTitle('???')).toBe('');
    expect(keyFromTitle('')).toBe('');
  });
});

describe('listLine', () => {
  const item = (over: Partial<ScenarioListItem> = {}): ScenarioListItem => ({
    key: 'running_late',
    title: 'Running late',
    when_applies: 'x',
    steps: 'x',
    policy: 'auto',
    team_key: 'front_office',
    priority: 'normal',
    holding: null,
    completes_with: null,
    channels: [],
    openers: [],
    enabled: true,
    actions: ['a', 'b', 'c', 'd', 'e', 'f'],
    runs_this_week: 31,
    updated_at: '2026-11-10T17:00:00.000Z',
    ...over,
  });
  it('list lines read actions and runs, or Off', () => {
    expect(listLine(item())).toBe('6 actions · 31 runs this week');
    expect(listLine(item({ actions: ['a'], runs_this_week: 1 }))).toBe('1 action · 1 run this week');
    expect(listLine(item({ actions: [], runs_this_week: 0 }))).toBe('0 actions · 0 runs this week');
    expect(listLine(item({ enabled: false }))).toBe('Off');
    // FD-170: the catch-all says what it is; switched off, unplaced messages are front office drafts again.
    expect(listLine(item({ key: 'anything_else', actions: ['a', 'b'], runs_this_week: 5 }))).toBe('Catch-all · 2 actions · 5 runs this week');
    expect(listLine(item({ key: 'anything_else', enabled: false }))).toBe('Off · unplaced messages become drafts');
  });
});

describe('whoMayUse', () => {
  it('names who may use an action, and says nothing for one anyone may', () => {
    expect(whoMayUse(action('add_note', { tiers: ['unknown', 'unverified', 'verified'], channels: ['phone', 'other'] }))).toBe('');
    expect(whoMayUse(action('book_slot'))).toBe('Needs a verified patient');
    expect(whoMayUse(action('register_new_patient', { tiers: ['unknown'], channels: ['phone'] }))).toBe('Not yet a patient · Text or call only');
    expect(whoMayUse(action('text_number_on_file', { tiers: ['unknown', 'unverified', 'verified'], channels: ['other'] }))).toBe('Chat or email only');
    expect(whoMayUse(action('x', { tiers: ['unverified', 'verified'], channels: ['phone'] }))).toBe('Needs a known patient · Text or call only');
  });
});

describe('serverErrors', () => {
  it("puts the server's refusals beside their fields, in words, never with a value", () => {
    expect(serverErrors('unknown_action', 'invalid: steps')).toEqual({ fields: { steps: expect.stringMatching(/action/i) }, general: null });
    expect(serverErrors('unknown_team', 'invalid: team_key').fields).toEqual({ team_key: expect.any(String) });
    expect(serverErrors('holding_not_human', 'invalid: holding').fields).toEqual({ holding: expect.any(String) });
    expect(serverErrors('completes_with_not_in_steps', 'invalid: completes_with').fields).toEqual({ completes_with: expect.any(String) });
    expect(serverErrors('scenario_exists', undefined).fields).toEqual({ key: expect.any(String) });
    const unsafe = serverErrors('steps_unsafe', 'invalid: steps (checks: amount, diagnosis)');
    expect(unsafe.fields.steps).toContain('an amount');
    expect(unsafe.fields.steps).toContain('a diagnosis');
    expect(serverErrors('invalid_request', 'invalid: title, openers').fields).toEqual({ title: expect.any(String), openers: expect.any(String) });
    // A field the form does not have, or an unknown code, is a general message.
    expect(serverErrors('invalid_request', 'invalid: body')).toEqual({ fields: {}, general: expect.any(String) });
    expect(serverErrors('scenario_in_use', undefined)).toEqual({ fields: {}, general: expect.stringContaining('Turn it off') });
    expect(serverErrors('scenario_reserved', undefined).general).toContain('Turn it off');
    expect(serverErrors('not_found', undefined).general).toEqual(expect.any(String));
  });
});
