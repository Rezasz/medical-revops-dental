import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { addEvent, recordInbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { firstTextFaults } from './fields.js';
import { FORM_SEEDS, seedForms } from './seed.js';
import { createForm, listForms, listSubmissions, setFormStatus, updateForm } from './store.js';

const T0 = Date.parse('2026-11-10T10:00:00-07:00');
let clockMs = T0;
let tmp: TmpDb | null = null;
afterEach(() => {
  setClockForTests(null);
  tmp?.cleanup();
  tmp = null;
});
function db(): TmpDb {
  clockMs = T0;
  setClockForTests(() => clockMs);
  tmp = tmpDb();
  createTeam(tmp.db, { key: 'front_office', name: 'Front Office' });
  createTeam(tmp.db, { key: 'billing', name: 'Billing' });
  return tmp;
}

const FIRST = 'Hi {first_name}, thanks for contacting {practice}. We will text you shortly. Reply STOP to opt out.';
const input = (o: Record<string, unknown> = {}) => ({
  key: 'contact',
  name: 'Contact us',
  fields: [
    { field: 'first_name', required: true },
    { field: 'phone', required: false },
    { field: 'email', required: false },
  ],
  team_key: 'front_office',
  reply: 'assistant',
  first_text: FIRST,
  ...o,
});

describe('lead forms', () => {
  it('a form is checked: a known team, a phone or email field, a first text with STOP and no detector hit, at most 10', () => {
    const t = db();
    const made = createForm(t.db, input(), null);
    expect(made).toMatchObject({ ok: true, form: { key: 'contact', team: { key: 'front_office', name: 'Front Office' }, enabled: true, submissions_30d: 0 } });
    expect(createForm(t.db, input(), null)).toMatchObject({ ok: false, code: 'duplicate' });
    expect(createForm(t.db, input({ key: 'b', team_key: 'nobody' }), null)).toMatchObject({ ok: false, code: 'unknown_team' });
    expect(createForm(t.db, input({ key: 'c', fields: [{ field: 'first_name', required: true }] }), null)).toMatchObject({ ok: false, code: 'invalid', fields: ['fields'] });
    expect(createForm(t.db, input({ key: 'd', first_text: 'Hi {first_name}.' }), null)).toMatchObject({ ok: false, code: 'invalid', fields: ['first_text'] });
    expect(createForm(t.db, input({ key: 'e', first_text: 'Cleanings from $79! Reply STOP to opt out.' }), null)).toMatchObject({ ok: false, code: 'guardrail', hits: ['amount'] });
    expect(createForm(t.db, input({ key: 'Bad Key' }), null)).toMatchObject({ ok: false, code: 'invalid', fields: ['key'] });
    for (let i = 2; i <= 10; i++) expect(createForm(t.db, input({ key: `form-${i}` }), null).ok, String(i)).toBe(true);
    expect(createForm(t.db, input({ key: 'form-11' }), null)).toMatchObject({ ok: false, code: 'limit' });

    if (!made.ok) throw new Error('not made');
    const edited = updateForm(t.db, made.form.id, { ...input({ name: 'Contact the office', team_key: 'billing', reply: 'team' }), key: undefined }, null);
    expect(edited).toMatchObject({ ok: true, form: { key: 'contact', name: 'Contact the office', team: { key: 'billing' }, reply: 'team' }, changed: ['name', 'team_key', 'reply'] });
    expect(setFormStatus(t.db, made.form.id, false)).toMatchObject({ ok: true, form: { enabled: false } });
    expect(updateForm(t.db, 9999, { ...input(), key: undefined }, null)).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('submissions list newest first, booked once the thread has a visit after them, with the 30-day count', () => {
    const t = db();
    const made = createForm(t.db, input(), null);
    if (!made.ok) throw new Error('not made');
    const conv = (address: string) => recordInbound(t.db, { channel: 'sms', address, body: 'Hi' }).conversation.id;
    const add = (c: number, status: string, at: number) =>
      t.db
        .prepare("INSERT INTO form_submissions (form_id, conversation_id, display_name, status, created_at) VALUES (?, ?, 'Maria G.', ?, ?)")
        .run(made.form.id, c, status, new Date(at).toISOString());
    const a = conv('+16025550142');
    const b = conv('+16025550143');
    add(a, 'texted', T0 - 40 * 86_400_000);
    add(a, 'texted', T0 - 60_000);
    add(b, 'with_team', T0 - 30_000);
    addEvent(t.db, a, 'visit_booked', { appointment_id: 'apt_1', rescheduled: false, via: 'book_visit' }, { kind: 'assistant' }, new Date(T0).toISOString());
    const listed = listSubmissions(t.db);
    expect(listed.map((s) => [s.form, s.status, s.team, s.conversation_id])).toEqual([
      ['Contact us', 'with_team', 'Front Office', b],
      ['Contact us', 'booked', 'Front Office', a],
      ['Contact us', 'booked', 'Front Office', a],
    ]);
    expect(listForms(t.db, new Date(T0))[0]?.submissions_30d).toBe(2);
  });

  it('the seed writes five forms once and never over an edit', () => {
    const t = db();
    expect(seedForms(t.db)).toBe(5);
    const forms = listForms(t.db, new Date(T0));
    expect(forms.map((f) => [f.key, f.team.key, f.reply])).toEqual([
      ['new-patient', 'front_office', 'assistant'],
      ['contact', 'front_office', 'assistant'],
      ['invisalign', 'front_office', 'assistant'],
      ['insurance-check', 'billing', 'team'],
      ['records-request', 'front_office', 'team'],
    ]);
    // Each seed's first text passes the same checks staff edits do.
    for (const s of FORM_SEEDS) expect(firstTextFaults(s.first_text, { humanName: 'Dana', practice: 'Atlantic Dental' }), s.key).toEqual({ fields: [], hits: [] });
    const contact = forms.find((f) => f.key === 'contact')!;
    expect(updateForm(t.db, contact.id, { ...input({ name: 'Ask us anything' }), key: undefined }, null).ok).toBe(true);
    expect(seedForms(t.db)).toBe(0);
    expect(listForms(t.db, new Date(T0)).find((f) => f.key === 'contact')?.name).toBe('Ask us anything');
  });
});
