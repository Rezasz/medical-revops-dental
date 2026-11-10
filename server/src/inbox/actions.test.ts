import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, makeDeps, seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { ChannelError, type ChannelProvider } from '../channels/types.js';
import { PRACTICE_TIME_ZONE, type Channel, type GateDecision, type PracticeProfile } from '../contracts.js';
import {
  addDraft,
  getConversation,
  getMessage,
  listEvents,
  listMessages,
  openOperationsItem,
  openPatientConversation,
  recordInbound,
  updateConversation,
} from '../conversations/core.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { applyFull } from '../crm/store.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import {
  addStaffNote,
  approveDraft,
  assignConversation,
  changeLabels,
  discardDraft,
  InboxError,
  linkPatient,
  sendReply,
  setAssistant,
  setPriority,
  setStatus,
  setTeam,
  staffLinkTier,
  type InboxActor,
} from './actions.js';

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

const PHONE = '+16025550142';
const WA_PHONE = '+14805550143';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

/** Pins the practice clock to a wall time in Phoenix on 2026-11-10 (a Tuesday); call again to move it. */
function at(time: string): Date {
  const d = zonedInstant('2026-11-10', time, PRACTICE_TIME_ZONE);
  setClockForTests(() => d.getTime());
  return d;
}

interface Sent {
  channel: Channel;
  to: string;
  body: string;
  subject: string | null;
}

/** The send gate's provider, faked: it records what it was asked to send and answers after a moment. */
function fakeProvider(channel: Channel, sent: Sent[], fail?: () => boolean): ChannelProvider {
  return {
    channel,
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ channel, to, body: content.body, subject: content.subject ?? null });
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (fail?.()) throw new ChannelError('unavailable');
      return { provider_message_id: `prov_${sent.length}` };
    },
  };
}

function setup() {
  tmp = tmpDb();
  const db = tmp.db;
  savePracticeProfile(db, profile);
  at('09:00');
  const sent: Sent[] = [];
  const failing = { on: false };
  const { deps } = makeDeps({ log: captureLogger().log }, tmp);
  deps.channels = {
    forChannel: (c) => (c === 'sms' || c === 'whatsapp' ? fakeProvider(c, sent, () => failing.on) : null),
    reload: () => {},
    webhookSecret: () => null,
  };
  const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Tester' });
  const brio = seedAgent(db, { first_name: 'Brio', last_name: 'Tester' });
  const gone = seedAgent(db, { first_name: 'Gone', last_name: 'Tester', active: false });
  return { deps, db, sent, failing, quill, brio, gone, QUILL: { kind: 'staff', id: quill.id } as InboxActor, OWNER: { kind: 'break_glass' } as InboxActor };
}

let seq = 0;
const patientWrites = (db: TmpDb['db'], address = PHONE, channel: 'sms' | 'whatsapp' = 'sms') =>
  recordInbound(db, { channel, address, body: 'Can I move my cleaning?', provider_message_id: `a-${(seq += 1)}` }).conversation;

const eventTypes = (db: TmpDb['db'], id: number) => listEvents(db, id).map((e) => e.type);
/** The events a staff action wrote, without the promise events the core derives from them. */
const actionEvents = (db: TmpDb['db'], id: number) => listEvents(db, id).filter((e) => e.type !== 'promise');
const outcome = (d: GateDecision) => d.outcome;

