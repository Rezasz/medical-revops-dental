import { TEMPLATE_FIELDS, type CadenceLive, type CadenceSettings, type PreviewMember, type RunRow, type WorkflowPreview } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { resultsNoticeRange } from './model';
import { member, NAMES, NOW, PREVIEW, PRACTICE, RECALL_AUDIENCE, RECALL_DETAIL, RECALL_LIVE, RECALL_SETTINGS, RECALL_SUMMARY } from './fixtures';
import {
  confirmOffText,
  drawerInfo,
  fieldsOf,
  firstMessage,
  lastUpdatedLine,
  listTabs,
  nodeStamp,
  offsetMark,
  pageEyebrow,
  paramWords,
  percent,
  previewRow,
  refreshLine,
  refusalOutcome,
  relativeTime,
  resultsStrip,
  resultStats,
  runLine,
  SAMPLE_FIRST_NAME,
  samplePreview,
  scheduleLine,
  switchOnText,
  trafficTier,
  triageSummary,
  unavailableLine,
  updatedLine,
  WORDS,
} from './model';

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

const hourly = (hours: number[]): CadenceSettings => ({
  ...RECALL_SETTINGS,
  steps: hours.map((h, i) => ({ id: `s${i + 1}`, timing: { hours: h }, kind: 'message', channel: 'sms', template: 'Hi {first_name}. Reply STOP to opt out.' })),
});

describe('schedule line', () => {
  it('schedule line from date and hours steps', () => {
    // Days only: the seven-step recall, with the first date step's time.
    expect(scheduleLine(RECALL_SETTINGS)).toBe('7 steps · −30d to +90d · 10:00');
    // A date step with no time of its own is at 10:00, the server's default; one step reads singular.
    expect(scheduleLine({ ...RECALL_SETTINGS, steps: [{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: 'x' }] })).toBe('1 step · Due · 10:00');
    // Hours only: no clock time, and an hours step reads as hours, never as days.
    expect(scheduleLine(hourly([0, 1, 24]))).toBe('3 steps · +0h to +24h');
    expect(scheduleLine(hourly([1, 2]))).toBe('2 steps · +1h to +2h');
    // Both: the range runs first step to last in the array's order, and the time is the first date step's.
    const both: CadenceSettings = {
      ...RECALL_SETTINGS,
      steps: [
        { id: 's1', timing: { hours: 2 }, kind: 'message', channel: 'sms', template: 'x' },
        { id: 's2', timing: { day: 3, at: '09:30' }, kind: 'message', channel: 'sms', template: 'x' },
      ],
    };
    expect(scheduleLine(both)).toBe('2 steps · +2h to +3d · 09:30');
    expect(scheduleLine({ ...RECALL_SETTINGS, steps: [] })).toBe('No steps');
  });

  it('a step reads as a day mark: before, due, after, or in hours', () => {
    expect(offsetMark({ day: -30, at: '10:00' })).toBe('−30d');
    expect(offsetMark({ day: 0 })).toBe('Due');
    expect(offsetMark({ day: 14 })).toBe('+14d');
    expect(offsetMark({ hours: 1 })).toBe('+1h');
    expect(offsetMark({ hours: 0 })).toBe('+0h');
  });
});

