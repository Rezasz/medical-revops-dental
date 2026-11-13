import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { CONVERSATION_EVENT_TYPES, type EventRow, type TimelineEntry } from '../contracts.js';
import {
  addDraft,
  addEvent,
  addNote,
  openOperationsItem,
  recordInbound,
  recordOutbound,
  settleDraft,
  updateConversation,
} from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { EVENT_TEXT, eventText, InvalidBeforeError, listTimeline, nameLookup, type NameLookup } from './timeline.js';

const PHONE = '+16025550142';
const T0 = Date.parse('2026-11-10T09:00:00-07:00');

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

let clock = T0;
const tick = (ms = 60_000): void => void (clock += ms);

function fresh() {
  clock = T0;
  setClockForTests(() => clock);
  tmp = tmpDb();
  const db = tmp.db;
  const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Tester' });
  return { db, quill, QUILL: { kind: 'staff', id: quill.id } as const };
}

let seq = 0;
const inbound = (db: TmpDb['db'], body: string) =>
  recordInbound(db, { channel: 'sms', address: PHONE, body, provider_message_id: `p-${(seq += 1)}` });

const ids = (t: TimelineEntry[]) => t.map((e) => e.id);

describe('the thread timeline', () => {
  it('messages, notes, drafts and events interleave in time and page backwards', () => {
    const { db, quill, QUILL } = fresh();
    // 09:00 the patient writes (a created event and a message at the same instant); then one thing a minute.
    const first = inbound(db, 'Can I move my cleaning?');
    const c = first.conversation;
    tick();
    const note = addNote(db, c.id, 'Patient moved from the Gilbert office.', QUILL);
    tick();
    const draft = addDraft(db, c.id, 'Friday at 9 is open.', { kind: 'assistant' });
    tick();
    updateConversation(db, c.id, { assignee_id: quill.id }, QUILL);
    tick();
    const reply = recordOutbound(db, c.id, { body: 'Friday at 9 works.', author: QUILL, delivery: 'sent' });
    tick();
    settleDraft(db, draft.id, 'discarded', QUILL);
    tick();
    const phone = recordOutbound(db, c.id, { body: 'Typed on the phone.', author: { kind: 'business_phone' }, delivery: 'sent', provider_message_id: 'wa-1' });
    tick();
    const second = inbound(db, 'Thank you!');

    const all = listTimeline(db, c.id, { limit: 100 });
    expect(all.next_before).toBeNull();
    // time order; the thread's opening comes before the message that caused it; hidden: the note and draft events
    expect(ids(all.timeline).filter((id) => id.startsWith('m:'))).toEqual(
      [first.message!, note, draft, reply, phone, second.message!].map((m) => `m:${m.id}`),
    );
    expect(all.timeline.map((e) => e.type)).toEqual([
      'event', // created
      'message',
      'note',
      'draft',
      'event', // the draft's approval promise
      'event', // assignee
      'message', // the staff reply
      'event', // draft settled
      'event', // the promise cleared
      'message', // the phone
      'message',
    ]);
    expect(all.timeline.filter((e) => e.type === 'event').map((e) => e.text)).toEqual([
      'Conversation started',
      'Promise set: approval',
      'Assigned to Quill Tester',
      'Draft discarded',
      'Promise cleared',
    ]);
    expect(all.timeline.map((e) => e.at)).toEqual([...all.timeline.map((e) => e.at)].sort());

    const byId = new Map(all.timeline.map((e) => [e.id, e]));
    expect(byId.get(`m:${first.message!.id}`)).toMatchObject({ type: 'message', direction: 'in', body: 'Can I move my cleaning?', author: { kind: 'patient' } });
    expect(byId.get(`m:${note.id}`)).toMatchObject({ type: 'note', direction: 'internal', body: 'Patient moved from the Gilbert office.', author: { kind: 'staff', id: quill.id, name: 'Quill Tester' } });
    expect(byId.get(`m:${draft.id}`)).toMatchObject({ type: 'draft', direction: 'internal', draft_state: 'discarded', author: { kind: 'assistant', name: 'Assistant' } });
    expect(byId.get(`m:${reply.id}`)).toMatchObject({ type: 'message', direction: 'out', delivery: 'sent', author: { kind: 'staff', id: quill.id, name: 'Quill Tester' } });
    expect(byId.get(`m:${phone.id}`)).toMatchObject({ author: { kind: 'business_phone', name: 'WhatsApp phone' } });
    expect(byId.get(`m:${first.message!.id}`)?.author?.name).toBeUndefined();

    // pages go back: the newest page first, each page oldest-first, nothing twice and nothing lost
    const pages: TimelineEntry[][] = [];
    let before: string | undefined;
    for (let i = 0; i < 10; i += 1) {
      const page = listTimeline(db, c.id, { limit: 4, ...(before ? { before } : {}) });
      pages.push(page.timeline);
      if (page.next_before === null) break;
      before = page.next_before;
    }
    expect(pages.map((p) => p.length)).toEqual([4, 4, 3]);
    expect(pages.flat().reverse().length).toBe(all.timeline.length);
    expect(pages.slice().reverse().flat().map((e) => e.id)).toEqual(ids(all.timeline));
    expect(listTimeline(db, c.id, { limit: 4 }).next_before).toBe(pages[0]![0]!.id); // the oldest of the page

    // an operations item has events and notes, no messages
    const item = openOperationsItem(db, { ops_type: 'exception', title: 'Sync failed', payload: {} }, { kind: 'system' }).conversation;
    expect(listTimeline(db, item.id).timeline.map((e) => e.type)).toEqual(['event', 'event']); // created, promise set
  });

  it('pages walk through entries written in the same instant without losing or repeating one', () => {
    const { db } = fresh();
    const c = inbound(db, 'one').conversation;
    for (const body of ['two', 'three', 'four', 'five', 'six']) inbound(db, body); // the clock does not move
    const all = listTimeline(db, c.id, { limit: 100 }).timeline;
    expect(all).toHaveLength(7); // created + six messages
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 10; i += 1) {
      const page = listTimeline(db, c.id, { limit: 2, ...(before ? { before } : {}) });
      seen.unshift(...ids(page.timeline));
      if (page.next_before === null) break;
      before = page.next_before;
    }
    expect(seen).toEqual(ids(all));
    expect(() => listTimeline(db, c.id, { before: 'm:99999' })).toThrow(InvalidBeforeError);
    expect(() => listTimeline(db, c.id, { before: 'nonsense' })).toThrow(InvalidBeforeError);
  });
});

