import type { AppointmentTypeRule, SchedulingRules, SiteForm, SubmissionView } from '@contracts';
import { describe, expect, it } from 'vitest';
import {
  canWrite,
  copyNote,
  draftBody,
  draftFromForm,
  draftReady,
  firstTextCount,
  formRows,
  hitWords,
  keyFromName,
  originsFromText,
  originsProblem,
  statusChip,
  submissionRow,
  typeRows,
  withSelfBookable,
  WORDS,
  type SettingsType,
} from './model';

// Every word below is the plan's (FD-69 "The tab") or PM consult 49's, typed here as a literal on purpose: the model's
// constants are checked against these, never against themselves.

const type = (t: Partial<SettingsType> & Pick<SettingsType, 'type' | 'label' | 'minutes'>): SettingsType => ({
  emergency: false,
  self_bookable: false,
  bookable_online: false,
  note: null,
  ...t,
});

// The order GET /api/booking/settings answers in: the online types first.
const TYPES: SettingsType[] = [
  type({ type: 'prophy', label: 'Cleaning', minutes: 60, bookable_online: true, self_bookable: true }),
  type({ type: 'new_patient_exam', label: 'New patient exam', minutes: 90, bookable_online: true }),
  type({ type: 'emergency', label: 'Emergency', minutes: 30, bookable_online: true, emergency: true, self_bookable: true }),
  type({ type: 'crown_prep', label: 'Crown prep', minutes: 90 }),
];

const form = (f: Partial<SiteForm> = {}): SiteForm => ({
  id: 4,
  key: 'contact',
  name: 'Contact us',
  fields: [
    { field: 'first_name', required: true },
    { field: 'phone', required: true },
    { field: 'message', required: false },
  ],
  team: { key: 'front_office', name: 'Front Office' },
  reply: 'assistant',
  first_text: 'Hi {first_name}, thanks for reaching {practice}. Reply STOP to opt out.',
  enabled: true,
  submissions_30d: 12,
  ...f,
});

const sub = (s: Partial<SubmissionView> = {}): SubmissionView => ({
  id: 1,
  form: 'Contact us',
  display_name: 'Maria G.',
  at: '2026-11-13T15:00:00.000Z',
  status: 'texted',
  team: null,
  conversation_id: 31,
  ...s,
});

const ADMIN = { kind: 'staff', staff_id: 2, role: 'admin' } as const;
const STAFF = { kind: 'staff', staff_id: 3, role: 'staff' } as const;
const OWNER = { kind: 'owner' } as const;

