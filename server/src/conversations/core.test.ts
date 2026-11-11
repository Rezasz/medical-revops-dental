import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { ConversationActor, ConversationRow } from '../contracts.js';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { tx } from '../db/core.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import {
  addDraft,
  addEvent,
  addLabel,
  addNote,
  assistantActive,
  findOutboundByProviderId,
  getConversation,
  listEvents,
  listMessages,
  openOperationsItem,
  openPatientConversation,
  recordInbound,
  recordOutbound,
  removeLabel,
  setDelivery,
  settleDraft,
  updateConversation,
} from './core.js';
import { effectiveKind } from '../gate/rules.js';
import { createLabel, createTeam } from './teams.js';
import { ConversationError, type Actor } from './types.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
  setDemoOffsetMs(0);
});

function fresh(): TmpDb {
  tmp = tmpDb();
  return tmp;
}

const DAY = 86_400_000;
const SYSTEM: Actor = { kind: 'system' };
const PHONE = '+16025550142';
const OTHER_PHONE = '+14805550143';

/** Moves the practice clock; each call is one tick of a fake wall clock. */
function clockAt(iso: string): void {
  setClockForTests(() => Date.parse(iso));
}

function sms(address = PHONE, extra: Record<string, unknown> = {}) {
  return { channel: 'sms' as const, address, body: 'hello', ...extra };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof ConversationError ? e.code : `other:${(e as Error).message}`;
  }
  return undefined;
}

const count = (t: TmpDb, table: string) => t.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const events = (t: TmpDb, id: number) =>
  listEvents(t.db, id).map((e) => ({ type: e.type, actor_kind: e.actor_kind, actor_id: e.actor_id, detail: e.detail }));

describe('recordInbound', () => {
  it('one patient conversation per channel and address', () => {
    const t = fresh();
    const a = recordInbound(t.db, sms());
    const b = recordInbound(t.db, sms(PHONE, { body: 'second' }));
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.conversation.id).toBe(a.conversation.id);
    expect(listMessages(t.db, a.conversation.id).map((m) => m.body)).toEqual(['hello', 'second']);
    expect(a.conversation.kind).toBe('patient');
    expect(events(t, a.conversation.id)).toEqual([{ type: 'created', actor_kind: 'patient', actor_id: null, detail: {} }]);

    const wa = recordInbound(t.db, { channel: 'whatsapp', address: PHONE, body: 'hi' });
    expect(wa.created).toBe(true);
    expect(wa.conversation.id).not.toBe(a.conversation.id);
    expect(count(t, 'conversations')).toBe(2);
  });

  it('an inbound message reopens a resolved or snoozed conversation', () => {
    const t = fresh();
    const first = recordInbound(t.db, sms());
    const id = first.conversation.id;
    expect(first.reopened).toBe(false);

    updateConversation(t.db, id, { status: 'resolved' }, SYSTEM);
    const again = recordInbound(t.db, sms());
    expect(again.reopened).toBe(true);
    expect(again.conversation.status).toBe('open');

    updateConversation(t.db, id, { status: 'snoozed', snoozed_until: '2026-12-01T00:00:00.000Z' }, SYSTEM);
    const third = recordInbound(t.db, sms());
    expect(third.reopened).toBe(true);
    expect(third.conversation.status).toBe('open');
    expect(third.conversation.snoozed_until).toBeNull();

    // an open conversation is not "reopened"
    expect(recordInbound(t.db, sms()).reopened).toBe(false);
    expect(events(t, id).filter((e) => e.type === 'reopened')).toEqual([
      { type: 'reopened', actor_kind: 'patient', actor_id: null, detail: {} },
      { type: 'reopened', actor_kind: 'patient', actor_id: null, detail: {} },
    ]);
  });

  it('a repeated provider message id is a duplicate and writes nothing', () => {
    const t = fresh();
    clockAt('2026-11-10T10:00:00.000Z');
    const first = recordInbound(t.db, sms(PHONE, { provider_message_id: 'prov-1' }));
    updateConversation(t.db, first.conversation.id, { status: 'resolved' }, SYSTEM);
    const before = {
      conv: getConversation(t.db, first.conversation.id),
      messages: count(t, 'conversation_messages'),
      events: count(t, 'conversation_events'),
    };

    clockAt('2026-11-10T11:00:00.000Z');
    const dup = recordInbound(t.db, sms(PHONE, { body: 'again', provider_message_id: 'prov-1' }));
    expect(dup).toMatchObject({ duplicate: true, created: false, reopened: false, message: null });
    expect(dup.conversation.id).toBe(first.conversation.id);
    expect(count(t, 'conversation_messages')).toBe(before.messages);
    expect(count(t, 'conversation_events')).toBe(before.events);
    expect(getConversation(t.db, first.conversation.id)).toEqual(before.conv);
    expect(getConversation(t.db, first.conversation.id)?.status).toBe('resolved');

    // the same provider id on another thread is a different message
    const other = recordInbound(t.db, sms(OTHER_PHONE, { provider_message_id: 'prov-1' }));
    expect(other.duplicate).toBe(false);
  });

  it('addresses must be normalised for their channel', () => {
    const t = fresh();
    const bad = (channel: 'sms' | 'whatsapp' | 'voice' | 'email' | 'webchat' | 'social' | 'form', address: string) =>
      codeOf(() => recordInbound(t.db, { channel, address, body: 'x' }));
    expect(bad('sms', '6025550142')).toBe('invalid_address');
    expect(bad('sms', '(602) 555-0142')).toBe('invalid_address');
    expect(bad('whatsapp', '+1 602 555 0142')).toBe('invalid_address');
    expect(bad('voice', '16025550142')).toBe('invalid_address');
    expect(bad('email', 'Jane@Example.com')).toBe('invalid_address');
    expect(bad('email', 'jane@@example.com')).toBe('invalid_address');
    expect(bad('email', 'jane.example.com')).toBe('invalid_address');
    expect(bad('webchat', '')).toBe('invalid_address');
    expect(bad('social', 'x'.repeat(129))).toBe('invalid_address');
    expect(count(t, 'conversations')).toBe(0);

    expect(bad('sms', '+16025550142')).toBeUndefined();
    expect(bad('whatsapp', '+16025550142')).toBeUndefined();
    expect(bad('email', 'jane@example.com')).toBeUndefined();
    expect(bad('webchat', 'w'.repeat(128))).toBeUndefined();
    expect(bad('form', 'f')).toBeUndefined();
    expect(count(t, 'conversations')).toBe(5);
  });

  it('records a call turn as an inbound turn of the patient', () => {
    const t = fresh();
    const r = recordInbound(t.db, { channel: 'voice', address: PHONE, body: 'I need an appointment', kind: 'call_turn' });
    expect(r.message).toMatchObject({ kind: 'call_turn', direction: 'in', author_kind: 'patient', author_id: null, delivery: null });
  });

  it('keeps subject and media with the message', () => {
    const t = fresh();
    const r = recordInbound(t.db, {
      channel: 'email',
      address: 'jane@example.com',
      body: 'see attached',
      subject: 'Question',
      media: [{ kind: 'document', name: 'form.pdf' }],
    });
    expect(listMessages(t.db, r.conversation.id)[0]).toMatchObject({
      subject: 'Question',
      media: [{ kind: 'document', name: 'form.pdf' }],
    });
  });
});