describe('event text', () => {
  const names: NameLookup = {
    staff: (id) => (id === 7 ? 'Quill Tester' : null),
    team: (key) => (key === 'front_desk' ? 'Front desk' : null),
    label: (key) => (key === 'new_patient' ? 'New patient' : null),
  };
  const event = (type: string, detail: EventRow['detail'] = {}): EventRow => ({ id: 1, conversation_id: 1, at: '2026-11-10T16:00:00.000Z', actor_kind: 'staff', actor_id: 7, type, detail });
  // A detail the way FD-14 and FD-23 write each type.
  const DETAILS: Record<string, EventRow['detail']> = {
    created: {},
    reopened: {},
    status: { from: 'open', to: 'resolved' },
    priority: { from: 'normal', to: 'urgent' },
    team: { from: null, to: 'front_desk' },
    assignee: { from: null, to: 7 },
    assistant: { from: 'on', to: 'paused', until: '2026-11-10T17:00:00.000Z' },
    identified: { patient_id: 'pat_0042', identity: 'verified' },
    label_added: { label: 'new_patient' },
    label_removed: { label: 'new_patient' },
    note: { message_id: 12 },
    draft: { message_id: 13 },
    draft_settled: { message_id: 13, state: 'sent' },
    promise: { kind: 'first_reply', due_at: '2026-11-10T17:15:00.000Z' },
    promise_set: { kind: 'callback', due_at: '2026-11-10T20:00:00.000Z' },
    promise_breached: { kind: 'first_reply' },
  };

  it('every FD-14 event type has a text, and an unknown one reads Updated', () => {
    for (const type of [...CONVERSATION_EVENT_TYPES, 'promise', 'promise_set', 'promise_breached']) {
      const fn = EVENT_TEXT[type];
      expect(fn, type).toBeTypeOf('function');
      const text = eventText(event(type, DETAILS[type]), names);
      expect(text, type).not.toBe('');
      expect(text, type).not.toBe('Updated');
      // ids, times and counts never ride in the text; names are the only specifics
      expect(text, type).not.toMatch(/\d/);
      expect(text, type).not.toContain('pat_');
    }
    expect(eventText(event('assignee', DETAILS.assignee), names)).toBe('Assigned to Quill Tester');
    expect(eventText(event('assignee', { from: 7, to: null }), names)).toBe('Unassigned');
    expect(eventText(event('team', DETAILS.team), names)).toBe('Moved to Front desk');
    expect(eventText(event('label_added', DETAILS.label_added), names)).toBe('Label added: New patient');
    expect(eventText(event('status', { from: 'open', to: 'snoozed', until: '2026-11-11T16:00:00.000Z' }), names)).toBe('Snoozed');

    // a type no task has given a text reads Updated; so does a name that is not a type
    for (const type of ['registration_check', 'handoff', 'zz_future', 'toString', '__proto__']) {
      expect(eventText(event(type, { x: 'y' }), names), type).toBe('Updated');
    }
    // a detail that is missing or odd never throws
    for (const type of Object.keys(DETAILS)) expect(() => eventText(event(type, {}), names), type).not.toThrow();
  });

  // FD-30: the assistant's turn and FD-29's identity checks and bookings read; their ids never do.
  it("the assistant's turns, identity checks and bookings read as words", () => {
    const names: NameLookup = { staff: () => null, team: () => null, label: () => null };
    const read = (type: string, detail: EventRow['detail']) => eventText({ id: 1, conversation_id: 1, at: '2026-11-10T16:00:00.000Z', actor_kind: 'assistant', actor_id: null, type, detail }, names);
    expect(read('identity_check', { result: 'match', fields: 'first_name,date_of_birth' })).toBe('Identity check passed');
    expect(read('identity_check', { result: 'no_match', fields: 'first_name,date_of_birth' })).toBe('Identity check failed');
    expect(read('visit_booked', { appointment_id: 'appt_12', rescheduled: false, via: 'book_visit' })).toBe('Visit booked');
    expect(read('visit_booked', { appointment_id: 'appt_12', rescheduled: true, via: 'book_visit' })).toBe('Visit moved');
    const turns = (['replied', 'drafted', 'handed_off', 'blocked', 'skipped', 'failed', 'opted_out', 'zz_future'] as const).map((outcome) => read('assistant_turn', { turn_id: 42, outcome }));
    expect(turns).toEqual([
      'Assistant replied',
      'Assistant drafted a reply',
      'Assistant handed off',
      'Assistant reply held back',
      'Assistant did not reply',
      'Assistant could not answer',
      'Assistant recorded an opt-out',
      'Assistant turn',
    ]);
    for (const text of turns) expect(text).not.toMatch(/\d/);
    // FD-64 (F4): a call's start and end; the provider's call id never reads.
    expect(read('call_started', { call_id: 'call_00000001ab12cd34', direction: 'inbound' })).toBe('Call started');
    expect(read('call_ended', { call_id: 'call_00000001ab12cd34', outcome: 'missed' })).toBe('Call ended');
    // FD-67: a website chat names the page it started on, by key.
    expect(read('chat_started', { page: 'new_patients', trigger: null })).toBe('Chat started on new_patients');
    expect(read('chat_started', {})).toBe('Chat started');
    // FD-69: an online booking's hold, by its day and time, never the person's details.
    expect(read('booking_hold', { hold: 7, date: '2026-11-11', start: '08:30' })).toBe('Online booking held · Wed, Nov 11 at 8:30 AM');
    expect(read('booking_hold', { hold: 7 })).toBe('Online booking held');
    // FD-69: a lead names its form or its campaign by key, never the person's words.
    expect(read('lead_received', { source: 'form', form: 'new-patient' })).toBe('New lead · new-patient');
    expect(read('lead_received', { source: 'ad_lead', campaign: 'invisalign_fall' })).toBe('New lead · invisalign_fall');
    expect(read('lead_received', { source: 'form' })).toBe('New lead');
  });

  it('a hand-off is not shown: its team and assistant events read instead', () => {
    const { db } = fresh();
    const team = createTeam(db, { key: 'front_desk', name: 'Front desk' });
    const c = inbound(db, 'Can I move my cleaning?').conversation;
    tick();
    updateConversation(db, c.id, { team_id: team.id }, { kind: 'assistant' });
    addEvent(db, c.id, 'handoff', { team: 'front_desk', via: 'card:money' }, { kind: 'assistant' });
    const texts = listTimeline(db, c.id, { limit: 50 }).timeline.filter((e) => e.type === 'event').map((e) => e.text);
    // The hand-off with the assistant on owes a first reply (PM consult 16): its promise event reads; the hand-off does not.
    expect(texts).toEqual(['Conversation started', 'Moved to Front desk', 'Promise set: first reply']);
  });

  it('reads names from the rows', () => {
    const { db, quill } = fresh();
    const team = createTeam(db, { key: 'front_desk', name: 'Front desk' });
    const lookup = nameLookup(db);
    expect(lookup.staff(quill.id)).toBe('Quill Tester');
    expect(lookup.staff(9999)).toBeNull();
    expect(lookup.team(team.key)).toBe('Front desk');
    expect(lookup.team('nope')).toBeNull();
    expect(lookup.label('nope')).toBeNull();
  });
});