describe('the Booking & forms tab', () => {
  it('rows, statuses and the snippet', () => {
    // ── the visit types: the online ones with a toggle for a writer, the others greyed and without one ──
    const rows = typeRows(TYPES, true);
    expect(rows.map((r) => [r.type, r.label, r.minutes, r.note, r.on, r.toggle, r.greyed])).toEqual([
      ['prophy', 'Cleaning', '60 min', null, true, true, false],
      ['new_patient_exam', 'New patient exam', '90 min', null, false, true, false],
      ['emergency', 'Emergency', '30 min', 'From the emergency reserve, released as your schedule sets', true, true, false],
      ['crown_prep', 'Crown prep', '90 min', 'Needs a treatment plan first', false, false, true],
    ]);
    // A type the server says is not bookable online never gets a toggle, even if a stale flag says it is on.
    expect(typeRows([type({ type: 'root_canal', label: 'Root canal', minutes: 120, self_bookable: true })], true)[0]).toMatchObject({ toggle: false, on: false, greyed: true });

    // The toggle puts the whole rules back with one type's flag flipped; the others are untouched.
    const rule = (t: string, on: boolean): AppointmentTypeRule => ({ type: t, self_bookable: on }) as unknown as AppointmentTypeRule;
    const rules = { types: [rule('prophy', true), rule('new_patient_exam', false)], other: 7 } as unknown as SchedulingRules;
    const next = withSelfBookable(rules, 'new_patient_exam', true);
    expect(next).toEqual({ types: [rule('prophy', true), rule('new_patient_exam', true)], other: 7 });
    expect(rules.types[1]!.self_bookable).toBe(false);

    // ── the forms: name, path, team and 30-day count; the toggle and edit for a writer ──
    expect(formRows([form(), form({ id: 5, key: 'new-patients', name: 'New patients', submissions_30d: 1, enabled: false, team: { key: 'billing', name: 'Billing' } })], true)).toEqual([
      { id: 4, name: 'Contact us', path: '/forms/contact', routed: 'routed to Front Office', count: '12 in 30 days', enabled: true, toggle: true, edit: true },
      { id: 5, name: 'New patients', path: '/forms/new-patients', routed: 'routed to Billing', count: '1 in 30 days', enabled: false, toggle: true, edit: true },
    ]);

    // ── the submissions' status chips: each word, and a link only when there is a conversation ──
    const chips: [Partial<SubmissionView>, { text: string; href: string | null }][] = [
      [{ status: 'texted', conversation_id: 31 }, { text: 'Texted', href: '/inbox/31' }],
      [{ status: 'booked', conversation_id: 32 }, { text: 'Booked', href: '/inbox/32' }],
      [{ status: 'with_team', team: 'Billing', conversation_id: 33 }, { text: 'With Billing', href: '/inbox/33' }],
      [{ status: 'with_team', team: null, conversation_id: 34 }, { text: 'With the team', href: '/inbox/34' }],
      [{ status: 'blocked', conversation_id: 35 }, { text: 'Not texted', href: '/inbox/35' }],
      [{ status: 'pending', conversation_id: null }, { text: 'Sending', href: null }],
      [{ status: 'failed', conversation_id: null }, { text: 'Failed', href: null }],
    ];
    for (const [s, want] of chips) expect(statusChip(sub(s)), s.status).toMatchObject(want);
    expect(statusChip(sub({ status: 'blocked' })).text).not.toBe('Texted');
    // Each status has its own tone, so a failure never looks like a sent text.
    expect(statusChip(sub({ status: 'failed' })).tone).not.toBe(statusChip(sub({ status: 'texted' })).tone);
    expect(statusChip(sub({ status: 'blocked' })).tone).not.toBe(statusChip(sub({ status: 'texted' })).tone);

    // One row: the initial, the name, the form, the time ago on the server's clock.
    const now = new Date('2026-11-13T15:25:00.000Z');
    expect(submissionRow(sub(), now)).toEqual({ id: 1, initial: 'M', name: 'Maria G.', form: 'Contact us', ago: '25m ago', chip: { text: 'Texted', tone: 'green', href: '/inbox/31' } });
    expect(submissionRow(sub({ display_name: 'website visitor', at: '2026-11-13T12:25:00.000Z' }), now)).toMatchObject({ initial: 'W', ago: '3h ago' });
    expect(submissionRow(sub({ display_name: '' }), now).initial).toBe('?');

    // ── the snippet's box and the allowed sites ──
    expect(copyNote(true)).toBe('Copied');
    expect(copyNote(false)).toBe('Press Ctrl+C to copy');
    expect(originsFromText(' https://www.example.com \n\n  https://book.example.org:8443\r\n')).toEqual(['https://www.example.com', 'https://book.example.org:8443']);
    expect(originsFromText('   \n')).toEqual([]);
    // The server's 400 names the line it refused (origins.N, counted from 0) or says what is wrong in words.
    expect(originsProblem('origins.2')).toBe('Line 3 is not an exact https address, such as https://www.example.com.');
    expect(originsProblem('At most 10 sites.')).toBe('At most 10 sites.');
    expect(originsProblem('Each site once.')).toBe('Each site once.');
  });

  it('only an admin or the owner sees the write controls', () => {
    expect(canWrite(ADMIN)).toBe(true);
    expect(canWrite(OWNER)).toBe(true);
    expect(canWrite(STAFF)).toBe(false);
    expect(canWrite(null)).toBe(false);

    // A reader's rows carry no control: no type toggle, no form toggle, no edit.
    const read = typeRows(TYPES, canWrite(STAFF));
    expect(read.map((r) => r.toggle)).toEqual([false, false, false, false]);
    // A reader still sees which types are on.
    expect(read.map((r) => r.on)).toEqual([true, false, true, false]);
    expect(formRows([form()], canWrite(STAFF))[0]).toMatchObject({ toggle: false, edit: false });
  });

  it("the tab's words are the plan's", () => {
    expect(WORDS.bookingTitle).toBe('Online booking');
    expect(WORDS.bookingSub).toBe('Live times from Dentrix. Choose which visits patients can book themselves.');
    expect(WORDS.planFirst).toBe('Needs a treatment plan first');
    expect(WORDS.emergencyNote).toBe('From the emergency reserve, released as your schedule sets');
    expect(WORDS.formsTitle).toBe('Lead-capture forms');
    expect(WORDS.formsSub).toBe('Every submission opens a conversation in the Inbox and gets a text within a minute.');
    expect(WORDS.newForm).toBe('New form');
    expect(WORDS.submissionsTitle).toBe('Latest submissions');
    expect(typeRows([type({ type: 'consult', label: 'Consult', minutes: 45, bookable_online: true })], false)[0]!.minutes).toBe('45 min');
    expect(formRows([form({ team: { key: 'clinical', name: 'Clinical' } })], false)[0]!.routed).toBe('routed to Clinical');
  });

  it('the form dialog reads a form into a draft, sends only what the route takes, counts the first text and names the guardrail hits', () => {
    const teams = [
      { key: 'front_office', name: 'Front Office' },
      { key: 'billing', name: 'Billing' },
    ];
    // A new form starts with a name, a phone and a message asked, the first team, and the assistant replying.
    const fresh = draftFromForm(null, teams);
    expect(fresh).toMatchObject({ name: '', key: '', team_key: 'front_office', reply: 'assistant', first_text: '' });
    expect(Object.entries(fresh.fields).filter(([, f]) => f.on).map(([k]) => k)).toEqual(['first_name', 'phone', 'message']);
    expect(draftReady(fresh, true)).toBe(false);

    // An edit starts from the form as saved, and its body has no key (PUT /api/forms/:id takes none).
    const edit = draftFromForm(form(), teams);
    expect(edit.fields.first_name).toEqual({ on: true, required: true });
    expect(edit.fields.email).toEqual({ on: false, required: false });
    expect(draftReady(edit, false)).toBe(true);
    expect(draftBody(edit, false)).toEqual({
      name: 'Contact us',
      fields: [
        { field: 'first_name', required: true },
        { field: 'phone', required: true },
        { field: 'message', required: false },
      ],
      team_key: 'front_office',
      reply: 'assistant',
      first_text: 'Hi {first_name}, thanks for reaching {practice}. Reply STOP to opt out.',
    });
    expect(draftBody({ ...edit, key: 'contact-2', name: '  Contact us  ' }, true)).toMatchObject({ key: 'contact-2', name: 'Contact us' });

    // Not ready: no phone and no email asked, no name, a bad address, or a first text over 320 characters.
    const noReach = { ...edit, fields: { ...edit.fields, phone: { on: false, required: false } } };
    expect(draftReady(noReach, false)).toBe(false);
    expect(draftReady({ ...edit, name: ' ' }, false)).toBe(false);
    expect(draftReady({ ...edit, key: '-bad' }, true)).toBe(false);
    expect(draftReady({ ...edit, first_text: 'x'.repeat(321) }, false)).toBe(false);
    expect(draftReady({ ...edit, first_text: 'x'.repeat(320) }, false)).toBe(true);
    // A required box on a field not asked is not sent as asked.
    const stray = { ...edit, fields: { ...edit.fields, email: { on: false, required: true } } };
    expect(draftBody(stray, false).fields.map((f) => f.field)).toEqual(['first_name', 'phone', 'message']);

    expect(keyFromName('New patients — Spring!')).toBe('new-patients-spring');
    expect(keyFromName('  ')).toBe('');
    expect(keyFromName('x'.repeat(60))).toHaveLength(40);
    expect(firstTextCount('Hello')).toBe('5/320');

    // A 422 guardrail answer names the detector's keys; each reads as words, an unknown key as itself.
    expect(hitWords('amount, diagnosis')).toEqual(['A price or an amount', 'A diagnosis']);
    expect(hitWords('necessity, guarantee, impersonation, other')).toEqual(['“You need” and a treatment', 'A promise about coverage or results', 'Claiming to be a person', 'other']);
    expect(hitWords('')).toEqual([]);
  });
});