describe('percent and result stats', () => {
  it('result stats and percentages, the third label by goal, zeros as dashes', () => {
    expect(percent(0, 0)).toBe('—');
    expect(percent(5, 0)).toBe('—');
    expect(percent(0, 10)).toBe('0%');
    expect(percent(1, 3)).toBe('33%');
    expect(percent(2, 3)).toBe('67%');
    expect(percent(81, 212)).toBe('38%');
    expect(percent(212, 212)).toBe('100%');

    // The third number is the summary's `goals` (every goal reached), under the goal's word; `booked` is not read.
    const r = { sent: 212, replied: 81, booked: 0, goals: 61 };
    expect(resultStats(r, 'booked')).toEqual([
      { value: '212', label: 'sent', accent: false },
      { value: '38%', label: 'replied', accent: false },
      { value: '61', label: 'booked', accent: true },
    ]);
    // The third label follows the audience's goal.
    const third = (goal: Parameters<typeof resultStats>[1]) => resultStats(r, goal)[2]?.label;
    expect(third('treatment_scheduled')).toBe('scheduled');
    expect(third('paid')).toBe('paid');
    expect(third('review_left')).toBe('reviews');
    expect(third('booked')).toBe('booked');
    // No goal, or a reply as the goal: the third number is still the server's goal count, read as booked.
    expect(third(null)).toBe('booked');
    expect(third('replied')).toBe('booked');
    // Nothing sent: dashes for the rate, zeros for the counts.
    expect(resultStats({ sent: 0, replied: 0, booked: 0, goals: 0 }, 'paid')).toEqual([
      { value: '0', label: 'sent', accent: false },
      { value: '—', label: 'replied', accent: false },
      { value: '0', label: 'paid', accent: true },
    ]);
  });
});

describe('sample preview', () => {
  it('sample preview fills Alex and the practice and leaves no braces', () => {
    expect(SAMPLE_FIRST_NAME).toBe('Alex');
    expect(samplePreview("Hi {first_name}, it's {practice_name}.", PRACTICE)).toBe("Hi Alex, it's Atlantic Dental.");
    // Every placeholder every template may use, and an audience's own, in words.
    const all = [...TEMPLATE_FIELDS, 'pay_link', 'review_link'].map((f) => `{${f}}`).join(' ');
    const out = samplePreview(all, PRACTICE);
    expect(out).not.toMatch(/[{}]/);
    expect(out).toContain('Alex');
    expect(out).toContain('Atlantic Dental');
    expect(out).toContain('pay link');
    expect(out).toContain('review link');
    // A broken brace is dropped, not shown.
    expect(samplePreview('Hi {first_name', PRACTICE)).not.toMatch(/[{}]/);
    expect(samplePreview('Hi {{first_name}} and first_name}', PRACTICE)).not.toMatch(/[{}]/);
    expect(samplePreview('No fields here.', PRACTICE)).toBe('No fields here.');
  });
});

describe('traffic tiers', () => {
  it('traffic tiers at 0, 1, 10 and 50', () => {
    expect([0, 1, 9, 10, 49, 50, 500].map(trafficTier)).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });
});

describe('switch-on text', () => {
  it('switch-on text from a preview, with exclusions in words', () => {
    expect(switchOnText(PREVIEW, 'Recall')).toEqual({
      title: 'Start Recall for 212 patients?',
      lines: ['50 today (the daily cap), then 50 a day', 'Left out: 12 opted out · 3 with no mobile number'],
    });
    // Every exclusion reason has its words; zeros are left out of the line.
    const all: WorkflowPreview = { ...PREVIEW, excluded: { opted_out: 1, no_address: 2, assistant_off: 3, inactive: 4, in_other_run: 5 } };
    expect(switchOnText(all, 'Recall').lines[1]).toBe(
      'Left out: 1 opted out · 2 with no mobile number · 3 with the assistant off · 4 inactive · 5 already in another workflow',
    );
    // Nobody left out; fewer patients than the cap; a single patient.
    const few: WorkflowPreview = { ...PREVIEW, count: 1, batch: 1, excluded: { opted_out: 0, no_address: 0, assistant_off: 0, inactive: 0, in_other_run: 0 } };
    expect(switchOnText(few, 'Recall')).toEqual({ title: 'Start Recall for 1 patient?', lines: ['All 1 today (the daily cap is 50)', 'Nobody is left out'] });
    expect(switchOnText({ ...few, count: 30, batch: 30 }, 'Recall').lines[0]).toBe('All 30 today (the daily cap is 50)');
    // No name given: the title still reads.
    expect(switchOnText(PREVIEW).title).toBe('Start for 212 patients?');
    // Nobody due: no pacing line, only who is left out.
    expect(switchOnText({ ...few, count: 0, batch: 0 }, 'Recall').lines).toEqual(['Nobody is due yet. Patients start as they become due.', 'Nobody is left out']);
  });

  it('an unavailable field reads as the contract line, with the field in words', () => {
    expect(unavailableLine(['pay_link'])).toBe("This workflow uses pay link, which isn't connected.");
    expect(unavailableLine(['pay_link', 'review_link'])).toBe("This workflow uses pay link and review link, which aren't connected.");
    expect(unavailableLine([])).toBeNull();
  });
});

