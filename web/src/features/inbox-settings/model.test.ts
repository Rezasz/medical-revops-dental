import type { CallbackHours, MacroAction, MacroInput, PromiseTargets, TeamCallbackHours, Weekday } from '@contracts';
import { describe, expect, it } from 'vitest';
import { actionWords, bodyPreview, hoursPayload, insertAt, keyFromName, leadMinutesError, macroProblem, macroSaveError, moveId, quarterHours, rangeErrors, targetErrors, targetText } from './model';

// Fixture values only: the page is handed these, the server's own limits are tested on the server.
const TARGETS: PromiseTargets = {
  first_reply: { minutes: 15 },
  urgent_first_reply: { minutes: 5 },
  clinical_first_reply: { minutes: 30 },
  next_reply: { minutes: 30 },
  resolution: { business_days: 1 },
  approval: { minutes: 15 },
  exception: { business_days: 1 },
};
const days = (d: Partial<Record<Weekday, [string, string][]>>): TeamCallbackHours['days'] => d;

describe('target text and limits', () => {
  it('writes minutes, hours and business days', () => {
    expect(targetText({ minutes: 15 })).toBe('15 min');
    expect(targetText({ minutes: 1 })).toBe('1 min');
    expect(targetText({ minutes: 59 })).toBe('59 min');
    expect(targetText({ minutes: 60 })).toBe('1 h');
    expect(targetText({ minutes: 90 })).toBe('1 h 30 min');
    expect(targetText({ minutes: 120 })).toBe('2 h');
    expect(targetText({ minutes: 10_080 })).toBe('168 h');
    expect(targetText({ business_days: 1 })).toBe('1 business day');
    expect(targetText({ business_days: 2 })).toBe('2 business days');
    expect(targetText({ business_days: 10 })).toBe('10 business days');
  });

  it('bounds minutes to 1-10 080 and business days to 1-10, as the server does', () => {
    expect(targetErrors(TARGETS)).toEqual({});
    expect(targetErrors({ ...TARGETS, first_reply: { minutes: 1 }, next_reply: { minutes: 10_080 } })).toEqual({});
    expect(targetErrors({ ...TARGETS, resolution: { business_days: 1 }, exception: { business_days: 10 } })).toEqual({});

    expect(Object.keys(targetErrors({ ...TARGETS, first_reply: { minutes: 10_081 } }))).toEqual(['first_reply']);
    expect(Object.keys(targetErrors({ ...TARGETS, first_reply: { minutes: 0 } }))).toEqual(['first_reply']);
    expect(Object.keys(targetErrors({ ...TARGETS, approval: { minutes: -5 } }))).toEqual(['approval']);
    expect(Object.keys(targetErrors({ ...TARGETS, resolution: { business_days: 11 } }))).toEqual(['resolution']);
    expect(Object.keys(targetErrors({ ...TARGETS, exception: { business_days: 0 } }))).toEqual(['exception']);
    // Whole numbers only, and an empty field (NaN) is not a number.
    expect(Object.keys(targetErrors({ ...TARGETS, next_reply: { minutes: 7.5 } }))).toEqual(['next_reply']);
    expect(Object.keys(targetErrors({ ...TARGETS, urgent_first_reply: { minutes: Number.NaN } }))).toEqual(['urgent_first_reply']);
    // Each field is named once, with a sentence to show beside it.
    const both = targetErrors({ ...TARGETS, first_reply: { minutes: 10_081 }, resolution: { business_days: 11 } });
    expect(Object.keys(both).sort()).toEqual(['first_reply', 'resolution']);
    expect(both.first_reply).toBe('Minutes: a whole number from 1 to 10,080.');
    expect(both.resolution).toBe('Business days: a whole number from 1 to 10.');
  });
});

