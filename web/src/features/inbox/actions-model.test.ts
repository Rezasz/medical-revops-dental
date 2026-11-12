import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import {
  PAUSE_PRESETS,
  RESOLVE_BLOCKED,
  identityText,
  labelChange,
  linkConfirm,
  payloadRows,
  searchPrefill,
  snoozeFromPicker,
  snoozePresets,
  startErrorText,
  threadMenu,
  type MenuState,
} from './actions-model';

const base: MenuState = { kind: 'patient', status: 'open', assistant: 'on', pendingDraft: false, assigneeId: null, meId: 3 };
const ids = (s: Partial<MenuState>) => threadMenu({ ...base, ...s }).map((i) => i.id);

describe('the thread menu', () => {
  it("the menu offers only what the conversation's state allows", () => {
    // An open, unassigned patient conversation with the assistant on.
    expect(threadMenu(base)).toEqual([
      { id: 'assign_me', label: 'Assign to me' },
      { id: 'assign_to', label: 'Assign to…' },
      { id: 'team', label: 'Team' },
      { id: 'labels', label: 'Labels' },
      { id: 'priority', label: 'Priority' },
      { id: 'snooze', label: 'Snooze' },
      { id: 'pause_60', label: 'Pause 1 hour' },
      { id: 'pause_240', label: 'Pause 4 hours' },
      { id: 'assistant_off', label: 'Turn off' },
      { id: 'resolve', label: 'Resolve' },
    ]);
    // Assigned to me: no "Assign to me", and Unassign. Assigned to someone else: both.
    expect(ids({ assigneeId: 3 })).not.toContain('assign_me');
    expect(ids({ assigneeId: 3 })).toContain('unassign');
    expect(ids({ assigneeId: 4 })).toEqual(expect.arrayContaining(['assign_me', 'unassign']));
    expect(ids({ assigneeId: null })).not.toContain('unassign');
    // Resolved: Reopen instead of Resolve, and nothing to snooze.
    const resolved = ids({ status: 'resolved' });
    expect(resolved).toContain('reopen');
    expect(resolved).not.toContain('resolve');
    expect(resolved).not.toContain('snooze');
    // Snoozed: it can be woken, or snoozed to another time.
    expect(ids({ status: 'snoozed' })).toEqual(expect.arrayContaining(['snooze', 'unsnooze', 'resolve']));
    expect(ids({ status: 'open' })).not.toContain('unsnooze');
    // An operations item has no assistant.
    const ops = ids({ kind: 'operations' });
    for (const id of ['pause_60', 'pause_240', 'assistant_off', 'assistant_on'] as const) expect(ops).not.toContain(id);
    expect(ops).toContain('resolve');
    // The assistant: only the switches that change it.
    expect(ids({ assistant: 'paused' }).filter((i) => i.startsWith('pause') || i.startsWith('assistant'))).toEqual(['assistant_off', 'assistant_on']);
    expect(ids({ assistant: 'off' }).filter((i) => i.startsWith('pause') || i.startsWith('assistant'))).toEqual(['assistant_on']);
    // A pending draft disables Resolve and says why; nothing else changes.
    const pending = threadMenu({ ...base, pendingDraft: true });
    expect(pending.find((i) => i.id === 'resolve')).toEqual({ id: 'resolve', label: 'Resolve', disabled: 'Approve or discard the draft first.' });
    expect(RESOLVE_BLOCKED).toBe('Approve or discard the draft first.');
    expect(pending.filter((i) => i.disabled !== undefined)).toHaveLength(1);
    expect(threadMenu({ ...base, status: 'resolved', pendingDraft: true }).find((i) => i.id === 'reopen')).toEqual({ id: 'reopen', label: 'Reopen' });
  });

  it('pause presets are minutes', () => {
    expect(PAUSE_PRESETS).toEqual([
      { label: 'Pause 1 hour', minutes: 60 },
      { label: 'Pause 4 hours', minutes: 240 },
    ]);
  });
});

