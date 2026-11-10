import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type ConversationRow, type PracticeProfile } from '../contracts.js';
import {
  addLabel,
  addNote,
  openOperationsItem,
  openPatientConversation,
  recordInbound,
  recordOutbound,
  updateConversation,
} from '../conversations/core.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { applyFull } from '../crm/store.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import { getInboxItem, inboxCounts, InvalidCursorError, listInbox, type InboxQuery } from './queries.js';

// Mon–Fri 08:00–17:00, Sat 09:00–13:00, Sunday closed.
const profile: PracticeProfile = {
  ...DEFAULT_PRACTICE_PROFILE,
  hours: {
    mon: { open: '08:00', close: '17:00' },
    tue: { open: '08:00', close: '17:00' },
    wed: { open: '08:00', close: '17:00' },
    thu: { open: '08:00', close: '17:00' },
    fri: { open: '08:00', close: '17:00' },
    sat: { open: '09:00', close: '13:00' },
    sun: null,
  },
  holidays: [],
};

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

/** Pins the practice clock to a wall time in Phoenix on 2026-11-10 (a Tuesday); call again to move it. */
function at(time: string, date = '2026-11-10'): Date {
  const d = zonedInstant(date, time, PRACTICE_TIME_ZONE);
  setClockForTests(() => d.getTime());
  return d;
}

function fresh() {
  tmp = tmpDb();
  const db = tmp.db;
  savePracticeProfile(db, profile);
  at('09:00');
  const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Tester' });
  const brio = seedAgent(db, { first_name: 'Brio', last_name: 'Tester' });
  const front = createTeam(db, { key: 'front_desk', name: 'Front desk' });
  const clinical = createTeam(db, { key: 'clinical', name: 'Clinical' });
  const newPatient = createLabel(db, { key: 'new_patient', name: 'New patient', color: 'blue' });
  const billing = createLabel(db, { key: 'billing', name: 'Billing', color: 'amber' });
  return { db, quill, brio, front, clinical, newPatient, billing, QUILL: { kind: 'staff', id: quill.id } as const };
}

const SYSTEM = { kind: 'system' } as const;
let phoneSeq = 0;
/** A fictional +1 602 555-01xx number, one per call. */
const phone = (): string => `+1602555${String(100 + (phoneSeq += 1)).padStart(4, '0')}`;

let msgSeq = 0;
function patientThread(db: TmpDb['db'], body = 'hello', address = phone(), channel: 'sms' | 'whatsapp' | 'email' = 'sms'): ConversationRow {
  return recordInbound(db, { channel, address, body, provider_message_id: `q-${(msgSeq += 1)}` }).conversation;
}

const idsOf = (r: { items: { id: number }[] }) => r.items.map((i) => i.id);