describe('a preview member', () => {
  const steps = RECALL_SETTINGS.steps;
  it('shows the message to be sent, in the channel the API returned', () => {
    const row = previewRow(member({ channel: 'email' }), 'SMS or email');
    expect(row).toMatchObject({ who: 'Jordan Rivera', step: 'SMS or email', channel: 'Email', skipped: false });
    expect(row.text).toContain('Your next cleaning');
  });

  it('a member the gate will refuse reads as skipped (opted out), never as a message to be sent', () => {
    const skipped: PreviewMember = member({ skipped: 'opted_out', message: null });
    const row = previewRow(skipped, 'SMS');
    expect(row.skipped).toBe(true);
    expect(row.text).toBe('Skipped: opted out of SMS');
    // Even if a message came with it, the skip wins: nothing is shown as a message to be sent.
    expect(previewRow(member({ skipped: 'opted_out', message: 'Hi there' }), 'SMS').text).toBe('Skipped: opted out of SMS');
    expect(steps.length).toBeGreaterThan(0);
  });

  it('a call member reads Call, with its phone icon, and shows what the patient hears', () => {
    const row = previewRow(member({ channel: 'call', message: 'Hi, this is the virtual assistant at Atlantic Dental.' }), 'Call · text if no answer');
    expect(row).toMatchObject({ channel: 'Call', call: true, skipped: false, text: 'Hi, this is the virtual assistant at Atlantic Dental.' });
    expect(previewRow(member({ channel: 'sms' }), 'SMS').call).toBe(false);
  });

  it('a task, and a member with no name', () => {
    expect(previewRow(member({ channel: 'task', message: null, name: null }), 'Task · Front Office')).toMatchObject({
      who: 'Unnamed patient',
      channel: 'Task',
      text: 'Opens a task for your team',
      skipped: false,
    });
  });
});

describe('audience params in words', () => {
  it('reads each param with its label and unit', () => {
    expect(paramWords(RECALL_AUDIENCE, { before_due_days: 30, overdue_max_days: 365 })).toBe('Start before the due date: 30 days · Stop after overdue by: 365 days');
    expect(paramWords(RECALL_AUDIENCE, { before_due_days: 1, overdue_max_days: 0 })).toBe('Start before the due date: 1 day · Stop after overdue by: 0 days');
    expect(paramWords({ ...RECALL_AUDIENCE, params: [] }, {})).toBe('');
    const enums = {
      ...RECALL_AUDIENCE,
      params: [
        { name: 'kind', label: 'Kind', type: 'enum' as const, options: [{ value: 'a', label: 'Alpha' }], default: 'a' },
        { name: 'kinds', label: 'Kinds', type: 'multi' as const, options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }], default: ['a'] },
      ],
    };
    expect(paramWords(enums, { kind: 'a', kinds: ['a', 'b'] })).toBe('Kind: Alpha · Kinds: Alpha, Beta');
  });
});

describe('relative time, from a now passed in', () => {
  it('reads seconds, minutes, hours and days, and never a negative', () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    expect(relativeTime(at(2_000), NOW)).toBe('just now');
    expect(relativeTime(at(12_000), NOW)).toBe('12 s ago');
    expect(relativeTime(at(5 * 60_000), NOW)).toBe('5 min ago');
    expect(relativeTime(at(2 * 3_600_000), NOW)).toBe('2 h ago');
    expect(relativeTime(at(3 * 86_400_000), NOW)).toBe('3 d ago');
    expect(relativeTime(new Date(NOW.getTime() + 60_000).toISOString(), NOW)).toBe('just now');
    expect(updatedLine(NOW.getTime() - 12_000, NOW)).toBe('Updated 12 s ago');
    expect(lastUpdatedLine('Sam Rivera', at(2 * 3_600_000), NOW)).toBe('Last updated by Sam Rivera, 2 h ago');
    expect(lastUpdatedLine(null, at(2 * 3_600_000), NOW)).toBe('Last updated 2 h ago');
  });
});