describe('operations items', () => {
  it('an open operations item is not duplicated by its source reference', () => {
    const t = fresh();
    const item = { ops_type: 'exception', ops_ref: 'exc:claim-1', title: 'Claim held', payload: { claim: 'c1' } };
    const a = openOperationsItem(t.db, item, SYSTEM);
    const b = openOperationsItem(t.db, item, SYSTEM);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.conversation.id).toBe(a.conversation.id);
    expect(a.conversation).toMatchObject({ kind: 'operations', channel: null, address: null, payload: { claim: 'c1' }, priority: 'normal' });
    expect(count(t, 'conversations')).toBe(1);

    // a snoozed item is still open
    updateConversation(t.db, a.conversation.id, { status: 'snoozed', snoozed_until: '2026-12-01T00:00:00.000Z' }, SYSTEM);
    expect(openOperationsItem(t.db, item, SYSTEM).created).toBe(false);

    updateConversation(t.db, a.conversation.id, { status: 'resolved' }, SYSTEM);
    const c = openOperationsItem(t.db, item, SYSTEM);
    expect(c.created).toBe(true);
    expect(c.conversation.id).not.toBe(a.conversation.id);
    expect(count(t, 'conversations')).toBe(2);
  });

  it('items without a reference are never merged, and a team key files the item with its team', () => {
    const t = fresh();
    const team = createTeam(t.db, { key: 'billing', name: 'Billing' });
    const item = { ops_type: 'callback', title: 'Call back', payload: {}, priority: 'high' as const, team_key: 'billing' };
    const a = openOperationsItem(t.db, item, SYSTEM);
    const b = openOperationsItem(t.db, item, SYSTEM);
    expect(b.created).toBe(true);
    expect(a.conversation).toMatchObject({ priority: 'high', team_id: team.id });
    expect(codeOf(() => openOperationsItem(t.db, { ...item, team_key: 'nope' }, SYSTEM))).toBe('unknown_team');
    expect(count(t, 'conversations')).toBe(2);
  });
});