describe('staff actions on a conversation', () => {
  it('a staff reply goes through the gate, is authored by the caller and satisfies the promise', async () => {
    const { deps, db, sent, failing, quill, QUILL, OWNER } = setup();
    const c = patientWrites(db);
    updateConversation(db, c.id, { assistant: 'off' }, QUILL);
    expect(getConversation(db, c.id)?.promise_kind).toBe('first_reply');

    at('09:05');
    const r = await sendReply(deps, c.id, QUILL, { body: 'Friday at 9 is open.', client_ref: 'reply-1' });
    expect(outcome(r.decision)).toBe('sent');
    expect(sent).toEqual([{ channel: 'sms', to: PHONE, body: 'Friday at 9 is open.', subject: null }]);
    const msg = r.decision.message!;
    expect(msg).toMatchObject({ direction: 'out', author_kind: 'staff', author_id: quill.id, delivery: 'sent', body: 'Friday at 9 is open.', conversation_id: c.id });
    expect(r.entry).toMatchObject({
      id: `m:${msg.id}`,
      type: 'message',
      direction: 'out',
      delivery: 'sent',
      body: 'Friday at 9 is open.',
      author: { kind: 'staff', id: quill.id, name: 'Quill Tester' },
    });
    // the first reply is answered: the promise moves on
    expect(getConversation(db, c.id)).toMatchObject({ promise_kind: 'resolution', last_outbound_at: msg.created_at });

    // the owner (break-glass) never writes to a patient: the gate refuses the send, and nothing is sent or written
    at('09:06');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'Thanks', provider_message_id: 'a-owner' });
    at('09:07');
    const messagesBefore = listMessages(db, c.id).length;
    const owner = await sendReply(deps, c.id, OWNER, { body: 'You are welcome.', client_ref: 'reply-2' }).then(
      () => 'sent',
      (e: unknown) => (e instanceof InboxError ? e.code : 'other'),
    );
    expect(owner).toBe('invalid_input');
    expect(sent).toHaveLength(1);
    expect(listMessages(db, c.id)).toHaveLength(messagesBefore);
    expect(db.prepare("SELECT COUNT(*) FROM send_log WHERE author_kind = 'break_glass'").pluck().get()).toBe(0);
    // a failed send is told as it is, with the message in the thread as failed
    at('09:08');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'One more thing', provider_message_id: 'a-owner-2' });
    at('09:09');
    failing.on = true;
    const f = await sendReply(deps, c.id, QUILL, { body: 'Of course.', client_ref: 'reply-3' });
    expect(f.decision).toMatchObject({ outcome: 'failed', error: 'unavailable' });
    expect(f.entry).toMatchObject({ delivery: 'failed', body: 'Of course.' });
  });

  it('a blocked reply returns the gate\'s reason and sends nothing', async () => {
    const { deps, db, sent, QUILL } = setup();
    // fictional data never reaches a WhatsApp number that is not on the demo allowlist
    const c = patientWrites(db, WA_PHONE, 'whatsapp');
    updateConversation(db, c.id, { assistant: 'off' }, QUILL);
    at('09:05');
    const r = await sendReply(deps, c.id, QUILL, { body: 'Friday at 9 is open.', client_ref: 'reply-blocked' });
    expect(r.decision).toMatchObject({ outcome: 'blocked', reason: 'not_allowlisted', next_window_at: null });
    expect(sent).toEqual([]);
    // the thread shows the attempt, marked blocked, and the patient is still waiting
    expect(r.entry).toMatchObject({ type: 'message', direction: 'out', delivery: 'blocked', author: { kind: 'staff', name: 'Quill Tester' } });
    expect(getConversation(db, c.id)).toMatchObject({ promise_kind: 'first_reply', last_outbound_at: null });

    // an operations item has no patient to write to: blocked too, and nothing is written to its thread
    const ops = openOperationsItem(db, { ops_type: 'exception', title: 'Sync failed', payload: {} }, { kind: 'system' }).conversation;
    const o = await sendReply(deps, ops.id, QUILL, { body: 'Hello', client_ref: 'reply-ops' });
    expect(o.decision).toMatchObject({ outcome: 'blocked', reason: 'invalid_address', message: null });
    expect(o.entry).toBeNull();
    expect(sent).toEqual([]);
  });

  it('a repeated client_ref sends once', async () => {
    const { deps, db, sent, QUILL } = setup();
    const c = patientWrites(db);
    at('09:05');
    // two taps at once, then a retry afterwards: one send, one message, the same answer each time
    const [a, b] = await Promise.all([
      sendReply(deps, c.id, QUILL, { body: 'Friday at 9 is open.', client_ref: 'tap-1' }),
      sendReply(deps, c.id, QUILL, { body: 'Friday at 9 is open.', client_ref: 'tap-1' }),
    ]);
    const later = await sendReply(deps, c.id, QUILL, { body: 'Friday at 9 is open.', client_ref: 'tap-1' });
    expect(sent).toHaveLength(1);
    expect(listMessages(db, c.id).filter((m) => m.direction === 'out')).toHaveLength(1);
    expect(outcome(a.decision)).toBe('sent');
    expect(b.decision.message?.id).toBe(a.decision.message?.id);
    expect(later.decision.message?.id).toBe(a.decision.message?.id);
    expect(later.entry?.id).toBe(a.entry?.id);

    // a key used on another conversation is the caller's mistake, never that conversation's answer
    const other = patientWrites(db, '+14805550199');
    await expect(sendReply(deps, other.id, QUILL, { body: 'Hi', client_ref: 'tap-1' })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(sent).toHaveLength(1);
    // a missing conversation
    await expect(sendReply(deps, 99999, QUILL, { body: 'Hi', client_ref: 'tap-2' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a note never reaches the provider', async () => {
    const { deps, db, sent, quill, QUILL } = setup();
    const c = patientWrites(db);
    at('09:05');
    const entry = addStaffNote(db, c.id, QUILL, 'Patient prefers mornings. Call the office before offering Friday.');
    expect(entry).toMatchObject({ type: 'note', direction: 'internal', body: 'Patient prefers mornings. Call the office before offering Friday.', author: { kind: 'staff', id: quill.id, name: 'Quill Tester' } });
    expect(sent).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(0);
    const stored = getMessage(db, Number(entry.id.slice(2)));
    expect(stored).toMatchObject({ kind: 'note', direction: 'internal', delivery: null, author_kind: 'staff', author_id: quill.id });
    // nothing a patient could have been shown: no outbound message and no outbound time
    expect(getConversation(db, c.id)?.last_outbound_at).toBeNull();
    expect(listMessages(db, c.id).filter((m) => m.direction === 'out')).toEqual([]);
    // the limits: 1 to 4000 characters
    expect(() => addStaffNote(db, c.id, QUILL, '')).toThrow(InboxError);
    expect(() => addStaffNote(db, c.id, QUILL, '   ')).toThrow(InboxError);
    expect(() => addStaffNote(db, c.id, QUILL, 'x'.repeat(4001))).toThrow(InboxError);
    expect(addStaffNote(db, c.id, QUILL, 'x'.repeat(4000)).type).toBe('note');
    expect(() => addStaffNote(db, 99999, QUILL, 'x')).toThrow(InboxError);
    void deps;
  });

  it('approving a draft sends the edited body once, and a second settle is refused', async () => {
    const { deps, db, sent, quill, QUILL } = setup();
    const c = patientWrites(db);
    const draft = addDraft(db, c.id, 'Friday at 9?', { kind: 'assistant' });
    at('09:05');

    const r = await approveDraft(deps, c.id, draft.id, QUILL, { body: 'Friday at 9:30 works for us.', client_ref: 'approve-1' });
    expect(outcome(r.decision)).toBe('sent');
    expect(sent).toEqual([{ channel: 'sms', to: PHONE, body: 'Friday at 9:30 works for us.', subject: null }]);
    expect(r.decision.message).toMatchObject({ author_kind: 'staff', author_id: quill.id, body: 'Friday at 9:30 works for us.' });
    expect(getMessage(db, draft.id)).toMatchObject({ draft_state: 'sent', body: 'Friday at 9?' }); // the draft stays as written
    expect(eventTypes(db, c.id)).toContain('draft_settled');

    // a second settle, by any road, is refused and sends nothing
    await expect(approveDraft(deps, c.id, draft.id, QUILL, { client_ref: 'approve-2' })).rejects.toMatchObject({ code: 'draft_settled' });
    expect(() => discardDraft(db, c.id, draft.id, QUILL)).toThrow(expect.objectContaining({ code: 'draft_settled' }));
    expect(sent).toHaveLength(1);

    // without an edit the draft's own words go
    const plain = addDraft(db, c.id, 'See you Friday.', { kind: 'assistant' });
    at('09:06');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'Great', provider_message_id: 'a-plain' });
    at('09:07');
    expect(outcome((await approveDraft(deps, c.id, plain.id, QUILL, { client_ref: 'approve-3' })).decision)).toBe('sent');
    expect(sent.at(-1)?.body).toBe('See you Friday.');

    // two approvals at once send once
    const race = addDraft(db, c.id, 'Race.', { kind: 'assistant' });
    at('09:08');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'And?', provider_message_id: 'a-race' });
    at('09:09');
    const results = await Promise.allSettled([
      approveDraft(deps, c.id, race.id, QUILL, { client_ref: 'race-a' }),
      approveDraft(deps, c.id, race.id, QUILL, { client_ref: 'race-b' }),
    ]);
    expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(sent.filter((s) => s.body === 'Race.')).toHaveLength(1);
    expect(getMessage(db, race.id)?.draft_state).toBe('sent');

    // a draft that is not this conversation's, or not a draft at all, is not found
    const other = patientWrites(db, '+14805550199');
    const foreign = addDraft(db, other.id, 'Not yours.', { kind: 'assistant' });
    await expect(approveDraft(deps, c.id, foreign.id, QUILL, { client_ref: 'approve-4' })).rejects.toMatchObject({ code: 'not_found' });
    expect(() => discardDraft(db, c.id, foreign.id, QUILL)).toThrow(expect.objectContaining({ code: 'not_found' }));
    const inboundId = listMessages(db, c.id).find((m) => m.direction === 'in')!.id;
    await expect(approveDraft(deps, c.id, inboundId, QUILL, { client_ref: 'approve-5' })).rejects.toMatchObject({ code: 'not_found' });
    expect(getMessage(db, foreign.id)?.draft_state).toBe('pending');
  });

  it('a draft the gate refuses or the provider fails stays pending, and a discard settles it', async () => {
    const { deps, db, sent, failing, QUILL } = setup();
    const wa = patientWrites(db, WA_PHONE, 'whatsapp');
    const blockedDraft = addDraft(db, wa.id, 'Blocked draft.', { kind: 'assistant' });
    at('09:05');
    const blocked = await approveDraft(deps, wa.id, blockedDraft.id, QUILL, { client_ref: 'approve-b' });
    expect(blocked.decision).toMatchObject({ outcome: 'blocked', reason: 'not_allowlisted' });
    expect(sent).toEqual([]);
    expect(getMessage(db, blockedDraft.id)?.draft_state).toBe('pending');

    const c = patientWrites(db);
    const draft = addDraft(db, c.id, 'Failing draft.', { kind: 'assistant' });
    failing.on = true;
    const failed = await approveDraft(deps, c.id, draft.id, QUILL, { client_ref: 'approve-f' });
    expect(failed.decision).toMatchObject({ outcome: 'failed', error: 'unavailable' });
    expect(getMessage(db, draft.id)?.draft_state).toBe('pending');
    failing.on = false;
    const retried = await approveDraft(deps, c.id, draft.id, QUILL, { client_ref: 'approve-f2' });
    expect(outcome(retried.decision)).toBe('sent');
    expect(getMessage(db, draft.id)?.draft_state).toBe('sent');

    discardDraft(db, wa.id, blockedDraft.id, QUILL);
    expect(getMessage(db, blockedDraft.id)?.draft_state).toBe('discarded');
    expect(listEvents(db, wa.id).find((e) => e.type === 'draft_settled')?.detail).toEqual({ message_id: blockedDraft.id, state: 'discarded' });
  });

  it('approving a draft with a client_ref a reply already used is refused, sends nothing and leaves the draft pending', async () => {
    const { deps, db, sent, QUILL } = setup();
    const c = patientWrites(db);
    at('09:05');
    expect(outcome((await sendReply(deps, c.id, QUILL, { body: 'Reply words.', client_ref: 'shared-1' })).decision)).toBe('sent');
    const draft = addDraft(db, c.id, 'Draft words.', { kind: 'assistant' });

    await expect(approveDraft(deps, c.id, draft.id, QUILL, { client_ref: 'shared-1' })).rejects.toMatchObject({ code: 'invalid_input', field: 'client_ref' });
    expect(sent.map((s) => s.body)).toEqual(['Reply words.']);
    expect(getMessage(db, draft.id)?.draft_state).toBe('pending');
    expect(eventTypes(db, c.id)).not.toContain('draft_settled');

    // with a key of its own the draft still goes
    expect(outcome((await approveDraft(deps, c.id, draft.id, QUILL, { client_ref: 'own-1' })).decision)).toBe('sent');
    expect(sent.map((s) => s.body)).toEqual(['Reply words.', 'Draft words.']);
    expect(getMessage(db, draft.id)?.draft_state).toBe('sent');
  });

  it('two drafts approved with one client_ref: the second is refused and stays pending', async () => {
    const { deps, db, sent, QUILL } = setup();
    const c = patientWrites(db);
    const first = addDraft(db, c.id, 'First draft.', { kind: 'assistant' });
    const second = addDraft(db, c.id, 'Second draft.', { kind: 'assistant' });
    at('09:05');
    expect(outcome((await approveDraft(deps, c.id, first.id, QUILL, { client_ref: 'one-key' })).decision)).toBe('sent');

    await expect(approveDraft(deps, c.id, second.id, QUILL, { client_ref: 'one-key' })).rejects.toMatchObject({ code: 'invalid_input', field: 'client_ref' });
    expect(sent.map((s) => s.body)).toEqual(['First draft.']);
    expect(getMessage(db, first.id)?.draft_state).toBe('sent');
    expect(getMessage(db, second.id)?.draft_state).toBe('pending');
  });

  it('resolving with a pending draft is refused', () => {
    const { db, QUILL } = setup();
    const c = patientWrites(db);
    const draft = addDraft(db, c.id, 'Pending words.', { kind: 'assistant' });
    expect(() => setStatus(db, c.id, QUILL, { status: 'resolved' })).toThrow(expect.objectContaining({ code: 'pending_draft' }));
    expect(getConversation(db, c.id)?.status).toBe('open');
    expect(eventTypes(db, c.id)).not.toContain('status');
    discardDraft(db, c.id, draft.id, QUILL);
    const item = setStatus(db, c.id, QUILL, { status: 'resolved' });
    expect(item.status).toBe('resolved');
    expect(getConversation(db, c.id)?.status).toBe('resolved');
  });

  it('assign, team, labels, priority, snooze and the assistant switch each write one event', () => {
    const { db, quill, brio, gone, QUILL } = setup();
    createTeam(db, { key: 'front_desk', name: 'Front desk' });
    createLabel(db, { key: 'new_patient', name: 'New patient', color: 'blue' });
    createLabel(db, { key: 'billing', name: 'Billing', color: 'amber' });
    const c = patientWrites(db);
    const events = () => actionEvents(db, c.id);
    const base = events().length;
    const lastEvent = () => events().at(-1)!;

    expect(assignConversation(db, c.id, QUILL, brio.id).assignee).toEqual({ id: brio.id, name: 'Brio Tester' });
    expect(events()).toHaveLength(base + 1);
    expect(lastEvent()).toMatchObject({ type: 'assignee', actor_kind: 'staff', actor_id: quill.id, detail: { from: null, to: brio.id } });
    assignConversation(db, c.id, QUILL, brio.id); // no change, no event
    expect(events()).toHaveLength(base + 1);
    expect(assignConversation(db, c.id, QUILL, null).assignee).toBeNull();
    expect(events()).toHaveLength(base + 2);

    expect(setTeam(db, c.id, QUILL, 'front_desk').team).toEqual({ key: 'front_desk', name: 'Front desk' });
    expect(lastEvent()).toMatchObject({ type: 'team', detail: { from: null, to: 'front_desk' } });
    expect(events()).toHaveLength(base + 3);
    expect(setTeam(db, c.id, QUILL, null).team).toBeNull();
    expect(events()).toHaveLength(base + 4);

    // one event for each label that changes
    const labelled = changeLabels(db, c.id, QUILL, { add: ['new_patient'] });
    expect(labelled.labels).toEqual([{ key: 'new_patient', name: 'New patient', color: 'blue' }]);
    expect(events()).toHaveLength(base + 5);
    changeLabels(db, c.id, QUILL, { add: ['new_patient'] }); // already on: no event
    expect(events()).toHaveLength(base + 5);
    changeLabels(db, c.id, QUILL, { add: ['billing'], remove: ['new_patient'] }); // a removal and an addition: one event each
    expect(events().slice(base + 5).map((e) => [e.type, e.detail.label])).toEqual([['label_removed', 'new_patient'], ['label_added', 'billing']]);
    expect(events()).toHaveLength(base + 7);

    expect(setPriority(db, c.id, QUILL, 'urgent').priority).toBe('urgent');
    expect(lastEvent()).toMatchObject({ type: 'priority', detail: { from: 'normal', to: 'urgent' } });
    setPriority(db, c.id, QUILL, 'urgent');
    expect(events()).toHaveLength(base + 8);

    const snoozed = setStatus(db, c.id, QUILL, { status: 'snoozed', snoozed_until: '2026-11-11T16:00:00.000Z' });
    expect(snoozed.status).toBe('snoozed');
    expect(getConversation(db, c.id)?.snoozed_until).toBe('2026-11-11T16:00:00.000Z');
    expect(lastEvent()).toMatchObject({ type: 'status', detail: { from: 'open', to: 'snoozed', until: '2026-11-11T16:00:00.000Z' } });
    expect(events()).toHaveLength(base + 9);
    expect(setStatus(db, c.id, QUILL, { status: 'open' }).status).toBe('open');
    expect(events()).toHaveLength(base + 10);

    at('10:00');
    const paused = setAssistant(db, c.id, QUILL, { mode: 'paused', minutes: 90 });
    expect(paused.assistant).toBe('paused');
    expect(getConversation(db, c.id)?.assistant_paused_until).toBe(zonedInstant('2026-11-10', '11:30', PRACTICE_TIME_ZONE).toISOString());
    expect(lastEvent()).toMatchObject({ type: 'assistant', detail: { from: 'on', to: 'paused' } });
    expect(events()).toHaveLength(base + 11);
    expect(setAssistant(db, c.id, QUILL, { mode: 'off' }).assistant).toBe('off');
    expect(getConversation(db, c.id)?.assistant_paused_until).toBeNull();
    expect(setAssistant(db, c.id, QUILL, { mode: 'on' }).assistant).toBe('on');
    expect(events()).toHaveLength(base + 13);

    // refusals write nothing
    const before = listEvents(db, c.id).length;
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof InboxError ? e.code : 'other';
      }
      return 'none';
    };
    expect(code(() => assignConversation(db, c.id, QUILL, gone.id))).toBe('unknown_staff'); // deactivated
    expect(code(() => assignConversation(db, c.id, QUILL, 99999))).toBe('unknown_staff');
    expect(code(() => setTeam(db, c.id, QUILL, 'no_such_team'))).toBe('unknown_team');
    expect(code(() => changeLabels(db, c.id, QUILL, { add: ['billing', 'no_such_label'] }))).toBe('unknown_label');
    expect(code(() => changeLabels(db, c.id, QUILL, { remove: ['no_such_label'] }))).toBe('unknown_label');
    expect(code(() => changeLabels(db, c.id, QUILL, { add: ['billing'], remove: ['billing'] }))).toBe('invalid_input');
    expect(code(() => setStatus(db, c.id, QUILL, { status: 'snoozed' }))).toBe('invalid_snooze');
    expect(code(() => setStatus(db, c.id, QUILL, { status: 'snoozed', snoozed_until: '2026-11-10T16:59:59.000Z' }))).toBe('invalid_snooze'); // 09:59:59 in Phoenix: already past at 10:00
    expect(code(() => setStatus(db, c.id, QUILL, { status: 'snoozed', snoozed_until: 'next tuesday' }))).toBe('invalid_snooze');
    expect(code(() => setStatus(db, c.id, QUILL, { status: 'resolved', snoozed_until: '2026-11-12T16:00:00.000Z' }))).toBe('invalid_input');
    expect(code(() => setAssistant(db, c.id, QUILL, { mode: 'paused' }))).toBe('invalid_input');
    expect(code(() => setAssistant(db, c.id, QUILL, { mode: 'paused', minutes: 0 }))).toBe('invalid_input');
    expect(code(() => setAssistant(db, c.id, QUILL, { mode: 'paused', minutes: 10081 }))).toBe('invalid_input');
    expect(code(() => setAssistant(db, c.id, QUILL, { mode: 'paused', minutes: 1.5 }))).toBe('invalid_input');
    expect(code(() => setAssistant(db, c.id, QUILL, { mode: 'on', minutes: 5 }))).toBe('invalid_input');
    expect(code(() => assignConversation(db, 99999, QUILL, null))).toBe('not_found');
    expect(listEvents(db, c.id)).toHaveLength(before);
    // the longest pause is a week
    expect(setAssistant(db, c.id, QUILL, { mode: 'paused', minutes: 10080 }).assistant).toBe('paused');
  });

  it('a staff link verifies only an SMS or WhatsApp number on file for that patient alone; every other link stays unverified', () => {
    const { db, QUILL } = setup();
    const EMAIL = 'odalys.fernsby@example.com';
    const HOUSEHOLD_PHONE = '+16025550146';
    const SHARED_WA = '+14805550147';
    mirror(db, [
      person({ id: 'pat_t1', first_name: 'Odalys', last_name: 'Fernsby', phone: PHONE, email: EMAIL }),
      // two household members on one number
      person({ id: 'pat_t2', first_name: 'Teodor', last_name: 'Fernsby', phone: HOUSEHOLD_PHONE, household_id: 'hh_t1' }),
      person({ id: 'pat_t5', first_name: 'Mireille', last_name: 'Fernsby', phone: HOUSEHOLD_PHONE, household_id: 'hh_t1' }),
      // two people who share a number and no household
      person({ id: 'pat_t6', first_name: 'Bram', last_name: 'Kettering', phone: SHARED_WA }),
      person({ id: 'pat_t7', first_name: 'Linnea', last_name: 'Osgood', phone: SHARED_WA }),
      // someone whose number is another one
      person({ id: 'pat_t3', first_name: 'Ysolde', last_name: 'Prandt', phone: '+16235550145' }),
      person({ id: 'pat_t4', first_name: 'Corwin', last_name: 'Ashby', phone: WA_PHONE }),
    ]);
    const open = (channel: Channel, address: string) => openPatientConversation(db, { channel, address }, { kind: 'system' }).conversation;
    const linkedAs = (channel: Channel, address: string, patientId: string) => {
      const c = open(channel, address);
      linkPatient(db, c.id, QUILL, patientId);
      return getConversation(db, c.id);
    };

    // a number that is not on file for the patient: linked, never verified
    expect(linkedAs('sms', PHONE, 'pat_t3')).toMatchObject({ patient_id: 'pat_t3', identity: 'unverified' });
    expect(linkedAs('whatsapp', WA_PHONE, 'pat_t1')).toMatchObject({ patient_id: 'pat_t1', identity: 'unverified' });
    // a number several patients share, a household or not: whoever holds the phone could be any of them (§11.1 asks
    // first name and date of birth there), so linking either one stays unverified
    for (const patientId of ['pat_t2', 'pat_t5']) {
      expect(linkedAs('sms', HOUSEHOLD_PHONE, patientId), patientId).toMatchObject({ patient_id: patientId, identity: 'unverified' });
      expect(linkedAs('whatsapp', HOUSEHOLD_PHONE, patientId), patientId).toMatchObject({ patient_id: patientId, identity: 'unverified' });
    }
    for (const patientId of ['pat_t6', 'pat_t7']) {
      expect(linkedAs('whatsapp', SHARED_WA, patientId), patientId).toMatchObject({ patient_id: patientId, identity: 'unverified' });
    }
    // voice asks for more than the number (§11.1); email and the other channels never verify, even when on file
    expect(linkedAs('voice', PHONE, 'pat_t1')).toMatchObject({ patient_id: 'pat_t1', identity: 'unverified' });
    expect(linkedAs('email', EMAIL, 'pat_t1')).toMatchObject({ patient_id: 'pat_t1', identity: 'unverified' });
    for (const channel of ['webchat', 'social', 'form'] as const) {
      // an address that happens to read as the number on file proves nothing off SMS and WhatsApp
      expect(linkedAs(channel, PHONE, 'pat_t1'), channel).toMatchObject({ patient_id: 'pat_t1', identity: 'unverified' });
    }

    // SMS and WhatsApp from a number on file for that patient alone verify the patient
    expect(linkedAs('sms', PHONE, 'pat_t1')).toMatchObject({ patient_id: 'pat_t1', identity: 'verified' });
    expect(linkedAs('whatsapp', PHONE, 'pat_t1')).toMatchObject({ patient_id: 'pat_t1', identity: 'verified' });
    expect(linkedAs('whatsapp', WA_PHONE, 'pat_t4')).toMatchObject({ patient_id: 'pat_t4', identity: 'verified' });

    // the tier on its own
    const tier = (channel: Channel, address: string | null, patientId: string) => staffLinkTier(db, { channel, address }, patientId);
    expect(tier('sms', PHONE, 'pat_t1')).toBe('verified');
    expect(tier('whatsapp', WA_PHONE, 'pat_t4')).toBe('verified');
    expect(tier('sms', HOUSEHOLD_PHONE, 'pat_t2')).toBe('unverified');
    expect(tier('sms', HOUSEHOLD_PHONE, 'pat_t5')).toBe('unverified');
    expect(tier('whatsapp', SHARED_WA, 'pat_t6')).toBe('unverified');
    expect(tier('whatsapp', SHARED_WA, 'pat_t7')).toBe('unverified');
    expect(tier('sms', PHONE, 'pat_t3')).toBe('unverified');
    expect(tier('sms', PHONE, 'pat_nope')).toBe('unverified');
    expect(tier('voice', PHONE, 'pat_t1')).toBe('unverified');
    expect(tier('email', EMAIL, 'pat_t1')).toBe('unverified');
    for (const channel of ['webchat', 'social', 'form'] as const) expect(tier(channel, PHONE, 'pat_t1'), channel).toBe('unverified');
    expect(tier('sms', null, 'pat_t1')).toBe('unverified');
    expect(staffLinkTier(db, { channel: null, address: null }, 'pat_t1')).toBe('unverified');
  });

  it('a staff link on a number two patients hold in two spellings stays unverified', () => {
    const { db, QUILL } = setup();
    // One invented UK number, kept with its trunk 0 on one record and without on the other: two people, no household.
    const KEPT = '+4402071234567';
    const PLAIN = '+442071234567';
    mirror(db, [
      person({ id: 'pat_t8', first_name: 'Hesper', last_name: 'Quayle', phone: KEPT }),
      person({ id: 'pat_t9', first_name: 'Orrin', last_name: 'Vantongeren', phone: PLAIN }),
    ]);
    for (const channel of ['sms', 'whatsapp'] as const) {
      for (const patientId of ['pat_t8', 'pat_t9']) {
        const c = openPatientConversation(db, { channel, address: PLAIN }, { kind: 'system' }).conversation;
        linkPatient(db, c.id, QUILL, patientId);
        expect(getConversation(db, c.id), `${channel} ${patientId}`).toMatchObject({ patient_id: patientId, identity: 'unverified' });
        for (const address of [PLAIN, KEPT]) expect(staffLinkTier(db, { channel, address }, patientId), `${channel} ${address} ${patientId}`).toBe('unverified');
      }
    }
  });

  it('linking, re-linking and unlinking are audited with both patient ids and the tier', () => {
    const { db, quill, QUILL } = setup();
    mirror(db, [
      person({ id: 'pat_l1', first_name: 'Odalys', last_name: 'Fernsby', phone: PHONE }),
      person({ id: 'pat_l2', first_name: 'Ysolde', last_name: 'Prandt', phone: '+16235550145' }),
    ]);
    const c = openPatientConversation(db, { channel: 'sms', address: PHONE }, { kind: 'system' }).conversation;
    expect(c).toMatchObject({ patient_id: null, identity: 'unknown' });
    const audit = () =>
      (db.prepare('SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action = ? ORDER BY id').all('conversation.link_patient') as { detail: string }[]).map(
        (r) => ({ ...r, detail: JSON.parse(r.detail) as unknown }),
      );
    const row = (detail: Record<string, string | null>) => ({ actor_kind: 'staff', actor_id: quill.id, action: 'conversation.link_patient', target_kind: 'conversation', target_id: String(c.id), detail });

    // a link
    const item = linkPatient(db, c.id, QUILL, 'pat_l1');
    expect(item.title).toBe('Odalys Fernsby');
    expect(getConversation(db, c.id)).toMatchObject({ patient_id: 'pat_l1', identity: 'verified' });
    expect(listEvents(db, c.id).at(-1)).toMatchObject({ type: 'identified', actor_kind: 'staff', actor_id: quill.id, detail: { patient_id: 'pat_l1', identity: 'verified' } });
    expect(audit()).toEqual([row({ patient_id: 'pat_l1', previous_patient_id: null, identity: 'verified' })]);
    // the same link again changes nothing and is not audited
    linkPatient(db, c.id, QUILL, 'pat_l1');
    expect(audit()).toHaveLength(1);

    // a re-link to someone the number is not on file for: linked, unverified, both ids audited
    linkPatient(db, c.id, QUILL, 'pat_l2');
    expect(getConversation(db, c.id)).toMatchObject({ patient_id: 'pat_l2', identity: 'unverified' });
    expect(audit()[1]).toEqual(row({ patient_id: 'pat_l2', previous_patient_id: 'pat_l1', identity: 'unverified' }));

    // a patient the mirror does not hold: nothing changes, nothing is audited
    expect(() => linkPatient(db, c.id, QUILL, 'pat_nope')).toThrow(expect.objectContaining({ code: 'unknown_patient' }));
    expect(getConversation(db, c.id)).toMatchObject({ patient_id: 'pat_l2', identity: 'unverified' });
    expect(audit()).toHaveLength(2);

    // unlinking: no patient and no identity, with the patient it had
    linkPatient(db, c.id, QUILL, null);
    expect(getConversation(db, c.id)).toMatchObject({ patient_id: null, identity: 'unknown' });
    expect(audit()[2]).toEqual(row({ patient_id: null, previous_patient_id: 'pat_l2', identity: 'unknown' }));
    expect(listEvents(db, c.id).at(-1)).toMatchObject({ type: 'identified', actor_kind: 'staff', detail: { patient_id: null, identity: 'unknown' } });
    // unlinking what is not linked changes nothing
    linkPatient(db, c.id, QUILL, null);
    expect(audit()).toHaveLength(3);

    // the same patient at a new tier is a change: the assistant linked them unverified, a staff link on file verifies
    updateConversation(db, c.id, { patient_id: 'pat_l1', identity: 'unverified' }, { kind: 'assistant' });
    linkPatient(db, c.id, QUILL, 'pat_l1');
    expect(getConversation(db, c.id)).toMatchObject({ patient_id: 'pat_l1', identity: 'verified' });
    expect(audit()[3]).toEqual(row({ patient_id: 'pat_l1', previous_patient_id: 'pat_l1', identity: 'verified' }));
    expect(audit()).toHaveLength(4);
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
  applyFull(db, { head: 1, providers: [], patients, appointments: [], plans: [], balances: [], range: { from: '2020-01-01', to: '2030-01-01' } });
}