// ───────── the pages' words (FD-45 components) ─────────

describe('the page header', () => {
  it('the eyebrow names the pattern and the audience in capitals', () => {
    expect(pageEyebrow(RECALL_DETAIL)).toBe('OUTREACH CADENCE · RECALL DUE');
    expect(pageEyebrow({ ...RECALL_DETAIL, pattern: 'exception', audience_label: null } as unknown as typeof RECALL_DETAIL)).toBe('EXCEPTION');
  });
});

describe('the list tabs', () => {
  const wf = (pattern: 'cadence' | 'exception' | 'report') => ({ ...RECALL_SUMMARY, pattern });
  it('Exceptions and Reports are hidden while they have no workflows; each tab carries its count', () => {
    expect(listTabs([wf('cadence'), wf('cadence')], 5)).toEqual([
      { value: 'lifecycle', label: 'Lifecycle' },
      { value: 'outreach', label: 'Outreach · 2', count: 2 },
      { value: 'triage', label: 'Inbound triage · 5', count: 5 },
    ]);
    expect(listTabs([wf('cadence'), wf('exception'), wf('report'), wf('report')], 0).map((t) => t.label)).toEqual([
      'Lifecycle',
      'Outreach · 1',
      'Inbound triage · 0',
      'Exceptions · 1',
      'Reports · 2',
    ]);
  });
});

describe('the triage card', () => {
  it('counts the enabled scenarios by what the assistant does with them', () => {
    const s = (policy: 'auto' | 'draft' | 'human', enabled = true) => ({ policy, enabled });
    expect(triageSummary([s('auto'), s('auto'), s('draft'), s('human'), s('auto', false)])).toBe('4 scenarios: 2 answered automatically · 1 drafted for approval · 1 handed to a person');
    expect(triageSummary([s('human')])).toBe('1 scenario: 0 answered automatically · 0 drafted for approval · 1 handed to a person');
    expect(triageSummary([])).toBe('0 scenarios: 0 answered automatically · 0 drafted for approval · 0 handed to a person');
  });
});

describe('the first message of a card', () => {
  it('is the first message step through the sample, else the first text of any step, else nothing', () => {
    expect(firstMessage(RECALL_DETAIL.pattern === 'cadence' ? RECALL_DETAIL.settings : RECALL_SETTINGS, PRACTICE)).toBe("Hi Alex, it's Atlantic Dental. Your next cleaning is due next month. Reply here and we'll find a time. Reply STOP to opt out.");
    const noMessage = { ...RECALL_SETTINGS, steps: RECALL_SETTINGS.steps.filter((s) => s.kind !== 'message') };
    expect(firstMessage(noMessage, PRACTICE)).toContain('virtual assistant');
    expect(firstMessage({ ...RECALL_SETTINGS, steps: [] }, PRACTICE)).toBeNull();
    expect(firstMessage(RECALL_SETTINGS, PRACTICE)).not.toMatch(/[{}]/);
  });
});

describe('the card\'s third result reads goals', () => {
  it('a paid audience\'s 3 payments show as 3 paid although none is a booking', () => {
    const third = resultStats({ sent: 40, replied: 10, booked: 0, goals: 3 }, 'paid')[2];
    expect(third).toEqual({ value: '3', label: 'paid', accent: true });
    expect(resultStats({ sent: 40, replied: 10, booked: 5, goals: 0 }, 'paid')[2]?.value).toBe('0');
  });
});