describe('events', () => {
  it('every change writes one event with its actor and no message text', () => {
    const t = fresh();
    clockAt('2026-11-10T10:00:00.000Z');
    const staff = seedAgent(t.db);
    const team = createTeam(t.db, { key: 'front_desk', name: 'Front desk' });
    createLabel(t.db, { key: 'vip', name: 'VIP', color: '#aa0000' });
    const id = recordInbound(t.db, sms()).conversation.id;
    const by: Actor = { kind: 'staff', id: staff.id };
    const base = events(t, id).length;

    updateConversation(t.db, id, { status: 'snoozed', snoozed_until: '2026-11-20T09:00:00.000Z' }, by);
    updateConversation(t.db, id, { priority: 'urgent' }, by);
    updateConversation(t.db, id, { team_id: team.id }, by);
    updateConversation(t.db, id, { assignee_id: staff.id }, by);
    updateConversation(t.db, id, { assistant: 'paused', assistant_paused_until: '2026-11-11T09:00:00.000Z' }, { kind: 'assistant' });
    updateConversation(t.db, id, { patient_id: 'pat_00042', identity: 'verified' }, { kind: 'workflow', key: 'identify' });
    addLabel(t.db, id, 'vip', by);
    removeLabel(t.db, id, 'vip', by);
    addNote(t.db, id, 'Call Jane Doe at +16025550142', by);

    const written = events(t, id).slice(base);
    expect(written).toEqual([
      { type: 'status', actor_kind: 'staff', actor_id: staff.id, detail: { from: 'open', to: 'snoozed', until: '2026-11-20T09:00:00.000Z' } },
      { type: 'priority', actor_kind: 'staff', actor_id: staff.id, detail: { from: 'normal', to: 'urgent' } },
      { type: 'team', actor_kind: 'staff', actor_id: staff.id, detail: { from: null, to: 'front_desk' } },
      { type: 'assignee', actor_kind: 'staff', actor_id: staff.id, detail: { from: null, to: staff.id } },
      { type: 'assistant', actor_kind: 'assistant', actor_id: null, detail: { from: 'on', to: 'paused', until: '2026-11-11T09:00:00.000Z' } },
      // the pause hands the conversation to people, which starts a promise (FD-23)
      { type: 'promise', actor_kind: 'system', actor_id: null, detail: { kind: 'first_reply', due_at: expect.any(String) as string } },
      { type: 'identified', actor_kind: 'workflow', actor_id: null, detail: { patient_id: 'pat_00042', identity: 'verified', workflow: 'identify' } },
      { type: 'label_added', actor_kind: 'staff', actor_id: staff.id, detail: { label: 'vip' } },
      { type: 'label_removed', actor_kind: 'staff', actor_id: staff.id, detail: { label: 'vip' } },
      { type: 'note', actor_kind: 'staff', actor_id: staff.id, detail: { message_id: expect.any(Number) as number } },
    ]);

    const raw = JSON.stringify(t.db.prepare('SELECT * FROM conversation_events').all());
    expect(raw).not.toContain('Jane');
    expect(raw).not.toContain('6025550142');
    expect(raw).not.toContain('Call ');
  });

  it('a change to the value it already has writes nothing', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    const before = getConversation(t.db, id);
    const n = events(t, id).length;
    updateConversation(t.db, id, { status: 'open', priority: 'normal', assistant: 'on', team_id: null, assignee_id: null }, SYSTEM);
    expect(events(t, id)).toHaveLength(n);
    expect(getConversation(t.db, id)).toEqual(before);
  });

  it('a conversation that is not there is not_found', () => {
    const t = fresh();
    expect(codeOf(() => updateConversation(t.db, 999, { priority: 'low' }, SYSTEM))).toBe('not_found');
    expect(codeOf(() => addNote(t.db, 999, 'x', SYSTEM))).toBe('not_found');
    expect(codeOf(() => addLabel(t.db, 999, 'vip', SYSTEM))).toBe('not_found');
    expect(codeOf(() => recordOutbound(t.db, 999, { body: 'x', author: SYSTEM, delivery: 'pending' }))).toBe('not_found');
    expect(codeOf(() => addEvent(t.db, 999, 'custom', {}, SYSTEM))).toBe('not_found');
  });

  it('addEvent writes a later task event in the caller transaction, with ids and keys only', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    const e = addEvent(t.db, id, 'promise_set', { kind: 'first_reply', due: '2026-11-10T10:05:00.000Z', n: 3, ok: true, none: null }, { kind: 'staff', id: 7 });
    expect(e).toMatchObject({ conversation_id: id, type: 'promise_set', actor_kind: 'staff', actor_id: 7 });
    expect(e.detail).toEqual({ kind: 'first_reply', due: '2026-11-10T10:05:00.000Z', n: 3, ok: true, none: null });
    expect(listEvents(t.db, id).at(-1)).toEqual(e);

    // text, names and numbers are refused and nothing is written
    let n = events(t, id).length;
    expect(codeOf(() => addEvent(t.db, id, 'x', { body: 'Call Jane Doe' }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => addEvent(t.db, id, 'x', { phone: '16025550142' }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => addEvent(t.db, id, 'x', { email: 'jane@example.com' }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => addEvent(t.db, id, 'bad type', {}, SYSTEM))).toBe('invalid_input');
    // a phone number written with separators has no run of seven digits, and is refused all the same
    expect(codeOf(() => addEvent(t.db, id, 'x', { ref: '602-555-0142' }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => addEvent(t.db, id, 'x', { ref: '602.555.0142' }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => addEvent(t.db, id, 'x', { ref: '1-602-555-0142' }, SYSTEM))).toBe('invalid_input');
    expect(events(t, id)).toHaveLength(n);
    // an ISO time is not a phone number
    const accepted = codeOf(() => addEvent(t.db, id, 'x', { at: '2026-11-10T10:05:00.000Z', day: '2026-11-10' }, SYSTEM));
    expect(accepted).toBeUndefined();
    expect(events(t, id)).toHaveLength(n + 1);
    n += 1;

    // it joins the caller's transaction: a rollback takes the event with it
    expect(() =>
      tx(t.db, (db) => {
        addEvent(db, id, 'rolled_back', {}, SYSTEM);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(events(t, id)).toHaveLength(n);
  });

  it('a caller cannot use the workflow detail key the actor owns', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    const n = events(t, id).length;
    const flow: Actor = { kind: 'workflow', key: 'recall' };
    expect(codeOf(() => addEvent(t.db, id, 'x', { workflow: 'other' }, flow))).toBe('invalid_input');
    expect(codeOf(() => addEvent(t.db, id, 'x', { workflow: 'recall' }, flow))).toBe('invalid_input');
    expect(codeOf(() => addEvent(t.db, id, 'x', { workflow: 'recall' }, SYSTEM))).toBe('invalid_input');
    expect(events(t, id)).toHaveLength(n);
    // the actor's own key is still recorded
    expect(addEvent(t.db, id, 'x', { step: 'one' }, flow).detail).toEqual({ step: 'one', workflow: 'recall' });
  });

  it('events are append-only', () => {
    const t = fresh();
    recordInbound(t.db, sms());
    expect(() => t.db.prepare("UPDATE conversation_events SET type = 'x'").run()).toThrow('conversation_events is append-only');
    expect(() => t.db.prepare('DELETE FROM conversation_events').run()).toThrow('conversation_events is append-only');
    expect(count(t, 'conversation_events')).toBe(1);
  });

  it('a write inside a caller transaction rolls back with it', () => {
    const t = fresh();
    expect(() =>
      tx(t.db, (db) => {
        recordInbound(db, sms());
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(count(t, 'conversations')).toBe(0);
    expect(count(t, 'conversation_events')).toBe(0);
  });
});

describe('the database', () => {
  it('the database refuses inconsistent rows', () => {
    const t = fresh();
    const staff = seedAgent(t.db);
    const at = '2026-11-10T10:00:00.000Z';
    const conv = t.db.prepare(
      `INSERT INTO conversations (kind, channel, address, ops_type, last_activity_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, '${at}', '${at}', '${at}')`,
    );
    expect(() => conv.run('patient', null, '+16025550142', null)).toThrow(/CHECK constraint/); // no channel
    expect(() => conv.run('operations', 'sms', null, 'exception')).toThrow(/CHECK constraint/); // an item with a channel
    expect(() => conv.run('patient', 'sms', '+16025550142', 'exception')).toThrow(/CHECK constraint/); // a thread with an ops type
    expect(() => conv.run('operations', null, null, null)).toThrow(/CHECK constraint/); // an item with no type
    const id = recordInbound(t.db, sms()).conversation.id;
    // a second thread for the same channel and address, and a second open item for the same source, bypassing the core
    expect(() => conv.run('patient', 'sms', PHONE, null)).toThrow(/UNIQUE constraint/);
    const item = openOperationsItem(t.db, { ops_type: 'exception', ops_ref: 'exc:claim-9', title: 'Held', payload: {} }, SYSTEM).conversation;
    const itemRow = t.db.prepare(
      `INSERT INTO conversations (kind, ops_type, ops_ref, last_activity_at, created_at, updated_at)
       VALUES ('operations', 'exception', 'exc:claim-9', '${at}', '${at}', '${at}')`,
    );
    expect(() => itemRow.run()).toThrow(/UNIQUE constraint/);
    updateConversation(t.db, item.id, { status: 'resolved' }, SYSTEM);
    expect(() => itemRow.run()).not.toThrow(); // once the first is resolved, the reference may open again

    const msg = t.db.prepare(
      `INSERT INTO conversation_messages (conversation_id, kind, direction, author_kind, author_id, body, delivery, draft_state, created_at, updated_at)
       VALUES (${id}, ?, ?, ?, ?, 'x', ?, ?, '${at}', '${at}')`,
    );
    expect(() => msg.run('note', 'in', 'patient', null, null, null)).toThrow(/CHECK constraint/); // a note with direction in
    expect(() => msg.run('note', 'internal', 'patient', null, null, null)).toThrow(/CHECK constraint/); // a patient-written note
    expect(() => msg.run('message', 'in', 'staff', staff.id, null, null)).toThrow(/CHECK constraint/); // inbound by staff
    expect(() => msg.run('draft', 'internal', 'assistant', null, null, null)).toThrow(/CHECK constraint/); // a draft without a state
    expect(() => msg.run('note', 'internal', 'staff', staff.id, null, 'pending')).toThrow(/CHECK constraint/); // a note with a draft state
    expect(() => msg.run('message', 'out', 'assistant', null, null, null)).toThrow(/CHECK constraint/); // outbound without delivery
    expect(() => msg.run('message', 'in', 'patient', null, 'sent', null)).toThrow(/CHECK constraint/); // inbound with a delivery
    expect(() => msg.run('message', 'out', 'staff', null, 'pending', null)).toThrow(/CHECK constraint/); // staff without an id
    expect(() => msg.run('message', 'out', 'assistant', staff.id, 'pending', null)).toThrow(/CHECK constraint/); // an id on a non-staff author
    expect(() => msg.run('message', 'internal', 'system', null, null, null)).toThrow(/CHECK constraint/); // an internal message
    expect(() => msg.run('note', 'internal', 'business_phone', null, null, null)).toThrow(/CHECK constraint/); // business phone only sends

    // the consistent shapes pass
    expect(() => msg.run('message', 'out', 'business_phone', null, 'sent', null)).not.toThrow();
    expect(() => msg.run('draft', 'internal', 'assistant', null, null, 'pending')).not.toThrow();
    expect(() => msg.run('note', 'internal', 'staff', staff.id, null, null)).not.toThrow();
    expect(() => conv.run('operations', null, null, 'exception')).not.toThrow();
  });

  it('only active staff can be assigned', () => {
    const t = fresh();
    const active = seedAgent(t.db);
    const gone = seedAgent(t.db, { active: false });
    const id = recordInbound(t.db, sms()).conversation.id;
    const n = events(t, id).length;
    expect(codeOf(() => updateConversation(t.db, id, { assignee_id: gone.id }, SYSTEM))).toBe('not_staff');
    expect(codeOf(() => updateConversation(t.db, id, { assignee_id: 9999 }, SYSTEM))).toBe('not_staff');
    expect(getConversation(t.db, id)?.assignee_id).toBeNull();
    expect(events(t, id)).toHaveLength(n);

    expect(updateConversation(t.db, id, { assignee_id: active.id }, SYSTEM).assignee_id).toBe(active.id);
    expect(updateConversation(t.db, id, { assignee_id: null }, SYSTEM).assignee_id).toBeNull();
    expect(events(t, id).slice(n).map((e) => e.detail)).toEqual([
      { from: null, to: active.id },
      { from: active.id, to: null },
    ]);
    expect(codeOf(() => updateConversation(t.db, id, { team_id: 999 }, SYSTEM))).toBe('unknown_team');
  });

  it('a failed update changes nothing, including its earlier fields', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    const n = events(t, id).length;
    expect(codeOf(() => updateConversation(t.db, id, { priority: 'urgent', assignee_id: 9999 }, SYSTEM))).toBe('not_staff');
    expect(getConversation(t.db, id)?.priority).toBe('normal');
    expect(events(t, id)).toHaveLength(n);
  });
});

describe('delivery', () => {
  function outbound(t: TmpDb, delivery: 'pending' | 'sent' | 'blocked' | 'failed' = 'pending', providerId?: string) {
    const id = recordInbound(t.db, sms()).conversation.id;
    return recordOutbound(t.db, id, { body: 'reply', author: { kind: 'assistant' }, delivery, provider_message_id: providerId ?? null });
  }
  const deliveryOf = (t: TmpDb, id: number) =>
    t.db.prepare('SELECT delivery FROM conversation_messages WHERE id = ?').pluck().get(id) as string;

  it('delivery moves forward only', () => {
    const t = fresh();
    const m = outbound(t);
    expect(setDelivery(t.db, m.id, 'sent', 'prov-9')).toBe(true);
    expect(setDelivery(t.db, m.id, 'delivered')).toBe(true);
    expect(setDelivery(t.db, m.id, 'sent')).toBe(false);
    expect(deliveryOf(t, m.id)).toBe('delivered');
    expect(setDelivery(t.db, m.id, 'failed')).toBe(false);
    expect(deliveryOf(t, m.id)).toBe('delivered');
    expect(setDelivery(t.db, m.id, 'delivered')).toBe(false);
    expect(setDelivery(t.db, m.id, 'read')).toBe(true);
    expect(setDelivery(t.db, m.id, 'delivered')).toBe(false);
    expect(deliveryOf(t, m.id)).toBe('read');

    const found = findOutboundByProviderId(t.db, 'sms', 'prov-9');
    expect(found?.id).toBe(m.id);
    expect(findOutboundByProviderId(t.db, 'whatsapp', 'prov-9')).toBeNull();
    expect(findOutboundByProviderId(t.db, 'sms', 'unknown')).toBeNull();
  });

  it('failed comes only from pending or sent, and blocked never changes', () => {
    const t = fresh();
    const a = outbound(t);
    expect(setDelivery(t.db, a.id, 'failed')).toBe(true);
    expect(setDelivery(t.db, a.id, 'sent')).toBe(false);
    expect(deliveryOf(t, a.id)).toBe('failed');

    const b = recordOutbound(t.db, a.conversation_id, { body: 'x', author: SYSTEM, delivery: 'sent' });
    expect(setDelivery(t.db, b.id, 'failed')).toBe(true);

    const c = recordOutbound(t.db, a.conversation_id, { body: 'x', author: SYSTEM, delivery: 'blocked' });
    for (const d of ['pending', 'sent', 'delivered', 'read', 'failed'] as const) expect(setDelivery(t.db, c.id, d)).toBe(false);
    expect(deliveryOf(t, c.id)).toBe('blocked');
    // nothing moves a message into blocked: the send gate records it blocked when it refuses
    const d = recordOutbound(t.db, a.conversation_id, { body: 'x', author: SYSTEM, delivery: 'pending' });
    expect(setDelivery(t.db, d.id, 'blocked')).toBe(false);
  });

  it('a message that is not outbound, or not there, has no delivery to move', () => {
    const t = fresh();
    const inbound = recordInbound(t.db, sms());
    expect(setDelivery(t.db, inbound.message!.id, 'sent')).toBe(false);
    expect(setDelivery(t.db, 999, 'sent')).toBe(false);
    const note = addNote(t.db, inbound.conversation.id, 'x', SYSTEM);
    expect(findOutboundByProviderId(t.db, 'sms', note.provider_message_id ?? 'none')).toBeNull();
  });

  it('last_outbound_at moves when a message first reaches sent, not before and not on failure', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    const lastOut = () => getConversation(t.db, id)?.last_outbound_at;
    clockAt('2026-11-10T10:00:00.000Z');
    recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'blocked' });
    recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'failed' });
    const pending = recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'pending' });
    expect(lastOut()).toBeNull();

    // It takes the message's own time (FD-16 n1), not the time the provider confirmed it.
    clockAt('2026-11-10T10:05:00.000Z');
    expect(setDelivery(t.db, pending.id, 'sent')).toBe(true);
    expect(lastOut()).toBe('2026-11-10T10:00:00.000Z');

    // a later step of the same message is not a new send
    clockAt('2026-11-10T10:06:00.000Z');
    expect(setDelivery(t.db, pending.id, 'delivered')).toBe(true);
    expect(lastOut()).toBe('2026-11-10T10:00:00.000Z');

    // a message recorded sent moves it at once
    clockAt('2026-11-10T10:10:00.000Z');
    recordOutbound(t.db, id, { body: 'x', author: { kind: 'business_phone' }, delivery: 'sent' });
    expect(lastOut()).toBe('2026-11-10T10:10:00.000Z');

    // a send that fails does not count
    clockAt('2026-11-10T10:20:00.000Z');
    const failing = recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'pending' });
    clockAt('2026-11-10T10:21:00.000Z');
    expect(setDelivery(t.db, failing.id, 'failed')).toBe(true);
    expect(lastOut()).toBe('2026-11-10T10:10:00.000Z');

    // pending can go straight to delivered or read; either counts as reaching the patient
    clockAt('2026-11-10T10:30:00.000Z');
    const quick = recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'pending' });
    clockAt('2026-11-10T10:31:00.000Z');
    expect(setDelivery(t.db, quick.id, 'read')).toBe(true);
    expect(lastOut()).toBe('2026-11-10T10:30:00.000Z');

    // an older message confirmed after a newer one never moves it back
    clockAt('2026-11-10T10:40:00.000Z');
    const slow = recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'pending' });
    clockAt('2026-11-10T10:45:00.000Z');
    recordOutbound(t.db, id, { body: 'x', author: { kind: 'business_phone' }, delivery: 'sent' });
    clockAt('2026-11-10T10:46:00.000Z');
    expect(setDelivery(t.db, slow.id, 'sent')).toBe(true);
    expect(lastOut()).toBe('2026-11-10T10:45:00.000Z');
  });

  it("a patient message that arrives while the practice's message is pending stays newer than it", () => {
    const t = fresh();
    clockAt('2026-11-10T09:00:00.000Z');
    const id = recordInbound(t.db, sms()).conversation.id;
    clockAt('2026-11-10T10:00:00.000Z');
    const pending = recordOutbound(t.db, id, { body: 'See you Friday.', author: SYSTEM, delivery: 'pending' });
    // The patient answers before the provider has confirmed the practice's message.
    clockAt('2026-11-10T10:01:00.000Z');
    recordInbound(t.db, sms(PHONE, { body: 'Can it be Saturday?' }));
    clockAt('2026-11-10T10:02:00.000Z');
    expect(setDelivery(t.db, pending.id, 'sent', 'prov-n1')).toBe(true);
    const c = getConversation(t.db, id)!;
    expect(c.last_outbound_at).toBe('2026-11-10T10:00:00.000Z');
    expect(Date.parse(c.last_inbound_at!)).toBeGreaterThan(Date.parse(c.last_outbound_at!));
    // So the gate honours a reply to it.
    expect(effectiveKind('reply', c, new Date('2026-11-10T10:03:00.000Z'))).toBe('reply');
  });

  it('a reply that failed after it was sent does not make the next reply proactive', () => {
    const t = fresh();
    clockAt('2026-11-10T09:00:00.000Z');
    const id = recordInbound(t.db, sms()).conversation.id;
    const lastOut = () => getConversation(t.db, id)!.last_outbound_at;
    // A reply the provider took, then reported undeliverable.
    clockAt('2026-11-10T09:05:00.000Z');
    const lost = recordOutbound(t.db, id, { body: 'Friday works.', author: { kind: 'assistant' }, delivery: 'pending' });
    expect(setDelivery(t.db, lost.id, 'sent', 'prov-n4a')).toBe(true);
    expect(lastOut()).toBe('2026-11-10T09:05:00.000Z');
    clockAt('2026-11-10T09:06:00.000Z');
    expect(setDelivery(t.db, lost.id, 'failed')).toBe(true);
    expect(lastOut()).toBeNull();
    expect(effectiveKind('reply', getConversation(t.db, id)!, new Date('2026-11-10T09:10:00.000Z'))).toBe('reply');

    // With an earlier message that did arrive, it goes back to that one; failed and blocked ones never count.
    clockAt('2026-11-10T10:00:00.000Z');
    recordOutbound(t.db, id, { body: 'Reminder', author: SYSTEM, delivery: 'sent' });
    clockAt('2026-11-10T10:30:00.000Z');
    recordInbound(t.db, sms(PHONE, { body: 'Thanks, one more question' }));
    clockAt('2026-11-10T10:31:00.000Z');
    recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'blocked' });
    const second = recordOutbound(t.db, id, { body: 'Yes, we take that plan.', author: { kind: 'assistant' }, delivery: 'pending' });
    expect(setDelivery(t.db, second.id, 'sent', 'prov-n4b')).toBe(true);
    expect(setDelivery(t.db, second.id, 'failed')).toBe(true);
    expect(lastOut()).toBe('2026-11-10T10:00:00.000Z');
    expect(effectiveKind('reply', getConversation(t.db, id)!, new Date('2026-11-10T10:35:00.000Z'))).toBe('reply');
  });

  it('recording a provider id an inbound message holds is invalid_input and writes nothing', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms(PHONE, { provider_message_id: 'sms_in_n2' })).conversation.id;
    const before = { conv: getConversation(t.db, id), messages: count(t, 'conversation_messages'), events: count(t, 'conversation_events') };
    expect(codeOf(() => recordOutbound(t.db, id, { body: 'x', author: SYSTEM, delivery: 'sent', provider_message_id: 'sms_in_n2' }))).toBe('invalid_input');
    expect(count(t, 'conversation_messages')).toBe(before.messages);
    expect(count(t, 'conversation_events')).toBe(before.events);
    expect(getConversation(t.db, id)).toEqual(before.conv);
    // Another thread's inbound id is no clash.
    const other = recordInbound(t.db, sms(OTHER_PHONE)).conversation.id;
    expect(recordOutbound(t.db, other, { body: 'x', author: SYSTEM, delivery: 'sent', provider_message_id: 'sms_in_n2' }).provider_message_id).toBe('sms_in_n2');
  });

  it('recording a provider id the conversation already holds returns that message and writes nothing', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    clockAt('2026-11-10T10:00:00.000Z');
    const first = recordOutbound(t.db, id, { body: 'echo', author: { kind: 'business_phone' }, delivery: 'sent', provider_message_id: 'wamid.X' });
    const before = { conv: getConversation(t.db, id), messages: count(t, 'conversation_messages'), events: count(t, 'conversation_events') };

    clockAt('2026-11-10T11:00:00.000Z');
    let again: ReturnType<typeof recordOutbound> | undefined;
    expect(codeOf(() => (again = recordOutbound(t.db, id, { body: 'echo', author: { kind: 'business_phone' }, delivery: 'sent', provider_message_id: 'wamid.X' })))).toBeUndefined();
    expect(again).toEqual(first);
    expect(count(t, 'conversation_messages')).toBe(before.messages);
    expect(count(t, 'conversation_events')).toBe(before.events);
    expect(getConversation(t.db, id)).toEqual(before.conv);

    // the same id on another thread is another message
    const other = recordInbound(t.db, sms(OTHER_PHONE)).conversation.id;
    const there = recordOutbound(t.db, other, { body: 'echo', author: SYSTEM, delivery: 'sent', provider_message_id: 'wamid.X' });
    expect(there.id).not.toBe(first.id);
  });
});

