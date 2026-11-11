import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, seedAgent, tmpDb, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { saveAssistantSettings, getAssistantSettings } from '../assistant/settings.js';
import type { Channel, MacroInput, PracticeProfile, SessionUser } from '../contracts.js';
import type { ChannelProvider } from '../channels/types.js';
import { addDraft, getConversation, listEvents, listMessages, openOperationsItem, openPatientConversation } from '../conversations/core.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { applyFull } from '../crm/store.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { linkPatient } from '../inbox/actions.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import { applyMacro } from './apply.js';
import { createMacro, MacroError } from './store.js';

const PROFILE: PracticeProfile = { ...DEFAULT_PRACTICE_PROFILE, name: 'Test Dental Studio', phone: '+16025550100' };
const PHONE = '+16025550142';

let tmp: TmpDb | undefined;
let restore: (() => void) | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  restore?.();
  restore = undefined;
});

/** What the send gate's provider was asked to send: the mock outbox. An apply must leave it empty. */
interface Outbox {
  sent: { channel: Channel; to: string; body: string }[];
}

function setup() {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  tmp = tmpDb();
  const db = tmp.db;
  savePracticeProfile(db, PROFILE);
  saveAssistantSettings(db, { ...getAssistantSettings(db), human_name: 'Mira Voss' });
  const outbox: Outbox = { sent: [] };
  const { deps } = makeDeps({}, tmp);
  const provider = (channel: Channel): ChannelProvider => ({
    channel,
    integrationId: 0,
    from: PROFILE.phone,
    async send(to, content) {
      outbox.sent.push({ channel, to, body: content.body });
      return { provider_message_id: `prov_${outbox.sent.length}` };
    },
  });
  deps.channels = { forChannel: (c) => (c === 'sms' || c === 'whatsapp' ? provider(c) : null), reload: () => {}, webhookSecret: () => null };
  // Invented staff: the caller's first name is not the patient's.
  const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Tester', role: 'staff' });
  createLabel(db, { key: 'balance', name: 'Balance', color: 'amber' });
  createLabel(db, { key: 'recall', name: 'Recall', color: 'blue' });
  createTeam(db, { key: 'billing', name: 'Billing' });
  applyFull(db, { head: 1, providers: [], patients: [patient()], appointments: [], plans: [], balances: [], range: { from: '2020-01-01', to: '2030-01-01' } });
  const user: Extract<SessionUser, { kind: 'staff' }> = { kind: 'staff', staff_id: quill.id, role: 'staff' };
  return { deps, db, outbox, quill, user };
}

function patient(): Patient {
  return {
    id: 'pat_m0001',
    first_name: 'Odalys',
    last_name: 'Fernsby',
    date_of_birth: '1980-01-02',
    phone: PHONE,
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
  };
}

type S = ReturnType<typeof setup>;

/** A patient thread on SMS, linked to the mirror's patient. */
function linkedThread(s: S): number {
  const c = openPatientConversation(s.db, { channel: 'sms', address: PHONE }, { kind: 'system' }).conversation;
  linkPatient(s.db, c.id, { kind: 'staff', id: s.quill.id }, 'pat_m0001');
  return c.id;
}

const macro = (s: S, input: Partial<MacroInput> & { title: string }) => createMacro(s.db, { body: '', actions: [], ...input });

/** Every row the actions can touch for one conversation, so "nothing was written" is one comparison. */
function snapshot(db: TmpDb['db'], id: number): unknown {
  return {
    conversation: db.prepare('SELECT * FROM conversations WHERE id = ?').get(id),
    events: db.prepare('SELECT * FROM conversation_events WHERE conversation_id = ? ORDER BY id').all(id),
    messages: db.prepare('SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY id').all(id),
    labels: db.prepare('SELECT * FROM conversation_labels WHERE conversation_id = ? ORDER BY 1, 2').all(id),
  };
}

const outcome = (fn: () => unknown): string => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return e instanceof MacroError ? e.code : `other:${(e as Error).message}`;
  }
};

/** The events the actions wrote, without the promise events the core derives from them. */
const events = (db: TmpDb['db'], id: number) => listEvents(db, id).filter((e) => e.type !== 'promise');