describe('the results strip', () => {
  it('Sent to Replied to Booked over 30 days, each with its conversion from the one before and a bar to scale', () => {
    const strip = resultsStrip(RECALL_LIVE, 'booked');
    expect(strip.cells.map((c) => [c.label, c.value, c.conversion])).toEqual([
      ['Sent', '183', null],
      ['Replied', '81', '44%'],
      ['Booked', '61', '75%'],
    ]);
    expect(strip.cells.map((c) => c.bar)).toEqual([1, 81 / 183, 61 / 183]);
    expect(strip.by).toBe('44 booked by your assistant · 3 waiting on a person');
  });

  it('zeros read as dashes, never NaN, and the third label follows the goal', () => {
    const none: CadenceLive = { ...RECALL_LIVE, steps: RECALL_LIVE.steps.map((s) => ({ ...s, sent_30d: 0, replied_30d: 0 })), goals_30d: 0, by_assistant_30d: 0, staff_open: 0 };
    const strip = resultsStrip(none, 'paid');
    expect(strip.cells.map((c) => [c.label, c.value, c.conversion, c.bar])).toEqual([
      ['Sent', '—', null, 0],
      ['Replied', '—', null, 0],
      ['Paid', '—', null, 0],
    ]);
    expect(JSON.stringify(strip)).not.toContain('NaN');
    expect(resultsStrip(none, 'treatment_scheduled').cells[2]?.label).toBe('Scheduled');
    expect(resultsStrip(none, 'review_left').cells[2]?.label).toBe('Reviews');
  });
});

describe('a zero in the strip', () => {
  it('reads "—" for the value with no conversion line under it, whatever the cell before it', () => {
    const quiet: CadenceLive = { ...RECALL_LIVE, steps: RECALL_LIVE.steps.map((s, i) => ({ ...s, sent_30d: i === 0 ? 10 : 0, replied_30d: 0 })), goals_30d: 0 };
    const cells = resultsStrip(quiet, 'booked').cells;
    expect(cells.map((c) => [c.label, c.value, c.conversion])).toEqual([
      ['Sent', '10', null],
      ['Replied', '—', null],
      ['Booked', '—', null],
    ]);
    // A value over a zero has nothing to divide by: no "— of the step before" either.
    const odd: CadenceLive = { ...RECALL_LIVE, steps: RECALL_LIVE.steps.map((s) => ({ ...s, sent_30d: 0, replied_30d: 0 })), goals_30d: 4 };
    expect(resultsStrip(odd, 'booked').cells.map((c) => c.conversion)).toEqual([null, null, null]);
  });
});

describe('words for switching', () => {
  it('the confirm for switching off', () => {
    expect(confirmOffText('Recall')).toBe('Switch off Recall? Patients stay where they are and nothing is sent until you switch it on.');
  });

  it('a stale preview is run again once; a missing field and any other refusal read as they are', () => {
    expect(refusalOutcome('preview_stale', 0, [])).toEqual({ action: 'repreview' });
    // m7: a second stale preview in one dialog never shows the raw code; it says so and offers Review again.
    expect(refusalOutcome('preview_stale', 1, [])).toEqual({ action: 'show', text: 'The numbers changed again. Review them before you save.', again: true });
    expect(refusalOutcome('field_unavailable', 0, ['pay_link'])).toEqual({ action: 'show', text: "This workflow uses pay link, which isn't connected." });
    expect(refusalOutcome('field_unavailable', 0, [])).toEqual({ action: 'show', text: "This workflow uses a field that isn't connected." });
    expect(refusalOutcome('preview_required', 0, [])).toEqual({ action: 'show', text: 'preview_required' });
    expect(refusalOutcome('forbidden', 0, [])).toEqual({ action: 'show', text: 'forbidden' });
  });
});