describe('notes and drafts', () => {
  it('notes and drafts are not patient activity, and a draft settles once', () => {
    const t = fresh();
    const staff = seedAgent(t.db);
    const by: Actor = { kind: 'staff', id: staff.id };
    clockAt('2026-11-10T10:00:00.000Z');
    const id = recordInbound(t.db, sms()).conversation.id;
    clockAt('2026-11-10T10:30:00.000Z');
    recordOutbound(t.db, id, { body: 'hi', author: by, delivery: 'sent' });
    const before = getConversation(t.db, id)!;
    expect(before).toMatchObject({ last_inbound_at: '2026-11-10T10:00:00.000Z', last_outbound_at: '2026-11-10T10:30:00.000Z' });

    clockAt('2026-11-10T11:00:00.000Z');
    const note = addNote(t.db, id, 'internal', by);
    const draft = addDraft(t.db, id, 'suggested reply', { kind: 'assistant' });
    expect(note).toMatchObject({ kind: 'note', direction: 'internal', author_kind: 'staff', author_id: staff.id, delivery: null, draft_state: null });
    expect(draft).toMatchObject({ kind: 'draft', direction: 'internal', author_kind: 'assistant', author_id: null, draft_state: 'pending' });
    const after = getConversation(t.db, id)!;
    expect(after.last_inbound_at).toBe(before.last_inbound_at);
    expect(after.last_outbound_at).toBe(before.last_outbound_at);
    expect(after.last_activity_at).toBe('2026-11-10T11:00:00.000Z');

    clockAt('2026-11-10T11:10:00.000Z');
    settleDraft(t.db, draft.id, 'sent', by);
    expect(listMessages(t.db, id).find((m) => m.id === draft.id)).toMatchObject({ draft_state: 'sent', updated_at: '2026-11-10T11:10:00.000Z' });
    expect(codeOf(() => settleDraft(t.db, draft.id, 'discarded', by))).toBe('already_settled');
    expect(listMessages(t.db, id).find((m) => m.id === draft.id)?.draft_state).toBe('sent');
    expect(codeOf(() => settleDraft(t.db, 9999, 'sent', by))).toBe('not_found');
    expect(codeOf(() => settleDraft(t.db, note.id, 'sent', by))).toBe('not_found');
    expect(getConversation(t.db, id)?.last_activity_at).toBe('2026-11-10T11:00:00.000Z');

    // a pending draft is an approval promise (FD-23): it starts with the draft and ends when the draft is settled
    expect(events(t, id).slice(-5)).toEqual([
      { type: 'note', actor_kind: 'staff', actor_id: staff.id, detail: { message_id: note.id } },
      { type: 'draft', actor_kind: 'assistant', actor_id: null, detail: { message_id: draft.id } },
      { type: 'promise', actor_kind: 'system', actor_id: null, detail: { kind: 'approval', due_at: expect.any(String) as string } },
      { type: 'draft_settled', actor_kind: 'staff', actor_id: staff.id, detail: { message_id: draft.id, state: 'sent' } },
      { type: 'promise', actor_kind: 'system', actor_id: null, detail: { kind: null } },
    ]);
  });

  it('a patient cannot author a note or a draft', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    expect(() => addNote(t.db, id, 'x', { kind: 'patient' })).toThrow(/CHECK constraint/);
    expect(() => addDraft(t.db, id, 'x', { kind: 'business_phone' })).toThrow(/CHECK constraint/);
    expect(listMessages(t.db, id)).toHaveLength(1);
  });
});