describe('callback ranges must sit on quarter hours, run forward and not overlap', () => {
  it('accepts ranges that are on the quarter hour, run forward and may touch', () => {
    expect(rangeErrors(days({}))).toEqual({});
    expect(rangeErrors(days({ mon: [['09:00', '12:00']], tue: [] }))).toEqual({});
    // One ends when the next starts: that is not an overlap.
    expect(rangeErrors(days({ mon: [['09:00', '12:00'], ['12:00', '17:15']] }))).toEqual({});
    // Given out of order, still fine.
    expect(rangeErrors(days({ wed: [['13:00', '15:00'], ['09:00', '13:00']] }))).toEqual({});
  });

  it('names a time that is off the quarter hour', () => {
    expect(rangeErrors(days({ mon: [['09:10', '12:00']] }))).toEqual({ mon: 'Use times on the quarter hour: :00, :15, :30 or :45.' });
    expect(rangeErrors(days({ fri: [['09:00', '12:05']] }))).toEqual({ fri: 'Use times on the quarter hour: :00, :15, :30 or :45.' });
    expect(Object.keys(rangeErrors(days({ sun: [['9:00', '12:00']] })))).toEqual(['sun']);
  });

  it('names a range that does not end after it starts', () => {
    expect(rangeErrors(days({ tue: [['12:00', '09:00']] }))).toEqual({ tue: 'Each range must end after it starts.' });
    expect(rangeErrors(days({ tue: [['09:00', '09:00']] }))).toEqual({ tue: 'Each range must end after it starts.' });
  });

  it('names ranges that overlap, wherever they sit in the list', () => {
    const overlap = 'Ranges on one day must not overlap.';
    expect(rangeErrors(days({ mon: [['09:00', '12:00'], ['11:45', '14:00']] }))).toEqual({ mon: overlap });
    // One range inside another.
    expect(rangeErrors(days({ mon: [['09:00', '17:00'], ['10:00', '11:00']] }))).toEqual({ mon: overlap });
    // The overlapping pair given the later one first.
    expect(rangeErrors(days({ thu: [['13:00', '15:00'], ['09:00', '14:00']] }))).toEqual({ thu: overlap });
    // The overlap is with a range that is not the next one by position.
    expect(rangeErrors(days({ sat: [['09:00', '10:00'], ['13:00', '14:00'], ['09:30', '09:45']] }))).toEqual({ sat: overlap });
    // Another day's ranges never count.
    expect(rangeErrors(days({ mon: [['09:00', '12:00']], tue: [['11:00', '13:00']] }))).toEqual({});
  });

  it('reports each day once, and a bad time before a bad order before an overlap, as the server checks them', () => {
    const bad = rangeErrors(days({ mon: [['09:07', '12:00']], tue: [['12:00', '09:00']], wed: [['09:00', '12:00'], ['11:00', '13:00']], thu: [['09:00', '10:00']] }));
    expect(Object.keys(bad)).toEqual(['mon', 'tue', 'wed']);
    // A day with a bad time and an overlap says the time first.
    expect(rangeErrors(days({ fri: [['09:00', '12:00'], ['11:00', '13:10']] }))).toEqual({ fri: 'Use times on the quarter hour: :00, :15, :30 or :45.' });
    // A day with a backwards range and an overlap says the order first.
    expect(rangeErrors(days({ fri: [['09:00', '12:00'], ['11:00', '10:00']] }))).toEqual({ fri: 'Each range must end after it starts.' });
  });
});

describe('a day holds at most 24 callback ranges, as the server allows', () => {
  // 15-minute ranges half an hour apart: never overlapping, so only the count can fail.
  const ranges = (n: number): [string, string][] =>
    Array.from({ length: n }, (_, i) => {
      const start = i * 30;
      const t = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      return [t(start), t(start + 15)];
    });

  it('accepts 24 ranges in a day and names the limit at 25', () => {
    expect(rangeErrors(days({ mon: ranges(24) }))).toEqual({});
    expect(rangeErrors(days({ mon: ranges(25) }))).toEqual({ mon: 'A day holds at most 24 ranges.' });
    // Only the day that is over the limit says so.
    expect(rangeErrors(days({ mon: ranges(25), tue: ranges(24) }))).toEqual({ mon: 'A day holds at most 24 ranges.' });
  });
});

describe('keys from names', () => {
  it('folds accents, lower-cases and joins words with an underscore', () => {
    expect(keyFromName('Front Office')).toBe('front_office');
    expect(keyFromName('  Billing   ')).toBe('billing');
    expect(keyFromName('Café Équipe')).toBe('cafe_equipe');
    expect(keyFromName('Hygiene-Desk')).toBe('hygiene_desk');
    expect(keyFromName('Team 2 Desk')).toBe('team_2_desk');
  });

  it('drops other characters and starts with a letter', () => {
    expect(keyFromName("Dr. Smith's team!")).toBe('dr_smiths_team');
    expect(keyFromName('Billing & Insurance')).toBe('billing_insurance');
    expect(keyFromName('123 Billing')).toBe('billing');
    expect(keyFromName('7up')).toBe('up');
    expect(keyFromName('_Hidden')).toBe('hidden');
    expect(keyFromName('***')).toBe('');
    expect(keyFromName('')).toBe('');
  });

  it('keeps at most 32 characters, never ending on an underscore', () => {
    const long = keyFromName('Patient accounts and insurance claims follow up desk');
    expect(long).toBe('patient_accounts_and_insurance_c');
    expect(long).toHaveLength(32);
    // The 32nd character would be the separator.
    expect(keyFromName('abcdefghijklmnopqrstuvwxyzabcde fgh')).toBe('abcdefghijklmnopqrstuvwxyzabcde');
  });
});