describe('applying a macro', () => {
  it('a macro runs its actions in order, one event each, and returns the filled reply without sending', () => {
    const s = setup();
    const id = linkedThread(s);
    const before = events(s.db, id).length;
    const m = macro(s, {
      title: 'Balance follow-up',
      body: 'Hi {first_name}, it is {my_first_name} at {practice_name}. Call us on {practice_phone}; {human_name} can help too.',
      actions: [
        { type: 'add_label', label: 'balance' },
        { type: 'set_team', team: 'billing' },
        { type: 'assign_to_me' },
        { type: 'set_priority', priority: 'high' },
        { type: 'add_note', body: 'Macro note' },
      ],
    });

    const result = applyMacro(s.deps, id, m.id, s.user);

    // Each placeholder: the patient's first name from the mirror, the caller's (not the patient's), the practice's name,
    // its phone as a patient reads it, and the human contact's first name.
    expect(result.reply).toBe('Hi Odalys, it is Quill at Test Dental Studio. Call us on (602) 555-0100; Mira can help too.');
    expect(result.item).toMatchObject({ id, priority: 'high', assignee: { id: s.quill.id, name: 'Quill Tester' }, team: { key: 'billing', name: 'Billing' }, labels: [{ key: 'balance' }] });
    const written = events(s.db, id).slice(before);
    expect(written.map((e) => e.type)).toEqual(['label_added', 'team', 'assignee', 'priority', 'note', 'macro']);
    expect(written.map((e) => e.actor_id)).toEqual(Array(6).fill(s.quill.id));
    expect(written.map((e) => e.actor_kind)).toEqual(Array(6).fill('staff'));
    expect(written.at(-1)?.detail).toEqual({ macro_id: m.id });
    expect(getConversation(s.db, id)).toMatchObject({ priority: 'high', assignee_id: s.quill.id });
    // The note is the one new message, and nothing went out.
    expect(listMessages(s.db, id).filter((x) => x.kind === 'note').map((x) => x.body)).toEqual(['Macro note']);
    expect(s.outbox.sent).toEqual([]);
    expect(s.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(0);
  });

  it('a macro with a reply and no note adds no message and sends nothing', () => {
    const s = setup();
    const id = linkedThread(s);
    const messages = listMessages(s.db, id).length;
    const m = macro(s, { title: 'Thanks', body: 'Thanks, {first_name}.', actions: [{ type: 'set_priority', priority: 'low' }] });
    expect(applyMacro(s.deps, id, m.id, s.user).reply).toBe('Thanks, Odalys.');
    expect(listMessages(s.db, id)).toHaveLength(messages);
    expect(s.outbox.sent).toEqual([]);
    expect(s.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(0);
  });

  it('fills a name the thread does not have as nothing, and a macro with no reply returns null', () => {
    const s = setup();
    const unlinked = openPatientConversation(s.db, { channel: 'sms', address: '+14805550143' }, { kind: 'system' }).conversation.id;
    const m = macro(s, { title: 'Hello', body: 'Hi {first_name}, this is {my_first_name}.' });
    expect(applyMacro(s.deps, unlinked, m.id, s.user).reply).toBe('Hi, this is Quill.');
    const quiet = macro(s, { title: 'Quiet', actions: [{ type: 'assign_to_me' }] });
    expect(applyMacro(s.deps, unlinked, quiet.id, s.user).reply).toBeNull();
    // A reply that fills to nothing is no reply.
    const blank = macro(s, { title: 'Blank', body: '{first_name}' });
    expect(applyMacro(s.deps, unlinked, blank.id, s.user).reply).toBeNull();
  });

  it('a stale label, a deleted team or a pending draft runs nothing', () => {
    const s = setup();
    const id = linkedThread(s);
    const before = snapshot(s.db, id);

    // The stale label is the last of three actions: the first two must not stay applied.
    const staleLabel = macro(s, {
      title: 'Stale label',
      body: 'Hi {first_name}',
      actions: [{ type: 'assign_to_me' }, { type: 'set_priority', priority: 'urgent' }, { type: 'add_label', label: 'recall' }],
    });
    s.db.prepare("DELETE FROM labels WHERE key = 'recall'").run();
    expect(outcome(() => applyMacro(s.deps, id, staleLabel.id, s.user))).toBe('macro_stale');
    expect(snapshot(s.db, id)).toEqual(before);

    // A deleted team does not let the other actions through either.
    const staleTeam = macro(s, { title: 'Stale team', actions: [{ type: 'set_priority', priority: 'urgent' }, { type: 'set_team', team: 'billing' }, { type: 'assign_to_me' }] });
    s.db.prepare("DELETE FROM teams WHERE key = 'billing'").run();
    expect(outcome(() => applyMacro(s.deps, id, staleTeam.id, s.user))).toBe('macro_stale');
    expect(snapshot(s.db, id)).toEqual(before);

    // A resolve with a draft waiting: refused, and the step before it is not applied.
    const resolver = macro(s, { title: 'Close', actions: [{ type: 'set_priority', priority: 'high' }, { type: 'resolve' }] });
    addDraft(s.db, id, 'Friday at 9?', { kind: 'assistant' });
    const withDraft = snapshot(s.db, id);
    expect(outcome(() => applyMacro(s.deps, id, resolver.id, s.user))).toBe('pending_draft');
    expect(snapshot(s.db, id)).toEqual(withDraft);
    expect(s.outbox.sent).toEqual([]);
  });

  it('resolve closes the conversation when no draft waits, and no macro event is left by a refusal', () => {
    const s = setup();
    const id = linkedThread(s);
    const m = macro(s, { title: 'Close', actions: [{ type: 'add_note', body: 'Settled' }, { type: 'resolve' }] });
    const result = applyMacro(s.deps, id, m.id, s.user);
    expect(result.item.status).toBe('resolved');
    expect(result.reply).toBeNull();
    expect(events(s.db, id).map((e) => e.type)).toContain('macro');
    expect(events(s.db, id).filter((e) => e.type === 'macro')).toHaveLength(1);
    // Applying it to a conversation that is already resolved is allowed: nothing more to resolve.
    expect(outcome(() => applyMacro(s.deps, id, m.id, s.user))).toBe('ok');
  });

  it('an unknown conversation or macro is not found', () => {
    const s = setup();
    const id = linkedThread(s);
    const m = macro(s, { title: 'Any', actions: [{ type: 'assign_to_me' }] });
    expect(outcome(() => applyMacro(s.deps, 9999, m.id, s.user))).toBe('not_found');
    expect(outcome(() => applyMacro(s.deps, id, 9999, s.user))).toBe('not_found');
    expect(listEvents(s.db, id).some((e) => e.type === 'macro')).toBe(false);
  });

  it('operations items get the actions and no reply', () => {
    const s = setup();
    const item = openOperationsItem(s.db, { ops_type: 'exception', title: 'Sync failed', payload: {} }, { kind: 'system' }).conversation;
    const m = macro(s, {
      title: 'Take it',
      body: 'Hi {first_name}, {practice_name}',
      actions: [{ type: 'assign_to_me' }, { type: 'set_priority', priority: 'high' }, { type: 'add_note', body: 'On it' }],
    });
    const result = applyMacro(s.deps, item.id, m.id, s.user);
    expect(result.reply).toBeNull();
    expect(result.item).toMatchObject({ id: item.id, priority: 'high', assignee: { id: s.quill.id } });
    expect(events(s.db, item.id).map((e) => e.type).slice(-4)).toEqual(['assignee', 'priority', 'note', 'macro']);
    expect(s.outbox.sent).toEqual([]);
  });

  it('a thread whose channel takes no reply gets the actions and no reply', () => {
    const s = setup();
    const m = macro(s, { title: 'Greet', body: 'Hi {first_name}', actions: [{ type: 'set_priority', priority: 'high' }] });
    for (const channel of ['voice', 'form'] as const) {
      const c = openPatientConversation(s.db, { channel, address: channel === 'voice' ? '+16235550145' : `${channel}-1` }, { kind: 'system' }).conversation;
      const result = applyMacro(s.deps, c.id, m.id, s.user);
      expect(result.reply, channel).toBeNull();
      expect(result.item.priority, channel).toBe('high');
    }
    for (const channel of ['sms', 'whatsapp', 'email', 'webchat', 'social'] as const) {
      const address = channel === 'email' ? 'person@example.com' : channel === 'sms' || channel === 'whatsapp' ? '+16235550144' : `${channel}-1`;
      const c = openPatientConversation(s.db, { channel, address }, { kind: 'system' }).conversation;
      expect(applyMacro(s.deps, c.id, m.id, s.user).reply, channel).toBe('Hi');
    }
  });
});