describe('listing', () => {
  it('lists messages oldest first, in pages that walk back from a message id', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms(PHONE, { body: 'm1' })).conversation.id;
    for (let i = 2; i <= 5; i++) recordInbound(t.db, sms(PHONE, { body: `m${i}` }));
    expect(listMessages(t.db, id).map((m) => m.body)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    const last = listMessages(t.db, id, { limit: 2 });
    expect(last.map((m) => m.body)).toEqual(['m4', 'm5']);
    const older = listMessages(t.db, id, { before: last[0]!.id, limit: 2 });
    expect(older.map((m) => m.body)).toEqual(['m2', 'm3']);
    expect(listMessages(t.db, id, { before: older[0]!.id, limit: 10 }).map((m) => m.body)).toEqual(['m1']);
    expect(getConversation(t.db, 999)).toBeNull();
  });
});

describe('labels on conversations', () => {
  it('adds a label once and removes it, each only when it changes something', () => {
    const t = fresh();
    createLabel(t.db, { key: 'vip', name: 'VIP', color: '#aa0000' });
    const id = recordInbound(t.db, sms()).conversation.id;
    const n = events(t, id).length;
    addLabel(t.db, id, 'vip', SYSTEM);
    addLabel(t.db, id, 'vip', SYSTEM);
    expect(count(t, 'conversation_labels')).toBe(1);
    removeLabel(t.db, id, 'vip', SYSTEM);
    removeLabel(t.db, id, 'vip', SYSTEM);
    expect(count(t, 'conversation_labels')).toBe(0);
    expect(events(t, id).slice(n).map((e) => e.type)).toEqual(['label_added', 'label_removed']);
    expect(codeOf(() => addLabel(t.db, id, 'nope', SYSTEM))).toBe('unknown_label');
    expect(codeOf(() => removeLabel(t.db, id, 'nope', SYSTEM))).toBe('unknown_label');
  });
});