describe('quarter-hour choices', () => {
  it('lists every quarter hour from one time to the other, both included', () => {
    expect(quarterHours('09:00', '10:00')).toEqual(['09:00', '09:15', '09:30', '09:45', '10:00']);
    expect(quarterHours('09:00', '09:00')).toEqual(['09:00']);
    const all = quarterHours('06:00', '20:00');
    expect(all).toHaveLength(57);
    expect(all[0]).toBe('06:00');
    expect(all[1]).toBe('06:15');
    expect(all.at(-1)).toBe('20:00');
    expect(all.every((t) => /^\d\d:(00|15|30|45)$/.test(t))).toBe(true);
  });

  it('is empty when the end comes before the start', () => {
    expect(quarterHours('10:00', '09:00')).toEqual([]);
  });
});

describe('what the callback hours save sends', () => {
  const hours: CallbackHours = {
    teams: {
      front_office: { days: { mon: [['09:00', '12:00']], tue: [], wed: [['13:00', '15:00']] }, per_slot: 2 },
      billing: { days: {}, per_slot: 1 },
      old_team: { days: { mon: [['09:00', '10:00']] }, per_slot: 1 },
    },
    lead_minutes: 45,
  };

  it('keeps only teams that exist, and only the days that have ranges', () => {
    expect(hoursPayload(hours, ['front_office', 'billing', 'clinical'])).toEqual({
      teams: {
        front_office: { days: { mon: [['09:00', '12:00']], wed: [['13:00', '15:00']] }, per_slot: 2 },
        billing: { days: {}, per_slot: 1 },
      },
      lead_minutes: 45,
    });
  });

  it('bounds the earliest callback to 15-240 whole minutes', () => {
    expect(leadMinutesError(15)).toBeNull();
    expect(leadMinutesError(240)).toBeNull();
    expect(leadMinutesError(14)).toBe('Earliest callback: a whole number of minutes from 15 to 240.');
    expect(leadMinutesError(241)).not.toBeNull();
    expect(leadMinutesError(30.5)).not.toBeNull();
    expect(leadMinutesError(Number.NaN)).not.toBeNull();
  });
});

describe('macro actions read in words', () => {
  const names = { labels: { balance: 'Balance', recall: 'Recall' }, teams: { billing: 'Billing' } };

  it('actions read in words, in order, joined with a dot', () => {
    const actions: MacroAction[] = [{ type: 'add_label', label: 'balance' }, { type: 'assign_to_me' }, { type: 'resolve' }];
    expect(actionWords(actions, names)).toBe('Add label Balance · Assign to me · Resolve');
    expect(actionWords([{ type: 'remove_label', label: 'recall' }, { type: 'set_team', team: 'billing' }, { type: 'set_team', team: null }], names)).toBe(
      'Remove label Recall · Move to team Billing · Take off its team',
    );
    expect(actionWords([{ type: 'set_priority', priority: 'urgent' }, { type: 'add_note', body: 'Private words stay out of the list' }], names)).toBe('Set priority urgent · Add a note');
    expect(actionWords([], names)).toBe('');
  });

  it('says so when a label or team is gone, and never invents a name', () => {
    expect(actionWords([{ type: 'add_label', label: 'old_one' }, { type: 'set_team', team: 'old_team' }], names)).toBe(
      'Add label old_one (deleted) · Move to team old_team (deleted)',
    );
  });
});

describe('macro previews and the caret', () => {
  it('previews the reply on one line, cut at the limit', () => {
    expect(bodyPreview('Hi {first_name},\n\n  thanks   for waiting.')).toBe('Hi {first_name}, thanks for waiting.');
    expect(bodyPreview('')).toBe('');
    expect(bodyPreview('a'.repeat(100), 20)).toBe(`${'a'.repeat(19)}…`);
    expect(bodyPreview('a'.repeat(20), 20)).toBe('a'.repeat(20));
  });

  it('inserts at the caret, over a selection, and says where the caret goes', () => {
    expect(insertAt('Hi , thanks', 3, 3, '{first_name}')).toEqual({ text: 'Hi {first_name}, thanks', caret: 15 });
    expect(insertAt('Hi NAME, thanks', 3, 7, '{first_name}')).toEqual({ text: 'Hi {first_name}, thanks', caret: 15 });
    expect(insertAt('', 0, 0, '{human_name}')).toEqual({ text: '{human_name}', caret: 12 });
    // A selection given backwards, and one past the end, still land inside the text.
    expect(insertAt('abc', 3, 1, 'X')).toEqual({ text: 'aX', caret: 2 });
    expect(insertAt('abc', 9, 9, 'X')).toEqual({ text: 'abcX', caret: 4 });
  });

  it('moves one macro up or down, and stays put at an end', () => {
    expect(moveId([1, 2, 3], 2, -1)).toEqual([2, 1, 3]);
    expect(moveId([1, 2, 3], 2, 1)).toEqual([1, 3, 2]);
    expect(moveId([1, 2, 3], 1, -1)).toEqual([1, 2, 3]);
    expect(moveId([1, 2, 3], 3, 1)).toEqual([1, 2, 3]);
    expect(moveId([1, 2, 3], 9, 1)).toEqual([1, 2, 3]);
  });
});