describe('snoozing', () => {
  it('snooze presets land on practice time, skipping the weekend', () => {
    // Tuesday Nov 10, 3:00 PM in Phoenix (UTC-7 all year).
    expect(snoozePresets(new Date('2026-11-10T22:00:00.000Z'))).toEqual([
      { label: 'In 1 hour', until: '2026-11-10T23:00:00.000Z' },
      { label: 'Tomorrow 8:00 AM', until: '2026-11-11T15:00:00.000Z' },
      { label: 'Next Monday 8:00 AM', until: '2026-11-16T15:00:00.000Z' },
    ]);
    // Tuesday 11:30 PM in Phoenix is already Wednesday in UTC: tomorrow is the practice's Wednesday.
    expect(snoozePresets(new Date('2026-11-11T06:30:00.000Z'))[1]).toEqual({ label: 'Tomorrow 8:00 AM', until: '2026-11-11T15:00:00.000Z' });
    // Thursday: tomorrow is Friday, and the next Monday follows.
    expect(snoozePresets(new Date('2026-11-12T17:00:00.000Z')).map((p) => p.label)).toEqual(['In 1 hour', 'Tomorrow 8:00 AM', 'Next Monday 8:00 AM']);
    // Friday and Saturday: tomorrow is a weekend day, so Monday; the next Monday is the same time and is left out.
    for (const now of ['2026-11-13T17:00:00.000Z', '2026-11-14T17:00:00.000Z']) {
      expect(snoozePresets(new Date(now)), now).toEqual([
        { label: 'In 1 hour', until: new Date(Date.parse(now) + 3_600_000).toISOString() },
        { label: 'Monday 8:00 AM', until: '2026-11-16T15:00:00.000Z' },
      ]);
    }
    // Sunday: tomorrow is Monday itself.
    expect(snoozePresets(new Date('2026-11-15T17:00:00.000Z')).slice(1)).toEqual([{ label: 'Tomorrow 8:00 AM', until: '2026-11-16T15:00:00.000Z' }]);
    // A picked date and time are practice time and must be ahead.
    const now = new Date('2026-11-10T22:00:00.000Z');
    expect(snoozeFromPicker('2026-11-12', '09:30', now)).toBe('2026-11-12T16:30:00.000Z');
    expect(snoozeFromPicker('2026-11-10', '15:00', now)).toBeNull();
    expect(snoozeFromPicker('2026-11-10', '14:59', now)).toBeNull();
    expect(snoozeFromPicker('2026-11-10', '15:01', now)).toBe('2026-11-10T22:01:00.000Z');
    expect(snoozeFromPicker('', '09:30', now)).toBeNull();
    expect(snoozeFromPicker('2026-11-12', '', now)).toBeNull();
    expect(snoozeFromPicker('2026-02-30', '09:30', now)).toBeNull();
  });
});