describe('the fields a 409 names', () => {
  it('the body\'s field names come first, then the last preview\'s; names only', () => {
    expect(fieldsOf({ error: 'field_unavailable', fields: ['pay_link'] })).toEqual(['pay_link']);
    expect(fieldsOf({ error: 'field_unavailable', fields: ['pay_link', 'portal_link'] })).toEqual(['pay_link', 'portal_link']);
    // Anything else in the body, a body that is not one, and a list of other things name no field.
    for (const body of [null, undefined, 'x', 7, [], {}, { fields: 'pay_link' }, { fields: [1, 2] }, { fields: [] }]) expect(fieldsOf(body), JSON.stringify(body)).toEqual([]);
    expect(fieldsOf({ fields: ['pay_link', 3, { x: 1 }, 'a b'] })).toEqual(['pay_link']);
    // The outcome uses the body's names; with none it falls back to the preview's.
    expect(refusalOutcome('field_unavailable', 0, ['old_field'], ['pay_link'])).toEqual({ action: 'show', text: "This workflow uses pay link, which isn't connected." });
    expect(refusalOutcome('field_unavailable', 0, ['old_field'], [])).toEqual({ action: 'show', text: "This workflow uses old field, which isn't connected." });
    expect(refusalOutcome('field_unavailable', 0, [], [])).toEqual({ action: 'show', text: "This workflow uses a field that isn't connected." });
  });
});

describe('the refresh line', () => {
  it('reads Updated … ago, and says so when a refresh failed', () => {
    const t = NOW.getTime();
    expect(refreshLine(t - 12_000, false, NOW)).toEqual({ updated: 'Updated 12 s ago', problem: null });
    expect(refreshLine(t - 40_000, true, NOW)).toEqual({ updated: 'Updated 40 s ago', problem: "Couldn't refresh · retrying" });
    expect(refreshLine(null, true, NOW)).toEqual({ updated: null, problem: "Couldn't refresh · retrying" });
    expect(refreshLine(null, false, NOW)).toEqual({ updated: null, problem: null });
  });
});

describe('a run in the drawer', () => {
  const run = (over: Partial<RunRow> = {}): RunRow => ({
    id: 4,
    patient_id: 'p4',
    conversation_id: null,
    name: 'Riley Chen',
    step_id: 's2',
    step_label: null,
    state: 'active',
    next_due_at: '2026-11-12T17:00:00.000Z',
    next_action: 'Send a message',
    exit_reason: null,
    goal: null,
    goal_at: null,
    started_at: '2026-11-01T17:00:00.000Z',
    ended_at: null,
    ...over,
  });

  it('links the name to the patient and says what happens next and when', () => {
    const line = runLine(run(), NOW);
    expect(line).toMatchObject({ name: 'Riley Chen', href: '/patients/p4', text: 'Send a message' });
    expect(line.when).toMatch(/^\d{2}:\d{2}$/);
  });

  it('a run with no patient links to its conversation; with neither it is plain text', () => {
    expect(runLine(run({ patient_id: null, conversation_id: 9, name: null }), NOW)).toMatchObject({ name: 'Unnamed patient', href: '/inbox/9' });
    expect(runLine(run({ patient_id: null, name: null }), NOW).href).toBeNull();
  });

  it('a paused run says so; a run that left says why and when', () => {
    expect(runLine(run({ state: 'paused', next_due_at: null, next_action: 'Paused' }), NOW)).toMatchObject({ text: 'Paused', when: '' });
    const left = runLine(run({ state: 'exited', exit_reason: 'opted_out', next_due_at: null, next_action: 'None', goal_at: null }), NOW);
    expect(left.text).toBe('Opted out');
    expect(left.when).not.toBe('');
    expect(runLine(run({ state: 'exited', exit_reason: 'booked', goal: 'booked', goal_at: '2026-11-12T16:00:00.000Z', next_due_at: null, next_action: 'None' }), NOW).text).toBe('Booked');
    expect(runLine(run({ state: 'completed', exit_reason: null, next_due_at: null, next_action: 'None' }), NOW).text).toBe('Finished');
  });
});