describe('the clock', () => {
  it('times come from the clock', () => {
    const t = fresh();
    clockAt('2026-11-10T10:00:00.000Z');
    setDemoOffsetMs(2 * DAY);
    const r = recordInbound(t.db, sms());
    const practice = '2026-11-12T10:00:00.000Z';
    expect(r.conversation).toMatchObject({ created_at: practice, updated_at: practice, last_activity_at: practice, last_inbound_at: practice });
    expect(r.message).toMatchObject({ created_at: practice, updated_at: practice });
    expect(listEvents(t.db, r.conversation.id)[0]?.at).toBe(practice);

    const item = openOperationsItem(t.db, { ops_type: 'huddle', title: 'Morning huddle', payload: {} }, SYSTEM).conversation;
    expect(item).toMatchObject({ created_at: practice, last_activity_at: practice });
    const e = addEvent(t.db, item.id, 'custom', {}, SYSTEM);
    expect(e.at).toBe(practice);
    setDemoOffsetMs(3 * DAY);
    expect(updateConversation(t.db, item.id, { priority: 'low' }, SYSTEM).updated_at).toBe('2026-11-13T10:00:00.000Z');
  });
});

describe('openPatientConversation', () => {
  it('opens a patient thread once, with its created event, and returns the existing one unchanged', () => {
    const t = fresh();
    clockAt('2026-11-10T10:00:00.000Z');
    const by: Actor = { kind: 'workflow', key: 'recall' };
    const a = openPatientConversation(t.db, { channel: 'sms', address: PHONE, patient_id: 'pat_00042' }, by);
    expect(a.created).toBe(true);
    expect(a.conversation).toMatchObject({
      kind: 'patient',
      channel: 'sms',
      address: PHONE,
      status: 'open',
      patient_id: 'pat_00042',
      identity: 'unverified',
      last_inbound_at: null,
      last_outbound_at: null,
      last_activity_at: '2026-11-10T10:00:00.000Z',
    });
    expect(count(t, 'conversation_messages')).toBe(0);
    // With a patient, the link is an event too, in the same transaction (FD-16 n3).
    expect(events(t, a.conversation.id)).toEqual([
      { type: 'created', actor_kind: 'workflow', actor_id: null, detail: { workflow: 'recall' } },
      { type: 'identified', actor_kind: 'workflow', actor_id: null, detail: { patient_id: 'pat_00042', identity: 'unverified', workflow: 'recall' } },
    ]);
    expect(getConversation(t.db, a.conversation.id)).toEqual(a.conversation);

    // without a patient the identity is unknown; the actor can be staff
    const staff = seedAgent(t.db);
    const b = openPatientConversation(t.db, { channel: 'whatsapp', address: PHONE }, { kind: 'staff', id: staff.id });
    expect(b.conversation).toMatchObject({ patient_id: null, identity: 'unknown', status: 'open' });
    expect(events(t, b.conversation.id)).toEqual([{ type: 'created', actor_kind: 'staff', actor_id: staff.id, detail: {} }]);

    // an existing thread comes back untouched: no write, and no link to the patient that was asked for
    updateConversation(t.db, a.conversation.id, { status: 'resolved' }, SYSTEM);
    const before = { conv: getConversation(t.db, a.conversation.id), conversations: count(t, 'conversations'), events: count(t, 'conversation_events') };
    clockAt('2026-11-10T12:00:00.000Z');
    const again = openPatientConversation(t.db, { channel: 'sms', address: PHONE, patient_id: 'pat_00099' }, SYSTEM);
    expect(again.created).toBe(false);
    expect(again.conversation).toEqual(before.conv);
    expect(again.conversation.patient_id).toBe('pat_00042');
    expect(again.conversation.status).toBe('resolved');
    expect(count(t, 'conversations')).toBe(before.conversations);
    expect(count(t, 'conversation_events')).toBe(before.events);

    // a thread that started with an inbound message is found too
    const inbound = recordInbound(t.db, sms(OTHER_PHONE)).conversation;
    const found = openPatientConversation(t.db, { channel: 'sms', address: OTHER_PHONE, patient_id: 'pat_00007' }, SYSTEM);
    expect(found).toEqual({ conversation: inbound, created: false });
  });

  it('refuses a patient id the event detail would refuse, and writes nothing', () => {
    const t = fresh();
    for (const patientId of ['Wren Halloway', '6025550142', 'pat_6025550142', '602-555-0142', 'x'.repeat(65), 'pat/1']) {
      expect(codeOf(() => openPatientConversation(t.db, { channel: 'sms', address: PHONE, patient_id: patientId }, SYSTEM)), patientId).toBe('invalid_input');
    }
    expect(count(t, 'conversations')).toBe(0);
    expect(count(t, 'conversation_events')).toBe(0);
    // An id the detail takes opens the thread with the link.
    const ok = openPatientConversation(t.db, { channel: 'sms', address: PHONE, patient_id: 'pat_w004' }, SYSTEM);
    expect(events(t, ok.conversation.id).map((e) => e.type)).toEqual(['created', 'identified']);
    // The thread now exists, and an existing thread returns before any write: the id is refused all the same.
    const before = count(t, 'conversation_events');
    expect(codeOf(() => openPatientConversation(t.db, { channel: 'sms', address: PHONE, patient_id: '6025550142' }, SYSTEM))).toBe('invalid_input');
    expect(count(t, 'conversation_events')).toBe(before);
  });

  it('refuses an address the channel would change, and writes nothing', () => {
    const t = fresh();
    const bad = (channel: 'sms' | 'email' | 'webchat', address: string) =>
      codeOf(() => openPatientConversation(t.db, { channel, address }, SYSTEM));
    expect(bad('sms', '6025550142')).toBe('invalid_address');
    expect(bad('email', 'Jane@Example.com')).toBe('invalid_address');
    expect(bad('webchat', '')).toBe('invalid_address');
    expect(count(t, 'conversations')).toBe(0);
    expect(count(t, 'conversation_events')).toBe(0);
  });
});