describe('the record panel', () => {
  it('payload rows humanise keys, keep one level of nesting and give up on deeper shapes', () => {
    expect(
      payloadRows({ due_date: '2026-11-12', visitCount: 3, urgent: true, retried: false, missing: null, visits: ['v_1', 'v_2'], source: { system: 'dentrix', attempt_no: 2 } }),
    ).toEqual([
      { label: 'Due date', value: '2026-11-12' },
      { label: 'Visit count', value: '3' },
      { label: 'Urgent', value: 'Yes' },
      { label: 'Retried', value: 'No' },
      { label: 'Missing', value: '—' },
      { label: 'Visits', value: ['v_1', 'v_2'] },
      { label: 'Source', value: ['System: dentrix', 'Attempt no: 2'] },
    ]);
    expect(payloadRows({})).toEqual([]);
    expect(payloadRows(null)).toEqual([]);
    // Deeper than one level, an array of objects, or not an object at all: the panel shows the JSON instead.
    expect(payloadRows({ source: { inner: { x: 1 } } })).toBeNull();
    expect(payloadRows({ source: { list: [1, 2] } })).toBeNull();
    expect(payloadRows({ visits: [{ id: 'v_1' }] })).toBeNull();
    expect(payloadRows({ visits: [['a']] })).toBeNull();
    expect(payloadRows([1, 2])).toBeNull();
    expect(payloadRows('text')).toBeNull();
  });

  it('link confirms name the patient and say what the assistant will do on each channel', () => {
    const lena = { first_name: 'Lena', last_name: 'Ortiz', date_of_birth: '1988-03-14' };
    for (const channel of ['sms', 'whatsapp'] as const) {
      expect(linkConfirm(channel, lena), channel).toEqual({
        question: 'Link to Lena Ortiz, born Mar 14, 1988?',
        detail:
          "If this number is on file for Lena alone, the assistant will answer it as Lena and can see and change Lena's visits. If others share it, the assistant asks for a first name and date of birth first. If it isn't on file, only staff will.",
        confirm: 'Link to Lena',
        cancel: 'Cancel',
      });
    }
    for (const channel of ['email', 'webchat', 'voice', 'social', 'form', null] as const) {
      expect(linkConfirm(channel, lena), String(channel)).toEqual({
        question: 'Link to Lena Ortiz, born Mar 14, 1988?',
        detail: "Staff will see Lena's record here. The assistant won't treat this sender as Lena.",
        confirm: 'Link to Lena',
        cancel: 'Cancel',
      });
    }
    expect(identityText('verified')).toBe('Verified');
    expect(identityText('unverified')).toBe("Not verified — the assistant won't discuss visits or records here");
    expect(identityText('unknown')).toBe("Not verified — the assistant won't discuss visits or records here");
  });

  it('a phone address prefills the search with its last seven digits, and labels apply as one change', () => {
    expect(searchPrefill('sms', '+16025550142')).toBe('5550142');
    expect(searchPrefill('whatsapp', '+14805550143')).toBe('5550143');
    expect(searchPrefill('voice', '+16235550144')).toBe('5550144');
    expect(searchPrefill('email', 'wren@example.com')).toBe('');
    expect(searchPrefill('webchat', 'session-1')).toBe('');
    expect(searchPrefill('sms', null)).toBe('');

    expect(labelChange(['a', 'b'], ['b', 'c'])).toEqual({ add: ['c'], remove: ['a'] });
    expect(labelChange(['a'], ['a', 'b'])).toEqual({ add: ['b'] });
    expect(labelChange(['a', 'b'], [])).toEqual({ remove: ['a', 'b'] });
    expect(labelChange(['a', 'b'], ['b', 'a'])).toBeNull();
  });
});

describe('starting a conversation', () => {
  it('start errors read as plain sentences', () => {
    expect(startErrorText('no_address', 'sms')).toBe('No mobile number on file.');
    expect(startErrorText('no_address', 'whatsapp')).toBe('No mobile number on file.');
    expect(startErrorText('no_address', 'email')).toBe('No email on file.');
    expect(startErrorText('channel_unavailable', 'whatsapp')).toBe("WhatsApp isn't connected.");
    // Anything else is what errorMessage made of it.
    expect(startErrorText('unknown_patient', 'sms', 'unknown patient')).toBe('unknown patient');
    expect(startErrorText('error', 'sms', 'Failed to fetch')).toBe('Failed to fetch');
    expect(startErrorText('unknown_patient')).toBe('unknown patient');
  });
});

describe('the snooze picker and the server clock', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetServerTime();
  });

  it("the snooze picker reads the server's now", () => {
    // The browser says Mon Nov 9, 10:00 in Phoenix; a demo jump put the server on Wed Nov 11, 15:00 (22:00 UTC).
    const browser = Date.parse('2026-11-09T17:00:00.000Z');
    vi.useFakeTimers();
    vi.setSystemTime(browser);
    noteServerTime('2026-11-11T22:00:00.000Z', browser);
    // Ahead of the browser but behind the server: the server would refuse it, so the picker does.
    expect(snoozeFromPicker('2026-11-10', '09:30')).toBeNull();
    expect(snoozeFromPicker('2026-11-11', '14:59')).toBeNull();
    // Ahead of the server's now, though only by a minute.
    expect(snoozeFromPicker('2026-11-11', '15:01')).toBe('2026-11-11T22:01:00.000Z');
    // The presets count from the server's now too.
    expect(snoozePresets()).toEqual([
      { label: 'In 1 hour', until: '2026-11-11T23:00:00.000Z' },
      { label: 'Tomorrow 8:00 AM', until: '2026-11-12T15:00:00.000Z' },
      { label: 'Next Monday 8:00 AM', until: '2026-11-16T15:00:00.000Z' },
    ]);
  });
});
