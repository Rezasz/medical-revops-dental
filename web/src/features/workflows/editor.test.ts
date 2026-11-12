import { readFileSync } from 'node:fs';
import type { CadenceSettings, CadenceStep, SettingsIssue } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import {
  canAddStep,
  confirmBody,
  opensReview,
  savePath,
  confirmLeave,
  versionLine,
  counterText,
  fieldLabel,
  firstIssueTarget,
  focusTarget,
  issuesOf,
  liveForDraft,
  scenarioOptions,
  stepErrors,
  insertField,
  isDirty,
  issueText,
  issuesByField,
  issuesByStep,
  nextStepId,
  reduceDraft,
  saveBody,
  smsSegments,
  timingWords,
  windowWarning,
  type Draft,
} from './editor';
import { RECALL_LIVE, RECALL_SETTINGS } from './fixtures';

// A demo jump: the browser says Mon Nov 9, 10:00 in Phoenix; the server is on Wed Nov 11, 10:00.
const serverTwoDaysAhead = (): void => {
  const browser = Date.parse('2026-11-09T17:00:00.000Z');
  vi.useFakeTimers();
  vi.setSystemTime(browser);
  noteServerTime('2026-11-11T17:00:00.000Z', browser);
};
afterEach(() => {
  vi.useRealTimers();
  resetServerTime();
});

const draft = (over: Partial<CadenceSettings> = {}): Draft => ({ name: 'Recall', description: 'Patients due for a cleaning', settings: { ...RECALL_SETTINGS, ...over } });
const steps = (d: Draft): CadenceStep[] => d.settings.steps;
const ids = (d: Draft): string[] => steps(d).map((s) => s.id);
const offset = (s: CadenceStep): number => ('day' in s.timing ? s.timing.day : s.timing.hours);
const text = (s: CadenceStep): string | undefined => (s.kind === 'task' ? s.title : s.kind === 'call' ? s.fallback.template : s.template);