describe('assistantActive', () => {
  const base: ConversationRow = {
    id: 1,
    kind: 'patient',
    channel: 'sms',
    address: PHONE,
    patient_id: null,
    identity: 'unknown',
    ops_type: null,
    ops_ref: null,
    title: null,
    payload: {},
    status: 'open',
    snoozed_until: null,
    priority: 'normal',
    team_id: null,
    assignee_id: null,
    assistant: 'on',
    assistant_paused_until: null,
    promise_kind: null,
    promise_due_at: null,
    promise_breached_at: null,
    last_inbound_at: null,
    last_outbound_at: null,
    last_activity_at: '2026-11-10T10:00:00.000Z',
    created_at: '2026-11-10T10:00:00.000Z',
    updated_at: '2026-11-10T10:00:00.000Z',
  };
  const NOW = '2026-11-10T12:00:00.000Z';
  const active = (assistant: ConversationRow['assistant'], until: string | null) =>
    assistantActive({ ...base, assistant, assistant_paused_until: until }, NOW);

  it('is on, or paused with a time that has come, and nothing else', () => {
    expect(active('on', null)).toBe(true);
    expect(active('paused', '2026-11-10T11:59:59.999Z')).toBe(true); // past
    expect(active('paused', NOW)).toBe(true); // at
    expect(active('paused', '2026-11-10T12:00:00.001Z')).toBe(false); // future
    expect(active('paused', null)).toBe(false); // paused with no end
    expect(active('off', null)).toBe(false);
    expect(active('off', '2026-11-10T11:00:00.000Z')).toBe(false); // off stays off
  });
});