describe('what the server would refuse in a macro', () => {
  const ok: MacroInput = { title: 'Balance', body: 'Hi {first_name}', actions: [{ type: 'add_label', label: 'balance' }] };

  it('accepts a macro that is within every limit, at each edge', () => {
    expect(macroProblem(ok)).toBeNull();
    expect(macroProblem({ ...ok, title: 'a'.repeat(60), body: 'a'.repeat(1600) })).toBeNull();
    expect(macroProblem({ title: 'x', body: '', actions: [{ type: 'add_note', body: 'n'.repeat(1000) }] })).toBeNull();
    expect(macroProblem({ title: 'x', body: '', actions: [...Array.from({ length: 4 }, () => ({ type: 'assign_to_me' as const })), { type: 'resolve' }] })).toBeNull();
    expect(macroProblem({ ...ok, body: 'Hi {first_name} at {practice_name}, call {practice_phone}: {human_name} or {my_first_name}' })).toBeNull();
  });

  it('names the first problem, in the order a person fixes them', () => {
    expect(macroProblem({ ...ok, title: '  ' })).toBe('Give the macro a title of up to 60 characters.');
    expect(macroProblem({ ...ok, title: 'a'.repeat(61) })).toBe('Give the macro a title of up to 60 characters.');
    expect(macroProblem({ ...ok, body: 'a'.repeat(1601) })).toBe('The reply is too long: 1,600 characters at most.');
    expect(macroProblem({ ...ok, body: 'Hi {patient}' })).toBe('The reply has a placeholder that does not exist. Add them with the buttons.');
    expect(macroProblem({ ...ok, body: 'Hi {First_Name}' })).toBe('The reply has a placeholder that does not exist. Add them with the buttons.');
    // A brace left once the five are taken out is refused with the same words.
    for (const body of ['{{first_name}}', '{ first_name }', '{first_name', 'first_name}', 'Use { for a set', 'Hi {first_name}}']) {
      expect(macroProblem({ ...ok, body }), body).toBe('The reply has a placeholder that does not exist. Add them with the buttons.');
    }
    expect(macroProblem({ ...ok, body: '{first_name} {practice_name}' })).toBeNull();
    expect(macroProblem({ title: 'x', body: ' ', actions: [] })).toBe('Write a reply or add at least one action.');
    expect(macroProblem({ title: 'x', body: '', actions: Array.from({ length: 6 }, () => ({ type: 'assign_to_me' as const })) })).toBe('A macro holds at most 5 actions.');
    expect(macroProblem({ title: 'x', body: '', actions: [{ type: 'add_note', body: ' ' }] })).toBe('A note needs 1 to 1,000 characters.');
    expect(macroProblem({ title: 'x', body: '', actions: [{ type: 'add_label', label: '' }] })).toBe('Pick a label for each label action.');
    expect(macroProblem({ title: 'x', body: '', actions: [{ type: 'remove_label', label: '' }] })).toBe('Pick a label for each label action.');
    expect(macroProblem({ title: 'x', body: '', actions: [{ type: 'add_note', body: 'n'.repeat(1001) }] })).toBe('A note needs 1 to 1,000 characters.');
    // Resolve is last, and a macro that resolves writes no reply.
    expect(macroProblem({ title: 'x', body: '', actions: [{ type: 'resolve' }, { type: 'assign_to_me' }] })).toBe('Resolve has to be the last action, and a macro that resolves has no reply.');
    expect(macroProblem({ title: 'x', body: 'Done', actions: [{ type: 'resolve' }] })).toBe('Resolve has to be the last action, and a macro that resolves has no reply.');
  });

  it('puts the server\'s refusals in words', () => {
    expect(macroSaveError('macro_exists')).toBe('Another macro already has that title.');
    expect(macroSaveError('macros_full')).toBe('There are 50 macros, the most there can be. Delete one first.');
    expect(macroSaveError('unknown_label')).toBe('A label in this macro no longer exists. Pick another.');
    expect(macroSaveError('unknown_team')).toBe('A team in this macro no longer exists. Pick another.');
    expect(macroSaveError('not_found')).toBe('That macro is already gone. The list has been refreshed.');
    expect(macroSaveError('something_else')).toBeNull();
  });
});