describe('reduceDraft: steps', () => {
  it('add, remove and move keep ids unique and offsets increasing; moving swaps timings, not texts', () => {
    let d = draft();
    // Add: 14 days after the last, of the chosen kind, with the lowest unused id.
    d = reduceDraft(d, { type: 'step.add', kind: 'message' });
    expect(ids(d)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8']);
    const added = steps(d)[7] as CadenceStep;
    expect(added).toMatchObject({ id: 's8', kind: 'message', channel: 'sms', timing: { day: 104, at: '10:00' } });
    expect(text(added)).toMatch(/STOP/);
    // Remove s3: the ids stay with their steps, and the next add takes the hole.
    d = reduceDraft(d, { type: 'step.remove', id: 's3' });
    expect(ids(d)).toEqual(['s1', 's2', 's4', 's5', 's6', 's7', 's8']);
    d = reduceDraft(d, { type: 'step.add', kind: 'task', team_key: 'front_office' });
    expect(ids(d)).toEqual(['s1', 's2', 's4', 's5', 's6', 's7', 's8', 's3']);
    expect(steps(d)[7]).toMatchObject({ id: 's3', kind: 'task', team_key: 'front_office', timing: { day: 118 } });
    expect(new Set(ids(d)).size).toBe(ids(d).length);
    const offsets = steps(d).map(offset);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(new Set(offsets).size).toBe(offsets.length);

    // Move s2 down: it takes s4's timing, s4 takes s2's; ids and texts stay with their steps.
    const before = Object.fromEntries(steps(d).map((s) => [s.id, s]));
    const moved = reduceDraft(d, { type: 'step.move', id: 's2', dir: 1 });
    expect(ids(moved)).toEqual(['s1', 's4', 's2', 's5', 's6', 's7', 's8', 's3']);
    const after = Object.fromEntries(steps(moved).map((s) => [s.id, s]));
    expect(after.s2).toEqual({ ...before.s2, timing: before.s4?.timing });
    expect(after.s4).toEqual({ ...before.s4, timing: before.s2?.timing });
    expect(text(after.s2 as CadenceStep)).toBe(text(before.s2 as CadenceStep));
    expect(text(after.s4 as CadenceStep)).toBe(text(before.s4 as CadenceStep));
    // Every other step is untouched, and the offsets in order are the same list as before.
    for (const id of ['s1', 's5', 's6', 's7', 's8', 's3']) expect(after[id]).toEqual(before[id]);
    expect(steps(moved).map(offset)).toEqual(offsets);
    // Up undoes it.
    expect(reduceDraft(moved, { type: 'step.move', id: 's2', dir: -1 })).toEqual(d);
    // The first cannot go up and the last cannot go down.
    expect(reduceDraft(d, { type: 'step.move', id: 's1', dir: -1 })).toEqual(d);
    expect(reduceDraft(d, { type: 'step.move', id: 's3', dir: 1 })).toEqual(d);
    expect(reduceDraft(d, { type: 'step.move', id: 'zz', dir: 1 })).toEqual(d);
    // The last step cannot be removed.
    const one = draft({ steps: [RECALL_SETTINGS.steps[0] as CadenceStep] });
    expect(reduceDraft(one, { type: 'step.remove', id: 's1' })).toEqual(one);
    expect(reduceDraft(d, { type: 'step.remove', id: 'zz' })).toEqual(d);
  });

  it('adds by kind: the defaults carry the STOP line, an hours anchor adds 14 days of hours, and 12 steps is the most', () => {
    const base = draft();
    const kinds = (['message', 'assistant', 'call', 'task'] as const).map((kind) => steps(reduceDraft(base, { type: 'step.add', kind, scenario_key: 'recall_reply', team_key: 'front_office' })).at(-1) as CadenceStep);
    expect(kinds.map((s) => s.kind)).toEqual(['message', 'assistant', 'call', 'task']);
    expect(kinds[1]).toMatchObject({ scenario_key: 'recall_reply', channel: 'sms' });
    expect(kinds[2]).toMatchObject({ kind: 'call', fallback: { template: expect.stringContaining('STOP') } });
    // No field the form would not show: no subject, no Spanish text, on a new message.
    expect(Object.keys(kinds[0] as object).sort()).toEqual(['channel', 'id', 'kind', 'template', 'timing']);
    const hourly = draft({ steps: [{ id: 's1', timing: { hours: 24 }, kind: 'message', channel: 'sms', template: 'x STOP' }] });
    expect(steps(reduceDraft(hourly, { type: 'step.add', kind: 'message' }))[1]?.timing).toEqual({ hours: 360 });
    // The last offset at its bound leaves no room, and neither does a twelfth step.
    expect(canAddStep(base)).toBe(true);
    expect(canAddStep(draft({ steps: [{ id: 's1', timing: { day: 365 }, kind: 'message', channel: 'sms', template: 'x STOP' }] }))).toBe(false);
    expect(canAddStep(draft({ steps: [{ id: 's1', timing: { hours: 720 }, kind: 'message', channel: 'sms', template: 'x STOP' }] }))).toBe(false);
    let full = draft({ steps: [{ id: 's1', timing: { day: -300 }, kind: 'message', channel: 'sms', template: 'x STOP' }] });
    for (let i = 0; i < 11; i++) full = reduceDraft(full, { type: 'step.add', kind: 'message' });
    expect(steps(full)).toHaveLength(12);
    expect(canAddStep(full)).toBe(false);
    expect(reduceDraft(full, { type: 'step.add', kind: 'message' })).toEqual(full);
  });

  it('set patches one step; changing the kind keeps its id, timing and label and what text it can', () => {
    const d = draft();
    const set = reduceDraft(d, { type: 'step.set', id: 's2', patch: { channel: 'email', subject: 'Hello' } as Partial<CadenceStep> });
    expect(steps(set)[1]).toMatchObject({ id: 's2', channel: 'email', subject: 'Hello' });
    expect(steps(set)[0]).toEqual(steps(d)[0]);
    // message -> call: the text moves to the fallback; call -> task: the id and timing stay.
    const call = reduceDraft(d, { type: 'step.set', id: 's2', patch: { kind: 'call' } as Partial<CadenceStep> });
    expect(steps(call)[1]).toMatchObject({ id: 's2', kind: 'call', timing: steps(d)[1]?.timing, fallback: { template: text(steps(d)[1] as CadenceStep) } });
    const task = reduceDraft(call, { type: 'step.set', id: 's2', patch: { kind: 'task', team_key: 'billing' } as Partial<CadenceStep> });
    expect(steps(task)[1]).toMatchObject({ id: 's2', kind: 'task', team_key: 'billing', timing: steps(d)[1]?.timing });
    expect(Object.keys(steps(task)[1] as object)).not.toContain('fallback');
    // An unknown id changes nothing.
    expect(reduceDraft(d, { type: 'step.set', id: 'zz', patch: { label: 'x' } })).toEqual(d);
  });
});

describe('reduceDraft: the rest of the form', () => {
  it('params, exits, exhausted, cap, meta and reset', () => {
    const d = draft();
    expect(reduceDraft(d, { type: 'params.set', name: 'before_due_days', value: 45 }).settings.audience.params).toEqual({ before_due_days: 45, overdue_max_days: 365 });
    // Exits toggle in and out, in one canonical order, and the audience's other exits stay.
    const off = reduceDraft(d, { type: 'exit.toggle', exit: 'replied' });
    expect(off.settings.exit_on).toEqual(['booked']);
    expect(reduceDraft(off, { type: 'exit.toggle', exit: 'paid' }).settings.exit_on).toEqual(['booked', 'paid']);
    expect(reduceDraft(reduceDraft(off, { type: 'exit.toggle', exit: 'replied' }), { type: 'exit.toggle', exit: 'booked' }).settings.exit_on).toEqual(['replied']);
    expect(reduceDraft(d, { type: 'exhausted.set', value: null }).settings.on_exhausted).toBeNull();
    expect(reduceDraft(d, { type: 'exhausted.set', value: { team_key: 'billing', title: 'Call' } }).settings.on_exhausted).toEqual({ team_key: 'billing', title: 'Call' });
    expect(reduceDraft(d, { type: 'cap.set', value: 120 }).settings.daily_cap).toBe(120);
    expect(reduceDraft(d, { type: 'cap.set', value: 9000 }).settings.daily_cap).toBe(500);
    expect(reduceDraft(d, { type: 'cap.set', value: 0 }).settings.daily_cap).toBe(1);
    expect(reduceDraft(d, { type: 'cap.set', value: 12.7 }).settings.daily_cap).toBe(13);
    expect(reduceDraft(d, { type: 'meta.set', name: 'Spring recall' })).toMatchObject({ name: 'Spring recall', description: d.description });
    expect(reduceDraft(d, { type: 'meta.set', description: 'New' })).toMatchObject({ name: 'Recall', description: 'New' });
    const other = draft({ daily_cap: 3 });
    expect(reduceDraft(d, { type: 'reset', to: other })).toEqual(other);
    // The reducer never changes the draft it is given.
    expect(d).toEqual(draft());
  });
});

describe('nextStepId', () => {
  it('a new step id is the lowest unused s<n>', () => {
    const mk = (...n: number[]): CadenceStep[] => n.map((i) => ({ id: `s${i}`, timing: { day: i }, kind: 'task', team_key: 't', title: 'x' }));
    expect(nextStepId([])).toBe('s1');
    expect(nextStepId(mk(1, 2, 3))).toBe('s4');
    expect(nextStepId(mk(1, 3))).toBe('s2');
    expect(nextStepId(mk(2, 3))).toBe('s1');
    expect(nextStepId(mk(1, 2, 4, 5))).toBe('s3');
    // Never an id in use, whatever the order.
    expect(nextStepId(mk(3, 1, 2))).toBe('s4');
    expect(nextStepId(mk(10, 1))).toBe('s2');
  });
});

describe('smsSegments', () => {
  it('SMS segments: 160 and 153 per part for plain text, 70 and 67 with an emoji or accent', () => {
    const plain = (n: number): string => 'a'.repeat(n);
    expect(smsSegments('')).toEqual({ segments: 0, perSegment: 160, unicode: false });
    expect(smsSegments(plain(160))).toEqual({ segments: 1, perSegment: 160, unicode: false });
    expect(smsSegments(plain(161))).toEqual({ segments: 2, perSegment: 153, unicode: false });
    expect(smsSegments(plain(306))).toEqual({ segments: 2, perSegment: 153, unicode: false });
    expect(smsSegments(plain(307))).toEqual({ segments: 3, perSegment: 153, unicode: false });
    // An accent or an emoji makes it Unicode: 70, then 67 a part.
    expect(smsSegments(`${plain(69)}é`)).toEqual({ segments: 1, perSegment: 70, unicode: true });
    expect(smsSegments(`${plain(70)}é`)).toEqual({ segments: 2, perSegment: 67, unicode: true });
    expect(smsSegments(`${plain(134)}á`)).toEqual({ segments: 3, perSegment: 67, unicode: true });
    expect(smsSegments(`${plain(130)}ñ`)).toEqual({ segments: 2, perSegment: 67, unicode: true });
    expect(smsSegments('Hola 😀')).toEqual({ segments: 1, perSegment: 70, unicode: true });
    // An emoji is two units, so 68 plain characters and one emoji is 70: still one text; one more is two.
    expect(smsSegments(`${plain(68)}😀`).segments).toBe(1);
    expect(smsSegments(`${plain(69)}😀`).segments).toBe(2);
    // An accent counts 160 per part nowhere: 100 characters with one is two texts, not one.
    expect(smsSegments(`${plain(99)}ó`).segments).toBe(2);
    // GSM extension characters take two places.
    expect(smsSegments('{'.repeat(80))).toEqual({ segments: 1, perSegment: 160, unicode: false });
    expect(smsSegments('{'.repeat(81)).segments).toBe(2);
  });

  it('the counter reads "142 · 1 text" and "2 texts"', () => {
    expect(counterText('a'.repeat(142))).toBe('142 · 1 text');
    expect(counterText('a'.repeat(200))).toBe('200 · 2 texts');
    expect(counterText('')).toBe('0 · 0 texts');
    expect(counterText(`${'a'.repeat(99)}ó`)).toBe('100 · 2 texts');
  });
});

describe('insertField', () => {
  it('a field chip inserts at the caret', () => {
    expect(insertField('Hi , see you', 3, 'first_name')).toEqual({ text: 'Hi {first_name}, see you', caret: 3 + '{first_name}'.length });
    expect(insertField('Hi', 0, 'practice_name')).toEqual({ text: '{practice_name}Hi', caret: 15 });
    expect(insertField('Hi', 2, 'first_name')).toEqual({ text: 'Hi{first_name}', caret: 14 });
    expect(insertField('', 0, 'first_name')).toEqual({ text: '{first_name}', caret: 12 });
    // A caret outside the text is the nearest end.
    expect(insertField('Hi', 99, 'x_y').text).toBe('Hi{x_y}');
    expect(insertField('Hi', -4, 'x_y').text).toBe('{x_y}Hi');
    // The caret lands after the field, so the next chip follows it.
    const first = insertField('Hello', 5, 'first_name');
    expect(insertField(first.text, first.caret, 'practice_name').text).toBe('Hello{first_name}{practice_name}');
  });
});

describe('issues', () => {
  const s = RECALL_SETTINGS.steps;
  const issue = (path: string, code: SettingsIssue['code'], more: Partial<SettingsIssue> = {}): SettingsIssue => ({ path, code, ...more });

  it('server issues land on their step and field as plain sentences', () => {
    const issues = [
      issue('steps.1.template', 'stop_line_required'),
      issue('steps.2.template_es', 'unknown_placeholder', { field: 'pay_lnk' }),
      issue('steps.0.subject', 'too_long'),
      issue('steps.3.fallback.template', 'template_flagged', { card: 'money' }),
      issue('steps.4.timing', 'offsets_order'),
      issue('audience.params', 'out_of_range'),
      issue('daily_cap', 'out_of_range'),
      issue('on_exhausted.team_key', 'unknown_team'),
      issue('steps.9.template', 'invalid'),
    ];
    const by = issuesByStep(issues, s, { cardTitles: { money: 'Money' } });
    // Step ids, not positions: step 2 of the array is s2.
    expect(by.s2).toEqual(["Texts must say how to opt out, e.g. 'Reply STOP to opt out.'"]);
    expect(by.s3).toEqual(["{pay_lnk} isn't a field you can use here. Use the chips above the text."]);
    expect(by.s1).toEqual(['Too long: 120 characters at most.']);
    expect(by.s4).toEqual(['The Money guardrail would hold this text. Remove prices, diagnoses or names of staff speaking.']);
    expect(by.s5).toEqual(['Steps must be in time order.']);
    expect(by.s1).not.toContain("Texts must say how to opt out, e.g. 'Reply STOP to opt out.'");
    expect(by.audience).toEqual(['Check the audience settings.']);
    // A path with no step in the draft (or none at all) is a general issue.
    expect(by.general).toEqual(['The daily cap must be between 1 and 500.', 'Check this field.', 'Check this field.']);
    expect(Object.keys(by).sort()).toEqual(['audience', 'general', 's1', 's2', 's3', 's4', 's5']);
  });

  it('the plain sentences, one per code', () => {
    expect(issueText(issue('steps.0.template', 'unknown_placeholder', { field: 'x' }))).toBe("{x} isn't a field you can use here. Use the chips above the text.");
    expect(issueText(issue('steps.0.template', 'unknown_placeholder'))).toBe("That isn't a field you can use here. Use the chips above the text.");
    expect(issueText(issue('steps.0.template', 'stop_line_required'))).toBe("Texts must say how to opt out, e.g. 'Reply STOP to opt out.'");
    expect(issueText(issue('steps.0.template', 'template_flagged', { card: 'clinical' }))).toBe('The clinical guardrail would hold this text. Remove prices, diagnoses or names of staff speaking.');
    expect(issueText(issue('steps.0.template', 'template_flagged'), { cardTitles: {} })).toBe('A guardrail would hold this text. Remove prices, diagnoses or names of staff speaking.');
    expect(issueText(issue('steps.0.template', 'too_long'), { limit: 480 })).toBe('Too long: 480 characters at most.');
    expect(issueText(issue('steps.0.template', 'too_long'), { empty: true })).toBe('Write the message.');
    expect(issueText(issue('steps.0.timing', 'offsets_order'))).toBe('Steps must be in time order.');
    expect(issueText(issue('x', 'out_of_range'), { label: 'The daily cap', min: 1, max: 500 })).toBe('The daily cap must be between 1 and 500.');
    for (const code of ['unknown_scenario', 'unknown_team', 'digit_run', 'invalid'] as const) expect(issueText(issue('x', code)), code).toBe('Check this field.');
  });

  it('an audience number out of range names its field with the range', () => {
    const params = [{ name: 'before_due_days', label: 'Start before the due date', type: 'int' as const, min: 0, max: 60, default: 30 }, { name: 'overdue_max_days', label: 'Stop after overdue by', type: 'int' as const, min: 0, max: 730, default: 365 }];
    const by = issuesByStep([issue('audience.params', 'out_of_range')], s, { params, values: { before_due_days: 90, overdue_max_days: 365 } });
    expect(by.audience).toEqual(['Start before the due date must be between 0 and 60.']);
    expect(issuesByStep([issue('steps.0.timing', 'out_of_range')], s).s1).toEqual(['The day must be between -365 and 365.']);
  });

  it('issues by field: each lands under the field its path names, on the step it names', () => {
    const by = issuesByField(
      [issue('steps.1.template', 'stop_line_required'), issue('steps.1.template_es', 'too_long'), issue('steps.3.fallback.template', 'stop_line_required'), issue('steps.0.subject', 'too_long'), issue('steps.2.timing', 'offsets_order'), issue('steps.3.scenario_key', 'unknown_scenario'), issue('audience.params', 'out_of_range'), issue('name', 'digit_run')],
      s,
    );
    expect(Object.keys(by).sort()).toEqual(['audience:params', 'general:name', 's1:subject', 's2:template', 's2:template_es', 's3:timing', 's4:scenario_key', 's4:template'].sort());
    expect(by['s2:template']).toHaveLength(1);
    expect(by['s4:template']).toEqual(["Texts must say how to opt out, e.g. 'Reply STOP to opt out.'"]);
  });
});

describe('isDirty', () => {
  it('dirty only when the draft differs from what was saved', () => {
    const saved = draft();
    expect(isDirty(saved, draft())).toBe(false);
    // The same content, built again, key order and exit order aside.
    const again: Draft = JSON.parse(JSON.stringify(saved)) as Draft;
    again.settings.exit_on = ['replied', 'booked'];
    expect(isDirty(saved, again)).toBe(false);
    expect(isDirty(saved, reduceDraft(saved, { type: 'cap.set', value: 51 }))).toBe(true);
    expect(isDirty(saved, reduceDraft(saved, { type: 'meta.set', name: 'x' }))).toBe(true);
    expect(isDirty(saved, reduceDraft(saved, { type: 'step.remove', id: 's7' }))).toBe(true);
    expect(isDirty(saved, reduceDraft(saved, { type: 'step.set', id: 's1', patch: { label: 'First' } }))).toBe(true);
    // A change undone is clean again.
    const changed = reduceDraft(saved, { type: 'cap.set', value: 51 });
    expect(isDirty(saved, reduceDraft(changed, { type: 'cap.set', value: 50 }))).toBe(false);
    expect(isDirty(saved, reduceDraft(changed, { type: 'reset', to: saved }))).toBe(false);
  });
});

describe('timingWords', () => {
  it('timing words for before, on and after the anchor, and hours', () => {
    const due = 'the due date';
    expect(timingWords({ day: -30 }, 'date', due)).toBe('30 days before the due date');
    expect(timingWords({ day: -1 }, 'date', due)).toBe('1 day before the due date');
    expect(timingWords({ day: 0 }, 'date', due)).toBe('On the due date');
    expect(timingWords({ day: 14, at: '10:00' }, 'date', due)).toBe('14 days after the due date');
    expect(timingWords({ day: 1 }, 'date', due)).toBe('1 day after the due date');
    expect(timingWords({ hours: 0 }, 'instant', 'the enquiry')).toBe('At the enquiry');
    expect(timingWords({ hours: 1 }, 'instant', 'the enquiry')).toBe('1 hour after the enquiry');
    expect(timingWords({ hours: 24 }, 'instant', 'the enquiry')).toBe('24 hours after the enquiry');
  });
});

describe('windowWarning', () => {
  it('a time outside the send window warns', () => {
    const warn = 'Waits for the send window (8:00 AM–7:00 PM)';
    expect(windowWarning('07:45')).toBe(warn);
    expect(windowWarning('00:00')).toBe(warn);
    expect(windowWarning('18:59')).toBe(warn);
    expect(windowWarning('19:00')).toBe(warn);
    expect(windowWarning('23:45')).toBe(warn);
    for (const ok of ['08:00', '10:00', '18:30', '18:45']) expect(windowWarning(ok), ok).toBeNull();
    // No time of its own is the default 10:00.
    expect(windowWarning(undefined)).toBeNull();
  });
});

describe('saveBody', () => {
  it('a save sends only what the form showed: no subject on a text, no empty Spanish, name and description only when changed', () => {
    const saved = draft();
    const leftover = reduceDraft(saved, { type: 'step.set', id: 's2', patch: { subject: 'Left over', template_es: '' } as Partial<CadenceStep> });
    const body = saveBody(saved, leftover, undefined);
    const s2 = body.settings.steps[1] as Record<string, unknown>;
    expect(s2).not.toHaveProperty('subject');
    expect(s2).not.toHaveProperty('template_es');
    expect(body).not.toHaveProperty('name');
    expect(body).not.toHaveProperty('description');
    expect(body).not.toHaveProperty('preview_token');
    // An email step keeps its subject; a Spanish text that is there is sent.
    const email = reduceDraft(saved, { type: 'step.set', id: 's2', patch: { channel: 'email', subject: 'Hello', template_es: 'Hola. STOP' } as Partial<CadenceStep> });
    expect(saveBody(saved, email, 'tok').settings.steps[1]).toMatchObject({ subject: 'Hello', template_es: 'Hola. STOP' });
    expect(saveBody(saved, email, 'tok').preview_token).toBe('tok');
    // A step's own other fields survive (the first step has a subject and a preferred channel).
    expect(saveBody(saved, saved).settings.steps[0]).toEqual(saved.settings.steps[0]);
    expect(saveBody(saved, reduceDraft(saved, { type: 'meta.set', name: 'New', description: 'D' }))).toMatchObject({ name: 'New', description: 'D' });
    // The draft is not changed by the clean-up.
    expect((leftover.settings.steps[1] as { subject?: string }).subject).toBe('Left over');
  });
});

describe('saving never sends an empty name for a step', () => {
  it('a blank label is left out, a real one is kept', () => {
    const saved = draft();
    const blank = reduceDraft(saved, { type: 'step.set', id: 's2', patch: { label: '   ' } });
    expect(saveBody(saved, blank).settings.steps[1]).not.toHaveProperty('label');
    expect(saveBody(saved, reduceDraft(saved, { type: 'step.set', id: 's2', patch: { label: ' Nudge ' } })).settings.steps[1]).toMatchObject({ label: 'Nudge' });
    // The server's `label` has no blank form, so a blank one is no change against a step that had none.
    expect(isDirty(saved, blank)).toBe(false);
  });
});

describe('the diagram keeps the counts of steps that still exist', () => {
  it('a step added in the draft has no counts; one removed has none left; the rest keep theirs', () => {
    const saved = RECALL_SETTINGS;
    const added = reduceDraft(draft(), { type: 'step.add', kind: 'message' }).settings;
    const live = liveForDraft(RECALL_LIVE, saved, added);
    expect(live?.steps.map((x) => x.step_id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7']);
    expect(live?.steps[0]).toEqual(RECALL_LIVE.steps[0]);
    const removed = reduceDraft(draft(), { type: 'step.remove', id: 's3' }).settings;
    expect(liveForDraft(RECALL_LIVE, saved, removed)?.steps.map((x) => x.step_id)).toEqual(['s1', 's2', 's4', 's5', 's6', 's7']);
    // By id, as the contract says: a draft that gives a removed id to a new step shows that id's counts.
    const reused = reduceDraft(reduceDraft(draft(), { type: 'step.remove', id: 's7' }), { type: 'step.add', kind: 'task', team_key: 'x' }).settings;
    expect(reused.steps.at(-1)?.id).toBe('s7');
    expect(liveForDraft(RECALL_LIVE, saved, reused)?.steps.some((x) => x.step_id === 's7')).toBe(true);
    expect(liveForDraft(RECALL_LIVE, saved, reused)?.steps.find((x) => x.step_id === 's7')).toEqual(RECALL_LIVE.steps[6]);
    expect(liveForDraft(null, saved, added)).toBeNull();
    // Everything but the steps is the live answer's own.
    expect(liveForDraft(RECALL_LIVE, saved, added)?.audience).toEqual(RECALL_LIVE.audience);
  });
});

describe('?step= and the first issue', () => {
  it('?step=<id> focuses that step\'s card; an unknown id is ignored', () => {
    expect(focusTarget('s3', RECALL_SETTINGS.steps)).toBe('s3');
    for (const bad of ['zz', 's99', '', null, 'S3', 's3 ']) expect(focusTarget(bad, RECALL_SETTINGS.steps), String(bad)).toBeNull();
  });

  it('the first issue is the one scrolled into view: its step, the audience or the form', () => {
    const s = RECALL_SETTINGS.steps;
    const at = (...paths: string[]) => firstIssueTarget(paths.map((path) => ({ path, code: 'invalid' as const })), s);
    expect(at('steps.2.template', 'steps.0.timing')).toBe('s3');
    expect(at('audience.params', 'steps.0.timing')).toBe('audience');
    expect(at('daily_cap')).toBe('general');
    expect(at('steps.40.template')).toBe('general');
    expect(at()).toBeNull();
  });

  it('a step\'s errors by field, with the ones the card has no field for under "other"', () => {
    const s = RECALL_SETTINGS.steps;
    const by = issuesByField([{ path: 'steps.1.template', code: 'stop_line_required' }, { path: 'steps.1.timing', code: 'offsets_order' }, { path: 'steps.1.id', code: 'invalid' }, { path: 'steps.0.template', code: 'too_long' }], s);
    expect(Object.keys(stepErrors(by, 's2')).sort()).toEqual(['other', 'template', 'timing']);
    expect(stepErrors(by, 's2').template).toEqual(["Texts must say how to opt out, e.g. 'Reply STOP to opt out.'"]);
    expect(stepErrors(by, 's2').other).toEqual(['Check this field.']);
    // An issue for s1 is not s2's.
    expect(Object.keys(stepErrors(by, 's1'))).toEqual(['template']);
    expect(stepErrors(by, 's5')).toEqual({});
  });
});

describe('what the server\'s refusal body holds', () => {
  it('issuesOf reads invalid_settings\' issues, and nothing else', () => {
    const issue = { path: 'steps.0.template', code: 'stop_line_required' };
    expect(issuesOf({ error: 'invalid_settings', issues: [issue, { path: 'steps.1.template', code: 'template_flagged', card: 'money' }] })).toEqual([issue, { path: 'steps.1.template', code: 'template_flagged', card: 'money' }]);
    expect(issuesOf({ error: 'invalid_settings', issues: [issue, { code: 'x' }, 7, null, { path: 5, code: 'x' }] })).toEqual([issue]);
    for (const body of [null, undefined, 'x', {}, { issues: 'no' }, { error: 'other', issues: [issue] }]) expect(issuesOf(body), JSON.stringify(body)).toEqual([]);
  });
});

describe('the scenario Select', () => {
  const list = [{ key: 'recall_reply', title: 'Recall reply' }, { key: 'balance_reply', title: 'Balance reply' }];
  it('lists the scenarios; a key the list no longer has stays selected, as "Missing scenario"', () => {
    expect(scenarioOptions(list, 'balance_reply')).toEqual({ options: [{ value: 'recall_reply', label: 'Recall reply' }, { value: 'balance_reply', label: 'Balance reply' }], missing: false });
    const gone = scenarioOptions(list, 'deleted_one');
    expect(gone.missing).toBe(true);
    expect(gone.options).toEqual([{ value: 'deleted_one', label: 'Missing scenario' }, { value: 'recall_reply', label: 'Recall reply' }, { value: 'balance_reply', label: 'Balance reply' }]);
    // A step with no scenario yet is not "missing"; it asks for one.
    expect(scenarioOptions(list, '')).toEqual({ options: [{ value: '', label: 'Pick a scenario' }, ...list.map((l) => ({ value: l.key, label: l.title }))], missing: false });
    // Until the list has loaded nothing is judged missing, and the key reads as itself.
    expect(scenarioOptions(null, 'recall_reply')).toEqual({ options: [{ value: 'recall_reply', label: 'recall_reply' }], missing: false });
  });

  it('field chips read as people say them', () => {
    expect(fieldLabel('first_name')).toBe('First name');
    expect(fieldLabel('practice_name')).toBe('Practice name');
    expect(fieldLabel('practice_phone')).toBe('Practice phone');
    expect(fieldLabel('human_name')).toBe('Contact first name');
    expect(fieldLabel('pay_link')).toBe('Pay link');
  });
});

describe('leaving and the version line', () => {
  it('leaving with unsaved changes asks "Discard your changes?"; a clean form never asks', () => {
    const asked: string[] = [];
    const ask = (yes: boolean) => (m: string) => {
      asked.push(m);
      return yes;
    };
    expect(confirmLeave(false, ask(false))).toBe(true);
    expect(asked).toEqual([]);
    expect(confirmLeave(true, ask(true))).toBe(true);
    expect(confirmLeave(true, ask(false))).toBe(false);
    expect(asked).toEqual(['Discard your changes?', 'Discard your changes?']);
  });

  it('version line: "Version 3 · saved 2 h ago by Sam Rivera"', () => {
    const now = new Date('2026-11-12T17:00:00.000Z');
    expect(versionLine(3, '2026-11-12T15:00:00.000Z', 'Sam Rivera', now)).toBe('Version 3 · saved 2 h ago by Sam Rivera');
    expect(versionLine(1, '2026-11-12T16:59:58.000Z', null, now)).toBe('Version 1 · saved just now');
  });
});

describe('an on workflow saves only through a preview', () => {
  it('on is reviewed first, off saves at once', () => {
    expect(savePath('on')).toBe('review');
    expect(savePath('off')).toBe('direct');
  });
  it('the reviewed save carries the preview token', () => {
    const saved = draft();
    const edited = reduceDraft(saved, { type: 'cap.set', value: 40 });
    expect(confirmBody(saved, edited, { token: 'tok-1' }).preview_token).toBe('tok-1');
    expect(confirmBody(saved, edited, { token: 'tok-1' }).settings.daily_cap).toBe(40);
  });
  it('the dialog and the tab use those two, not their own', () => {
    const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8');
    expect(read('./SaveDialog.tsx')).toContain('confirmBody(saved, draft, preview)');
    expect(read('./SettingsTab.tsx')).toContain("savePath(workflow.status) === 'review'");
  });
  // The tab keeps `base` (what it last saved), whose status goes stale when another admin switches the workflow on:
  // a status change does not bump the version. The save reads the polled `workflow.status`; `base.status` is never read.
  it('the tab saves by the polled status: save() opens the SaveDialog before any PUT, and the label follows the same status', () => {
    const tab = readFileSync(new URL('./SettingsTab.tsx', import.meta.url), 'utf8');
    expect(tab).toMatch(/const save = async \(\): Promise<void> => \{\s*if \(savePath\(workflow\.status\) === 'review'\) \{\s*setReviewing\(true\);\s*return;\s*\}/);
    expect(tab).toContain("{savePath(workflow.status) === 'review' ? 'Review and save' : 'Save'}");
    expect(tab).not.toContain('base.status');
  });
  it('a direct save the server answers preview_required or preview_stale opens the review dialog; other refusals do not', () => {
    expect(opensReview('preview_required')).toBe(true);
    expect(opensReview('preview_stale')).toBe(true);
    expect(opensReview('invalid_settings')).toBe(false);
    expect(opensReview('forbidden')).toBe(false);
  });
  it('the tab asks opensReview of a refused direct save', () => {
    const tab = readFileSync(new URL('./SettingsTab.tsx', import.meta.url), 'utf8');
    expect(tab).toMatch(/err instanceof ApiError && opensReview\(err\.code\)/);
  });
});

describe('reduceDraft: params.set', () => {
  it('a parameter change leaves the audience key alone: the audience is fixed once the workflow exists', () => {
    const d = draft();
    const next = reduceDraft(d, { type: 'params.set', name: 'before_due_days', value: 45 });
    expect(next.settings.audience.key).toBe('recall_due');
    expect(next.settings.audience).toEqual({ key: 'recall_due', params: { before_due_days: 45, overdue_max_days: 365 } });
  });
});

describe('the server clock in the settings footer', () => {
  it("the version line reads from the server's now", () => {
    serverTwoDaysAhead();
    expect(versionLine(3, '2026-11-11T15:00:00.000Z', 'Sam Rivera')).toBe('Version 3 · saved 2 h ago by Sam Rivera');
  });
});