describe('Actor', () => {
  it('is the ConversationActor the contracts barrel exports', () => {
    expectTypeOf<Actor>().toEqualTypeOf<ConversationActor>();
    expectTypeOf<ConversationActor['kind']>().toEqualTypeOf<'staff' | 'break_glass' | 'assistant' | 'workflow' | 'system' | 'patient' | 'business_phone'>();
    expectTypeOf<{ kind: 'workflow'; key: string }>().toExtend<ConversationActor>();
  });
});

describe('until-times', () => {
  it('an until-time that no state uses is refused, and nothing is written', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    const before = getConversation(t.db, id);
    const n = events(t, id).length;
    const until = '2026-11-10T20:00:00.000Z';
    expect(codeOf(() => updateConversation(t.db, id, { assistant_paused_until: until }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => updateConversation(t.db, id, { assistant: 'on', assistant_paused_until: until }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => updateConversation(t.db, id, { assistant: 'off', assistant_paused_until: until }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => updateConversation(t.db, id, { snoozed_until: until }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => updateConversation(t.db, id, { status: 'resolved', snoozed_until: until }, SYSTEM))).toBe('invalid_input');
    expect(codeOf(() => updateConversation(t.db, id, { priority: 'urgent', snoozed_until: until }, SYSTEM))).toBe('invalid_input');
    expect(getConversation(t.db, id)).toEqual(before);
    expect(events(t, id)).toHaveLength(n);
  });

  it('an until-time with its state is kept, and a null clears it', () => {
    const t = fresh();
    const id = recordInbound(t.db, sms()).conversation.id;
    const until = '2026-11-10T20:00:00.000Z';
    expect(updateConversation(t.db, id, { assistant: 'paused', assistant_paused_until: until }, SYSTEM)).toMatchObject({ assistant: 'paused', assistant_paused_until: until });
    // already paused: a new end time alone is a change of the pause
    expect(updateConversation(t.db, id, { assistant_paused_until: '2026-11-10T22:00:00.000Z' }, SYSTEM).assistant_paused_until).toBe('2026-11-10T22:00:00.000Z');
    expect(updateConversation(t.db, id, { assistant: 'on', assistant_paused_until: null }, SYSTEM)).toMatchObject({ assistant: 'on', assistant_paused_until: null });
    expect(updateConversation(t.db, id, { status: 'snoozed', snoozed_until: until }, SYSTEM)).toMatchObject({ status: 'snoozed', snoozed_until: until });
    expect(updateConversation(t.db, id, { snoozed_until: '2026-11-11T09:00:00.000Z' }, SYSTEM).snoozed_until).toBe('2026-11-11T09:00:00.000Z');
    expect(updateConversation(t.db, id, { status: 'open', snoozed_until: null }, SYSTEM)).toMatchObject({ status: 'open', snoozed_until: null });
  });
});