describe('the drawer', () => {
  const o = { settings: RECALL_SETTINGS, audience: RECALL_AUDIENCE, live: RECALL_LIVE, names: NAMES };

  it('the audience explains itself in two lines and adds who is left out, by reason', () => {
    const d = drawerInfo('audience', o);
    expect(d?.title).toBe('Recall due');
    expect(d?.lines).toHaveLength(2);
    expect(d?.exclusions).toBe('Left out: 12 opted out · 3 with no mobile number');
    expect(drawerInfo('audience', { ...o, live: null })?.exclusions).toBeNull();
    expect(drawerInfo('audience', { ...o, live: { ...RECALL_LIVE, audience: { eligible: 5, excluded: { opted_out: 0, no_address: 0, assistant_off: 0, inactive: 0, in_other_run: 0 } } } })?.exclusions).toBe('Nobody is left out');
  });

  it('the code checks explain themselves in two lines', () => {
    const d = drawerInfo('checks', o);
    expect(d?.title).toBe('Before every send');
    expect(d?.lines).toHaveLength(2);
    expect(d?.exclusions).toBeNull();
  });

  it('a step, an exit and the assistant say who they list; any other node has no drawer', () => {
    expect(drawerInfo('step:s2', o)).toMatchObject({ title: 'SMS', heading: 'Waiting at this step' });
    expect(drawerInfo('step:s7', o)?.title).toBe('Reactivation');
    expect(drawerInfo('exit:opted_out', o)).toMatchObject({ title: 'Left: Opted out', heading: 'Left in the last 30 days' });
    expect(drawerInfo('assistant', o)?.heading).toBe('Patients who replied');
    expect(drawerInfo('step:s99', o)).toBeNull();
    for (const id of ['exits', 'goal', 'staff', 'nope']) expect(drawerInfo(id, o), id).toBeNull();
  });

  it('a drawer reloads when the count of its node changes, and not for another node', () => {
    const more: CadenceLive = { ...RECALL_LIVE, steps: RECALL_LIVE.steps.map((s) => (s.step_id === 's2' ? { ...s, waiting: 23 } : s)), staff_open: 9 };
    expect(nodeStamp('step:s2', more)).not.toBe(nodeStamp('step:s2', RECALL_LIVE));
    expect(nodeStamp('step:s3', more)).toBe(nodeStamp('step:s3', RECALL_LIVE));
    expect(nodeStamp('exit:opted_out', { ...RECALL_LIVE, exits_30d: { opted_out: 5 } })).not.toBe(nodeStamp('exit:opted_out', RECALL_LIVE));
    expect(nodeStamp('audience', null)).toBe('');
  });
});

describe('the fixed words', () => {
  it('are the contract words', () => {
    expect(WORDS.eyebrow).toBe('WORKFLOWS');
    expect(WORDS.sub).toBe('Outreach, triage, exceptions and reports. Each one is a pattern with your settings.');
    expect(WORDS.paused).toBe('All outreach is paused. Workflows wait where they are until it is resumed.');
    expect(WORDS.footnote).toBe('Previews show a sample first name. Audiences come from Dentrix, synced every 5 minutes.');
    expect(WORDS.narrowFootnote).toBe('Create and edit workflows on a computer.');
    expect(WORDS.triageLead).toBe('Calls, texts, chat, email and lead forms run through your scenarios');
    expect(WORDS.waiting(3)).toBe('3 waiting on a person');
  });
});

describe('the server clock in the workflow lines', () => {
  it("how long ago a save was reads from the server's now", () => {
    serverTwoDaysAhead();
    // Saved at 08:00 by the server's clock, two hours back; the browser's earlier clock would call it "just now".
    expect(relativeTime('2026-11-11T15:00:00.000Z')).toBe('2 h ago');
    expect(lastUpdatedLine('Sam Rivera', '2026-11-11T15:00:00.000Z')).toBe('Last updated by Sam Rivera, 2 h ago');
  });
});

describe('the demo-data note on a workflow page', () => {
  it('counts the 30 days the results strip reads, up to now', () => {
    expect(resultsNoticeRange(Date.parse('2026-11-10T17:00:00.000Z'))).toEqual({ from: '2026-10-11T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
  });
});