describe('the inbox list', () => {
  it('the three views and their counts', () => {
    const { db, quill, brio, QUILL } = fresh();
    const mine1 = patientThread(db);
    const mine2 = patientThread(db);
    const theirs = patientThread(db);
    const loose1 = patientThread(db);
    const loose2 = patientThread(db);
    const resolved = patientThread(db);
    const snoozed = patientThread(db);
    updateConversation(db, mine1.id, { assignee_id: quill.id }, QUILL);
    updateConversation(db, mine2.id, { assignee_id: quill.id }, QUILL);
    updateConversation(db, resolved.id, { assignee_id: quill.id }, QUILL);
    updateConversation(db, theirs.id, { assignee_id: brio.id }, QUILL);
    updateConversation(db, resolved.id, { status: 'resolved' }, QUILL);
    updateConversation(db, snoozed.id, { status: 'snoozed', snoozed_until: '2026-11-12T16:00:00.000Z' }, QUILL);

    // the default is every open item
    const all = listInbox(db, quill.id);
    expect(new Set(idsOf(all))).toEqual(new Set([mine1.id, mine2.id, theirs.id, loose1.id, loose2.id]));
    expect(all.next_cursor).toBeNull();
    expect(all.counts).toEqual({ mine: 2, unassigned: 2, all: 5 });
    expect(new Set(idsOf(listInbox(db, quill.id, { view: 'mine' })))).toEqual(new Set([mine1.id, mine2.id]));
    expect(new Set(idsOf(listInbox(db, quill.id, { view: 'unassigned' })))).toEqual(new Set([loose1.id, loose2.id]));
    expect(new Set(idsOf(listInbox(db, brio.id, { view: 'mine' })))).toEqual(new Set([theirs.id]));
    // the counts are the open items per view whichever view or status is asked for
    expect(listInbox(db, quill.id, { view: 'mine' }).counts).toEqual({ mine: 2, unassigned: 2, all: 5 });
    expect(listInbox(db, quill.id, { status: 'resolved' }).counts).toEqual({ mine: 2, unassigned: 2, all: 5 });
    expect(idsOf(listInbox(db, quill.id, { status: 'resolved' }))).toEqual([resolved.id]);
    expect(idsOf(listInbox(db, quill.id, { status: 'snoozed' }))).toEqual([snoozed.id]);
    // the owner holds nothing
    expect(listInbox(db, null, { view: 'mine' }).items).toEqual([]);
    expect(listInbox(db, null).counts).toEqual({ mine: 0, unassigned: 2, all: 5 });
    // the nav badge reads the same numbers
    expect(inboxCounts(db, quill.id)).toEqual({ mine: 2, unassigned: 2, all: 5 });
    expect(inboxCounts(db, brio.id)).toEqual({ mine: 1, unassigned: 2, all: 5 });
    expect(inboxCounts(db, null)).toEqual({ mine: 0, unassigned: 2, all: 5 });

    // moving an item between views moves the counts with it
    updateConversation(db, loose1.id, { assignee_id: quill.id }, QUILL);
    expect(inboxCounts(db, quill.id)).toEqual({ mine: 3, unassigned: 1, all: 5 });
  });

  it('urgent first, then the soonest promise, then the latest activity', () => {
    const { db, QUILL } = fresh();
    const mk = (time: string, body: string): ConversationRow => {
      at(time);
      return patientThread(db, body);
    };
    const handOff = (c: ConversationRow, time: string): void => {
      at(time);
      updateConversation(db, c.id, { assistant: 'off' }, QUILL); // a 15-minute first-reply promise from now
    };
    const low = mk('09:00', 'low');
    const n4 = mk('09:01', 'older, no promise');
    const n1 = mk('09:02', 'soonest promise');
    const n2 = mk('09:03', 'later promise');
    const high = mk('09:04', 'high');
    const urgent = mk('09:05', 'urgent');
    const n3 = mk('09:06', 'newest, no promise');
    updateConversation(db, low.id, { priority: 'low' }, QUILL);
    updateConversation(db, high.id, { priority: 'high' }, QUILL);
    updateConversation(db, urgent.id, { priority: 'urgent' }, QUILL);
    handOff(n1, '09:10'); // due 09:25
    handOff(n2, '09:12'); // due 09:27
    handOff(low, '09:11'); // due 09:26, but low
    at('09:30');

    const list = listInbox(db, QUILL.id);
    expect(idsOf(list)).toEqual([urgent.id, high.id, n1.id, n2.id, n3.id, n4.id, low.id]);

    // the item carries its promise, judged on the open clock
    const first = list.items.find((i) => i.id === n1.id)!;
    expect(first.promise).toEqual({ kind: 'first_reply', due_at: zonedInstant('2026-11-10', '09:25', PRACTICE_TIME_ZONE).toISOString(), state: 'breached', business_minutes_left: 0 });
    at('09:15');
    const again = listInbox(db, QUILL.id).items.find((i) => i.id === n1.id)!;
    expect(again.promise).toEqual({ kind: 'first_reply', due_at: first.promise!.due_at, state: 'on_track', business_minutes_left: 10 });
    expect(listInbox(db, QUILL.id).items.find((i) => i.id === n3.id)!.promise).toBeNull();

    // a new message on the newest item changes nothing about who is ahead of whom among the promised ones
    at('09:21');
    recordInbound(db, { channel: 'sms', address: n4.address!, body: 'any news?', provider_message_id: 'q-n4-2' });
    expect(idsOf(listInbox(db, QUILL.id))).toEqual([urgent.id, high.id, n1.id, n2.id, n4.id, n3.id, low.id]);
  });

  it('filters by status, kind, team and label', () => {
    const { db, quill, front, clinical, newPatient, billing, QUILL } = fresh();
    const a = patientThread(db);
    const b = patientThread(db);
    const c = patientThread(db);
    const ops = openOperationsItem(db, { ops_type: 'exception', title: 'Sync failed', payload: {}, team_key: 'front_desk' }, SYSTEM).conversation;
    updateConversation(db, a.id, { team_id: front.id }, QUILL);
    updateConversation(db, b.id, { team_id: clinical.id }, QUILL);
    addLabel(db, a.id, newPatient.key, QUILL);
    addLabel(db, b.id, newPatient.key, QUILL);
    addLabel(db, b.id, billing.key, QUILL);
    updateConversation(db, c.id, { status: 'resolved' }, QUILL);
    const ids = (q: InboxQuery) => new Set(idsOf(listInbox(db, quill.id, q)));

    expect(ids({})).toEqual(new Set([a.id, b.id, ops.id]));
    expect(ids({ status: 'resolved' })).toEqual(new Set([c.id]));
    expect(ids({ kind: 'operations' })).toEqual(new Set([ops.id]));
    expect(ids({ kind: 'patient' })).toEqual(new Set([a.id, b.id]));
    expect(ids({ team: 'front_desk' })).toEqual(new Set([a.id, ops.id]));
    expect(ids({ team: 'clinical' })).toEqual(new Set([b.id]));
    expect(ids({ team: 'no_such_team' })).toEqual(new Set());
    expect(ids({ label: 'new_patient' })).toEqual(new Set([a.id, b.id]));
    expect(ids({ label: 'billing' })).toEqual(new Set([b.id]));
    expect(ids({ label: 'no_such_label' })).toEqual(new Set());
    expect(ids({ kind: 'patient', team: 'front_desk', label: 'new_patient' })).toEqual(new Set([a.id]));
    expect(ids({ view: 'mine', team: 'front_desk' })).toEqual(new Set());

    // the counts follow the other filters but are always the open items
    expect(listInbox(db, quill.id, { team: 'front_desk' }).counts).toEqual({ mine: 0, unassigned: 2, all: 2 });
    expect(listInbox(db, quill.id, { kind: 'patient', status: 'resolved' }).counts).toEqual({ mine: 0, unassigned: 2, all: 2 });
    expect(listInbox(db, quill.id, { label: 'billing' }).counts).toEqual({ mine: 0, unassigned: 1, all: 1 });

    // the item says what it is
    const item = listInbox(db, quill.id, { label: 'billing' }).items[0]!;
    expect(item).toMatchObject({
      id: b.id,
      kind: 'patient',
      channel: 'sms',
      team: { key: 'clinical', name: 'Clinical' },
      assignee: null,
      priority: 'normal',
      status: 'open',
      assistant: 'on',
      promise: null,
    });
    expect(item.labels.map((l) => l.key).sort()).toEqual(['billing', 'new_patient']);
    expect(item.labels.find((l) => l.key === 'billing')).toEqual({ key: 'billing', name: 'Billing', color: 'amber' });
  });

  it('search by name and by phone digits, never by message text', () => {
    const { db, quill } = fresh();
    mirror(db, [person({ id: 'pat_s1', first_name: 'José', last_name: 'Whitlock' }), person({ id: 'pat_s2', first_name: 'Marguerite', last_name: 'Oakhurst' })]);
    const jose = openPatientConversation(db, { channel: 'sms', address: '+16025550142', patient_id: 'pat_s1' }, SYSTEM).conversation;
    const marg = openPatientConversation(db, { channel: 'whatsapp', address: '+14805550177', patient_id: 'pat_s2' }, SYSTEM).conversation;
    const stranger = recordInbound(db, { channel: 'sms', address: '+16235550188', body: 'zebra crossing 5559999 and Marguerite', provider_message_id: 'q-s3' }).conversation;
    const mail = recordInbound(db, { channel: 'email', address: 'wren.halloway2026@example.com', body: 'hello', provider_message_id: '<q-s4@example.com>' }).conversation;
    const ops = openOperationsItem(db, { ops_type: 'exception', title: 'Insurance check failed', payload: { note: 'Whitlock again' } }, SYSTEM).conversation;
    const find = (q: string) => new Set(idsOf(listInbox(db, quill.id, { q })));

    // the name, with accents and case folded; a part of it, either side
    expect(find('jose')).toEqual(new Set([jose.id]));
    expect(find('JOSÉ')).toEqual(new Set([jose.id]));
    expect(find('whit')).toEqual(new Set([jose.id]));
    expect(find('  marguerite ')).toEqual(new Set([marg.id])); // not the stranger's message text
    expect(find('Oakhurst')).toEqual(new Set([marg.id]));
    // an operations item's title, not its payload
    expect(find('insurance')).toEqual(new Set([ops.id]));
    expect(find('whitlock')).toEqual(new Set([jose.id]));
    // four or more digits find the address, in any writing; fewer digits are only a piece of a name
    expect(find('(602) 555-0142')).toEqual(new Set([jose.id]));
    expect(find('6025550142')).toEqual(new Set([jose.id]));
    expect(find('+1 602 555 0142')).toEqual(new Set([jose.id]));
    expect(find('0177')).toEqual(new Set([marg.id]));
    expect(find('555')).toEqual(new Set([stranger.id])); // three digits: no address match, only a title that shows them
    expect(find('5550188')).toEqual(new Set([stranger.id]));
    // a stranger's address shows as the title, so its formatted text is searchable too
    expect(find('(623)')).toEqual(new Set([stranger.id]));
    // never the text of a message
    expect(find('zebra')).toEqual(new Set());
    expect(find('5559999')).toEqual(new Set());
    expect(find('halloway')).toEqual(new Set([mail.id])); // its title is the address
    expect(find('')).toEqual(new Set([jose.id, marg.id, stranger.id, mail.id, ops.id])); // empty is no search
    // search applies to the counts too
    expect(listInbox(db, quill.id, { q: 'jose' }).counts).toEqual({ mine: 0, unassigned: 1, all: 1 });
  });

  it('paging returns every item once while new messages arrive', () => {
    const { db, quill, QUILL } = fresh();
    const made: ConversationRow[] = [];
    for (let i = 0; i < 7; i += 1) {
      at(`09:0${i}`);
      made.push(patientThread(db, `first ${i}`));
    }
    at('09:10');
    const [c1, c2, , , , , c7] = made as [ConversationRow, ConversationRow, ConversationRow, ConversationRow, ConversationRow, ConversationRow, ConversationRow];

    const page1 = listInbox(db, quill.id, { limit: 3 });
    expect(idsOf(page1)).toEqual(made.slice(4).reverse().map((c) => c.id)); // newest activity first
    expect(page1.next_cursor).toBeTypeOf('string');

    // while the list is open: the two oldest items, still to come, get messages (each moves to the top of a fresh
    // list); a seen item gets one too; a promise starts on one; and a new conversation arrives
    at('09:11');
    recordInbound(db, { channel: 'sms', address: c1.address!, body: 'second', provider_message_id: 'q-late-1' });
    recordInbound(db, { channel: 'sms', address: c2.address!, body: 'second', provider_message_id: 'q-late-2' });
    recordInbound(db, { channel: 'sms', address: c7.address!, body: 'second', provider_message_id: 'q-late-3' });
    updateConversation(db, c1.id, { assistant: 'off' }, QUILL);
    const arrival = patientThread(db, 'brand new');

    const seen = [...idsOf(page1)];
    let cursor = page1.next_cursor;
    for (let i = 0; i < 5 && cursor !== null; i += 1) {
      const page = listInbox(db, quill.id, { limit: 3, cursor });
      seen.push(...idsOf(page));
      cursor = page.next_cursor;
    }
    expect(cursor).toBeNull();
    expect([...seen].sort((x, y) => x - y)).toEqual(made.map((c) => c.id)); // each once; the arrival waits for the next refresh
    expect(seen).not.toContain(arrival.id);
    // a fresh list leads with the new activity
    expect(idsOf(listInbox(db, quill.id)).slice(0, 4)).toEqual([c1.id, arrival.id, c7.id, c2.id]); // the promised one, then the latest activity

    // a cursor that is not ours is refused, and says nothing of its content
    for (const bad of ['', 'abc', 'e30', Buffer.from('{"k":1}').toString('base64url'), `x${page1.next_cursor!.slice(1)}`]) {
      expect(() => listInbox(db, quill.id, { cursor: bad }), bad).toThrow(InvalidCursorError);
    }
    // a limit past the bounds is clamped
    expect(listInbox(db, quill.id, { limit: 1000 }).items).toHaveLength(8);
    expect(listInbox(db, quill.id, { limit: 0 }).items).toHaveLength(1);
  });

  it('titles come from the patient mirror, the address or the operations title', () => {
    const { db, quill, front, QUILL } = fresh();
    mirror(db, [person({ id: 'pat_t1', first_name: 'Odalys', last_name: 'Fernsby' })]);
    const named = openPatientConversation(db, { channel: 'sms', address: '+16025550142', patient_id: 'pat_t1' }, SYSTEM).conversation;
    const unmirrored = openPatientConversation(db, { channel: 'sms', address: '+14805550143', patient_id: 'pat_gone' }, SYSTEM).conversation;
    const us = patientThread(db, 'hi', '+16235550144', 'whatsapp');
    const abroad = patientThread(db, 'hi', '+971500000001', 'sms');
    const mail = patientThread(db, 'hi', 'wren.halloway@example.com', 'email');
    const ops = openOperationsItem(db, { ops_type: 'exception', title: 'Dentrix write failed', payload: {}, team_key: 'front_desk' }, SYSTEM).conversation;
    const item = (id: number) => getInboxItem(db, id)!;

    expect(item(named.id).title).toBe('Odalys Fernsby');
    expect(item(unmirrored.id).title).toBe('(480) 555-0143'); // linked to a patient the mirror does not hold
    expect(item(us.id).title).toBe('(623) 555-0144');
    expect(item(abroad.id).title).toBe('+971500000001');
    expect(item(mail.id).title).toBe('wren.halloway@example.com');
    expect(item(ops.id)).toMatchObject({ title: 'Dentrix write failed', preview: 'Dentrix write failed', kind: 'operations', channel: null, team: { key: 'front_desk', name: 'Front desk' } });
    expect(getInboxItem(db, 99999)).toBeNull();

    // the preview is the latest message, not a note, a draft or an event; long text is cut to 140 characters
    expect(item(us.id).preview).toBe('hi');
    at('09:05');
    addNote(db, us.id, 'private remark', QUILL);
    updateConversation(db, us.id, { priority: 'high' }, QUILL);
    expect(item(us.id).preview).toBe('hi');
    at('09:06');
    recordOutbound(db, us.id, { body: `${'Friday works for us. '.repeat(20)}`, author: QUILL, delivery: 'sent' });
    const long = item(us.id).preview;
    expect([...long]).toHaveLength(140);
    expect(long.startsWith('Friday works for us. Friday works')).toBe(true);
    expect(long.endsWith('…')).toBe(true);
    at('09:07');
    recordInbound(db, { channel: 'whatsapp', address: '+16235550144', body: 'line one\n\n  line   two', provider_message_id: 'q-t-2' });
    expect(item(us.id).preview).toBe('line one line two');

    // the assistant reads on while a pause runs out and after it has ended
    updateConversation(db, named.id, { assistant: 'paused', assistant_paused_until: '2026-11-10T17:00:00.000Z' }, QUILL);
    expect(item(named.id).assistant).toBe('paused');
    at('11:00'); // 18:00 UTC
    expect(item(named.id).assistant).toBe('on');
    updateConversation(db, named.id, { assistant: 'off', assignee_id: quill.id, team_id: front.id }, QUILL);
    expect(item(named.id)).toMatchObject({ assistant: 'off', assignee: { id: quill.id, name: 'Quill Tester' }, team: { key: 'front_desk', name: 'Front desk' } });
    // the promise is judged under the priority and team it was made under
    expect(item(named.id).promise).toMatchObject({ kind: 'first_reply', state: 'on_track' });
  });
});

// ───────────── fixtures for the mirror ─────────────

let personSeq = 0;
function person(over: Partial<Patient> = {}): Patient {
  personSeq += 1;
  return {
    id: `pat_q${String(personSeq).padStart(4, '0')}`,
    first_name: `First${personSeq}`,
    last_name: `Last${personSeq}`,
    date_of_birth: '1980-01-02',
    phone: null,
    email: null,
    household_id: null,
    preferred_channel: 'sms',
    preferred_language: 'en',
    contact_prefs: { sms: true, email: true, phone: true },
    insurance: null,
    recall_type: null,
    recall_due: null,
    last_visit: null,
    medical_alert: false,
    status: 'active',
    created_at: '2019-01-01T17:00:00.000Z',
    updated_at: '2019-01-01T17:00:00.000Z',
    ...over,
  };
}

function mirror(db: TmpDb['db'], patients: Patient[]): void {
  applyFull(db, {
    head: 1,
    providers: [],
    patients,
    appointments: [],
    plans: [],
    balances: [],
    range: { from: '2020-01-01', to: '2030-01-01' },
  });
}
