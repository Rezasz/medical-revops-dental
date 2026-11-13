import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, seedAgent, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { GUARDRAIL_CARDS } from '../assistant/guardrails/cards.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { bookCallback } from '../callbacks/book.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationActor, type ConversationRow, type CrmPatientRow, type Priority, type TodayNeed } from '../contracts.js';
import {
  addDraft,
  addEvent,
  addNote,
  getConversation,
  openOperationsItem,
  openPatientConversation,
  recordInbound,
  recordOutbound,
  updateConversation,
} from '../conversations/core.js';
import { DEFAULT_PROMISE_TARGETS, setPromiseTargets } from '../conversations/promises.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import { applyFull } from '../crm/store.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, Patient, Provider, WaitlistEntry } from '../integrations/contracts/pms.js';
import { now as clockNow, setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import type { ChannelProvider } from '../channels/types.js';
import { startFill } from '../waitlist/fill.js';
import { createOfferResponder } from '../waitlist/offers.js';
import { insertWorkflow } from '../workflows/store.js';
import { handledBetween, todayFor, viaLabel } from './queries.js';

// The default profile: Mon–Fri 07:30–16:30. The day is Tuesday 2026-11-10, so the window opens at Monday's closing.
const MON = '2026-11-09';
const TUE = '2026-11-10';
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
/** Pins the practice clock to a Phoenix wall time; call again to move it. */
function at(date: string, time: string): Date {
  const d = phx(date, time);
  setClockForTests(() => d.getTime());
  return d;
}

const OWNER = { kind: 'owner' } as const;
const SYSTEM: ConversationActor = { kind: 'system' };
const ASSISTANT: ConversationActor = { kind: 'assistant' };
const WAITLIST: ConversationActor = { kind: 'workflow', key: 'waitlist_offer' };

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let mocksUp: RunningMocks | undefined;
afterEach(async () => {
  await mocksUp?.close();
  mocksUp = undefined;
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = undefined;
  setClockForTests(null);
});

// Invented people and a provider only.
const person = (id: string, first: string, last: string, phone: string): Patient => ({
  id,
  first_name: first,
  last_name: last,
  date_of_birth: '1984-03-02',
  phone,
  email: `${id}@example.com`,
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
  created_at: '2024-01-01T10:00:00.000Z',
  updated_at: '2024-01-01T10:00:00.000Z',
});
const PROVIDER: Provider = { id: 'prov_t1', name: 'Dr. Quill Vantor', kind: 'dentist', title: 'DDS', color: '#123456' };
const visit = (id: string, patientId: string, date: string, start: string, end: string, type: Appointment['type']): Appointment => ({
  id,
  patient_id: patientId,
  provider_id: PROVIDER.id,
  operatory_id: 'op_t1',
  date,
  start,
  end,
  type,
  procedures: [],
  status: 'scheduled',
  booked_by: 'assistant',
  note: null,
  created_at: '2026-11-01T10:00:00.000Z',
  updated_at: '2026-11-01T10:00:00.000Z',
});

const NADIA = person('p_t1', 'Nadia', 'Orvel', '+16025550161');
const BRAM = person('p_t2', 'Bram', 'Holloway', '+14805550162');

function fresh() {
  at(MON, '08:00');
  made = makeDeps();
  const { deps } = made;
  const db = deps.db;
  const billing = createTeam(db, { key: 'billing', name: 'Billing' });
  const front = createTeam(db, { key: 'front_office', name: 'Front office' });
  upsertScenario(
    db,
    ScenarioInput.parse({
      key: 'hours',
      title: 'Hours, location and FAQ',
      when_applies: 'The patient asks when the practice is open.',
      steps: '1. Answer from the practice facts.',
      policy: 'auto',
      team_key: 'front_office',
    }),
  );
  applyFull(db, {
    head: 1,
    providers: [PROVIDER],
    patients: [NADIA, BRAM],
    appointments: [visit('apt_t1', NADIA.id, '2026-11-17', '09:00', '10:00', 'prophy'), visit('apt_t2', BRAM.id, '2026-11-12', '14:00', '14:30', 'crown_seat')],
    plans: [],
    balances: [],
    range: { from: '2020-01-01', to: '2030-01-01' },
  });
  return { deps, db, billing, front };
}

let seq = 0;
/** A fictional +1 623 555-01xx number, one per call. */
const phone = (): string => `+1623555${String(100 + ((seq += 1) % 100)).padStart(4, '0')}`;
const inbound = (db: TestDeps['db'], body: string, address = phone()): ConversationRow =>
  recordInbound(db, { channel: 'sms', address, body, provider_message_id: `t-${(seq += 1)}` }).conversation;
const reply = (db: TestDeps['db'], id: number, author: ConversationActor, delivery: 'sent' | 'blocked' | 'failed' = 'sent') =>
  recordOutbound(db, id, { body: 'Thanks, noted.', author, delivery });
const PAUSE_MS = testEnv().AI_PAUSE_HOURS * 3_600_000;
/**
 * Whether the engine pauses the assistant after a hand-off with this `via` (assistant/engine.ts, its `handOff` call
 * sites): a card by its `pauseAssistant` (the money card does not); a media message does not; the language, reply-cap,
 * blocked-reply, failed and opt-out hand-offs do, and so does a scenario's human policy, which a scenario key stands for
 * here.
 */
function enginePauses(via: string): boolean {
  if (via.startsWith('card:')) return GUARDRAIL_CARDS.find((c) => `card:${c.id}` === via)?.pauseAssistant ?? false;
  return via !== 'media';
}
/**
 * A hand-off as the engine writes it: HAND_OFF.run's one transaction (the team and the priority, the note, then one
 * `handoff` event naming the reason, by the assistant), then the pause for AI_PAUSE_HOURS where the engine pauses. As
 * the engine does, an assistant switched off, or paused for longer, stays as it is.
 */
function handOff(db: TestDeps['db'], id: number, teamId: number, via: string, teamKey = 'billing', priority: Priority = 'normal'): void {
  db.transaction(() => {
    updateConversation(db, id, { team_id: teamId, priority }, ASSISTANT);
    addNote(db, id, 'Handed to the team.', ASSISTANT);
    addEvent(db, id, 'handoff', { team: teamKey, via }, ASSISTANT);
  }).immediate();
  if (!enginePauses(via)) return;
  const until = new Date(clockNow().getTime() + PAUSE_MS).toISOString();
  const c = getConversation(db, id);
  const keep = c === null || c.assistant === 'off' || (c.assistant === 'paused' && (c.assistant_paused_until === null || c.assistant_paused_until > until));
  if (!keep) updateConversation(db, id, { assistant: 'paused', assistant_paused_until: until }, ASSISTANT);
}

describe('today queries', () => {
  it('handled counts conversations with an inbound since the last closing; a handoff or a staff reply takes one out', async () => {
    const { deps, db, billing } = fresh();
    // Before the window: an inbound and the assistant's answer on Monday afternoon.
    at(MON, '15:00');
    const before = inbound(db, 'Are you open Friday?');
    reply(db, before.id, ASSISTANT);
    const lateAnswer = inbound(db, 'Do you take my plan?');
    const earlyHandoff = inbound(db, 'Can someone call me?');
    handOff(db, earlyHandoff.id, billing.id, 'card:money');

    at(MON, '17:00');
    // Answered by the assistant alone: counted, and handled by it.
    const alone = inbound(db, 'Can I book a cleaning?');
    reply(db, alone.id, ASSISTANT);
    // An inbound before the window that is only answered inside it is not a conversation of the window.
    reply(db, lateAnswer.id, ASSISTANT);
    // A hand-off before the window does not take out a conversation the assistant handles inside it.
    inbound(db, 'Thanks, and is Tuesday free?', earlyHandoff.address ?? undefined);
    reply(db, earlyHandoff.id, ASSISTANT);

    at(MON, '18:00');
    const handed = inbound(db, 'How much is a crown?');
    reply(db, handed.id, ASSISTANT);
    handOff(db, handed.id, billing.id, 'card:money');
    const staffed = inbound(db, 'I need to move my visit');
    reply(db, staffed.id, ASSISTANT);
    reply(db, staffed.id, { kind: 'staff', id: seedAgent(db, { first_name: 'Ilka', last_name: 'Fenmore' }).id });
    const blocked = inbound(db, 'Hello?');
    reply(db, blocked.id, ASSISTANT, 'blocked');
    inbound(db, 'Is anyone there?');
    // An operations item has no inbound and is never counted.
    openOperationsItem(db, { ops_type: 'test', ops_ref: 'test:1', title: 'Verify a plan', payload: {}, priority: 'normal', team_key: 'billing' }, SYSTEM);

    at(TUE, '09:00');
    const window = handledBetween(db, phx(MON, '16:30'), phx(TUE, '09:00'));
    // alone, earlyHandoff, handed, staffed, blocked and the unanswered one; by the assistant: alone and earlyHandoff.
    expect(window).toEqual({ conversations: 6, by_assistant: 2 });
    // [from, to): the end is exclusive, so a window that ends at 18:00 holds only the 17:00 ones.
    expect(handledBetween(db, phx(MON, '16:30'), phx(MON, '18:00'))).toEqual({ conversations: 2, by_assistant: 2 });
    // The whole Monday afternoon holds the 15:00 ones too.
    expect(handledBetween(db, phx(MON, '12:00'), phx(TUE, '09:00'))).toEqual({ conversations: 8, by_assistant: 3 });

    const today = await todayFor(deps, OWNER);
    expect(today.since).toBe(iso(MON, '16:30'));
    expect(today.handled).toEqual(window);
  });

  it("needs a person lists open patient conversations waiting on staff — first reply, next reply or approval — soonest due first, with the latest handoff's reason", async () => {
    const { deps, db, billing, front } = fresh();
    // Monday: a next reply, waiting on staff since the patient wrote again at 12:20. Its target is 400 minutes, so it is
    // due Tuesday 10:00 and at risk with an hour left (a quarter of the target is 100 minutes).
    setPromiseTargets(db, { ...DEFAULT_PROMISE_TARGETS, next_reply: { minutes: 400 } });
    const staff: ConversationActor = { kind: 'staff', id: seedAgent(db, { first_name: 'Ilka', last_name: 'Fenmore' }).id };
    at(MON, '10:00');
    const reopened = inbound(db, 'My crown feels high');
    handOff(db, reopened.id, billing.id, 'card:money');
    // A staff member switches the assistant off here, so the conversation waits on a person when it reopens.
    at(MON, '10:30');
    updateConversation(db, reopened.id, { assistant: 'off' }, staff);
    at(MON, '11:00');
    updateConversation(db, reopened.id, { status: 'resolved' }, SYSTEM);
    at(MON, '12:10');
    const next = inbound(db, 'Can I pay in parts?');
    handOff(db, next.id, billing.id, 'language');
    // A staff member switches the assistant off, so the language hand-off's pause does not run out overnight.
    at(MON, '12:12');
    updateConversation(db, next.id, { assistant: 'off' }, staff);
    at(MON, '12:15');
    reply(db, next.id, { kind: 'break_glass' });
    at(MON, '12:20');
    inbound(db, 'And when is it due?', next.address ?? undefined);

    // Tuesday morning.
    at(TUE, '08:40');
    const money = inbound(db, 'How much will the crown cost?', NADIA.phone ?? undefined);
    updateConversation(db, money.id, { patient_id: NADIA.id }, SYSTEM);
    handOff(db, money.id, billing.id, 'card:money');
    at(TUE, '08:50');
    const twice = inbound(db, 'Necesito una cita');
    handOff(db, twice.id, front.id, 'language', 'front_office');
    at(TUE, '08:52');
    handOff(db, twice.id, front.id, 'hours', 'front_office');
    at(TUE, '08:58');
    const draft = inbound(db, 'Can I come at 3?');
    addDraft(db, draft.id, 'Yes, 3 PM works.', ASSISTANT);
    at(TUE, '08:59');
    // The patient writes again after Monday's resolve: the old hand-off is from before the reopening.
    inbound(db, 'It still feels high', reopened.address ?? undefined);
    at(TUE, '09:00');
    const normal = inbound(db, 'Question about my visit');
    handOff(db, normal.id, front.id, 'reply_cap', 'front_office');
    const high = inbound(db, 'Question about my bill');
    updateConversation(db, high.id, { priority: 'high' }, SYSTEM);
    handOff(db, high.id, front.id, 'some_unknown_reason', 'front_office', 'high');

    const today = await todayFor(deps, OWNER);
    // Due 08:55 (breached), 09:05, 09:13, 09:14, then two at 09:15 (high before normal), then Tuesday 10:00.
    expect(today.needs.items.map((n) => n.conversation_id)).toEqual([money.id, twice.id, draft.id, reopened.id, high.id, normal.id, next.id]);
    expect(today.needs.items.map((n) => n.reason)).toEqual([
      'Money',
      'Hours, location and FAQ',
      'Draft to approve',
      null,
      null,
      'Reply limit reached',
      'Language not supported',
    ]);
    expect(today.needs.items.map((n) => [n.promise.kind, n.promise.state])).toEqual([
      ['first_reply', 'breached'],
      ['first_reply', 'at_risk'],
      ['approval', 'on_track'],
      ['first_reply', 'on_track'],
      ['first_reply', 'on_track'],
      ['first_reply', 'on_track'],
      ['next_reply', 'at_risk'],
    ]);
    const first: TodayNeed = {
      conversation_id: money.id,
      title: 'Nadia Orvel',
      channel: 'sms',
      team: { key: 'billing', name: 'Billing' },
      priority: 'normal',
      reason: 'Money',
      preview: 'How much will the crown cost?',
      promise: { kind: 'first_reply', due_at: iso(TUE, '08:55'), state: 'breached', business_minutes_left: 0 },
    };
    expect(today.needs.items[0]).toEqual(first);
    expect(today.needs.items[1]?.promise).toEqual({ kind: 'first_reply', due_at: iso(TUE, '09:05'), state: 'at_risk', business_minutes_left: 5 });
    expect(today.needs.items[6]?.promise).toEqual({ kind: 'next_reply', due_at: iso(TUE, '10:00'), state: 'at_risk', business_minutes_left: 60 });
    expect(today.needs).toMatchObject({ total: 7, at_risk: 3 });

    // Past twenty: the list stops at the first twenty, while the totals count every one. The at-risk next reply, due
    // last, is beyond the twentieth and still counted.
    for (let i = 0; i < 16; i += 1) handOff(db, inbound(db, 'Another question').id, front.id, 'reply_cap', 'front_office');
    const many = await todayFor(deps, OWNER);
    expect(many.needs.items).toHaveLength(20);
    expect(many.needs.items.map((n) => n.conversation_id)).not.toContain(next.id);
    expect(many.needs).toMatchObject({ total: 23, at_risk: 3 });
  });

  it("a Needs row previews the patient's newest message, else the inbox preview", async () => {
    const { deps, db, billing } = fresh();
    at(TUE, '08:40');
    // The patient's newest words, not the assistant's answer that came after them.
    const asked = inbound(db, 'Is the crown covered?');
    inbound(db, 'How much will the crown cost?', asked.address ?? undefined);
    recordOutbound(db, asked.id, { body: 'I will pass this to Billing.', author: ASSISTANT, delivery: 'sent' });
    handOff(db, asked.id, billing.id, 'card:money');
    // A photo with no text has nothing to show: the row falls back to the inbox's preview, the assistant's answer.
    at(TUE, '08:50');
    const photo = recordInbound(db, {
      channel: 'sms',
      address: phone(),
      body: '',
      media: [{ kind: 'image', mime: 'image/jpeg', ref: 'media-t1' }],
      provider_message_id: `t-${(seq += 1)}`,
    }).conversation;
    recordOutbound(db, photo.id, { body: 'Got your photo, thank you.', author: ASSISTANT, delivery: 'sent' });
    handOff(db, photo.id, billing.id, 'card:money');

    const today = await todayFor(deps, OWNER);
    const previews = new Map(today.needs.items.map((n) => [n.conversation_id, n.preview]));
    expect(previews.get(asked.id)).toBe('How much will the crown cost?');
    expect(previews.get(photo.id)).toBe('Got your photo, thank you.');
  });

  it('an operations item, a callback promise or a resolved conversation is not listed', async () => {
    const { deps, db, billing } = fresh();
    at(TUE, '09:00');
    const waiting = inbound(db, 'Please call me back');
    handOff(db, waiting.id, billing.id, 'card:money');
    const picked = inbound(db, 'How much is a filling?');
    handOff(db, picked.id, billing.id, 'card:money');
    const resolved = inbound(db, 'Never mind');
    handOff(db, resolved.id, billing.id, 'card:money');
    const snoozed = inbound(db, 'I will text tomorrow');
    handOff(db, snoozed.id, billing.id, 'card:money');
    // The assistant is still on and there is no draft: nobody owes a reply.
    inbound(db, 'Thanks!');
    openOperationsItem(db, { ops_type: 'test', ops_ref: 'test:2', title: 'Verify a plan', payload: {}, priority: 'urgent', team_key: 'billing' }, SYSTEM);

    // Before the pick, the money hand-off waits on a first reply and is listed.
    expect((await todayFor(deps, OWNER)).needs.items.map((n) => n.conversation_id)).toEqual([waiting.id, picked.id, resolved.id, snoozed.id]);

    // The patient picks a callback time: the conversation now carries a callback promise and shows under Callbacks.
    await bookCallback(deps, { conversation_id: picked.id, team_key: 'billing', at: iso(TUE, '13:00'), phone: '+15205550163', patient_id: null, source: 'staff' }, SYSTEM);
    expect(getConversation(db, picked.id)?.promise_kind).toBe('callback');
    updateConversation(db, resolved.id, { status: 'resolved' }, SYSTEM);
    updateConversation(db, snoozed.id, { status: 'snoozed', snoozed_until: iso('2026-11-11', '09:00') }, SYSTEM);

    const today = await todayFor(deps, OWNER);
    expect(today.needs).toMatchObject({ total: 1, at_risk: 0 });
    expect(today.needs.items.map((n) => n.conversation_id)).toEqual([waiting.id]);
    expect(today.callbacks.map((c) => c.conversation_id)).toEqual([picked.id]);
  });

  it("booked lists the assistant's and workflows' visit_booked events since the last closing, newest first, with the visit from the mirror; a staff booking is not listed", async () => {
    const { deps, db } = fresh();
    at(MON, '15:00');
    const nadia = inbound(db, 'Book me a cleaning', NADIA.phone ?? undefined);
    updateConversation(db, nadia.id, { patient_id: NADIA.id }, SYSTEM);
    const bram = inbound(db, 'Any openings sooner?', BRAM.phone ?? undefined);
    updateConversation(db, bram.id, { patient_id: BRAM.id }, SYSTEM);
    const stranger = inbound(db, 'New here');
    // Before the window: not listed.
    addEvent(db, nadia.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: false, via: 'hours' }, ASSISTANT);

    at(MON, '18:00');
    const e1 = addEvent(db, nadia.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: false, via: 'hours' }, ASSISTANT);
    at(TUE, '07:00');
    // FD-31's cancellation fill, written as its contract writes it.
    const e2 = addEvent(db, bram.id, 'visit_booked', { appointment_id: 'apt_t2', rescheduled: false, via: 'cancellation_fill' }, WAITLIST);
    at(TUE, '08:00');
    const e3 = addEvent(db, nadia.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: true, via: 'hours' }, ASSISTANT);
    at(TUE, '08:30');
    // A staff booking is not the assistant's.
    addEvent(db, bram.id, 'visit_booked', { appointment_id: 'apt_t2', rescheduled: true, via: null }, { kind: 'staff', id: seedAgent(db, { first_name: 'Ilka', last_name: 'Fenmore' }).id });
    at(TUE, '08:45');
    // The mirror has not caught up with this one yet.
    const e5 = addEvent(db, stranger.id, 'visit_booked', { appointment_id: 'apt_t9', rescheduled: false, via: 'language' }, ASSISTANT);
    at(TUE, '09:00');

    const today = await todayFor(deps, OWNER);
    expect(today.booked).toEqual({
      items: [
        { conversation_id: stranger.id, at: e5.at, patient_name: null, channel: 'sms', visit: null, rescheduled: false, via: 'Language not supported' },
        {
          conversation_id: nadia.id,
          at: e3.at,
          patient_name: 'Nadia Orvel',
          channel: 'sms',
          visit: { appointment_id: 'apt_t1', label: 'Tue, Nov 17 at 9:00 AM with Dr. Quill Vantor', type_label: 'Cleaning' },
          rescheduled: true,
          via: 'Hours, location and FAQ',
        },
        {
          conversation_id: bram.id,
          at: e2.at,
          patient_name: 'Bram Holloway',
          channel: 'sms',
          visit: { appointment_id: 'apt_t2', label: 'Thu, Nov 12 at 2:00 PM with Dr. Quill Vantor', type_label: 'Crown seat' },
          rescheduled: false,
          via: null,
        },
        {
          conversation_id: nadia.id,
          at: e1.at,
          patient_name: 'Nadia Orvel',
          channel: 'sms',
          visit: { appointment_id: 'apt_t1', label: 'Tue, Nov 17 at 9:00 AM with Dr. Quill Vantor', type_label: 'Cleaning' },
          rescheduled: false,
          via: 'Hours, location and FAQ',
        },
      ],
      total: 4,
      from_waitlist: 1,
      from_recall: 0,
      by_phone: 0,
      moved: 1,
    });

    // Past twenty: the list stops at twenty, the totals count every one.
    for (let i = 0; i < 18; i += 1) addEvent(db, bram.id, 'visit_booked', { appointment_id: 'apt_t2', rescheduled: true, via: 'cancellation_fill' }, WAITLIST);
    const many = await todayFor(deps, OWNER);
    expect(many.booked.items).toHaveLength(20);
    expect(many.booked).toMatchObject({ total: 22, from_waitlist: 19, moved: 19 });
  });

  it("a booking through FD-31's fill counts in from_waitlist", async () => {
    at(TUE, '10:00');
    mocksUp = await startMocks({ modules: [dentrixModule] });
    const mocks = mocksUp;
    for (const w of mocks.store.list<WaitlistEntry>('waitlist')) mocks.store.remove('waitlist', w.id);
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
    made = makeDeps({ env });
    const { deps } = made;
    const { db } = deps;
    seedConnectorsFromEnv(db, env, parseSettingsKey(env.SETTINGS_KEY));
    expect((await runFullSync(deps)).ok).toBe(true);
    const sms: ChannelProvider = { channel: 'sms', integrationId: 0, from: '+16025550100', async send() { return { provider_message_id: 'sms_t1' }; } };
    const inner = deps.channels;
    deps.channels = { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
    createTeam(db, { key: 'front_office', name: 'Front office' });

    // One invented patient on the waitlist: a person on file for a number of their own, with no visit to come.
    const patient = db
      .prepare(
        `SELECT * FROM crm_patients p WHERE status = 'active' AND preferred_language = 'en' AND phone IS NOT NULL
           AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
           AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= ? AND a.status != 'cancelled')
         ORDER BY id LIMIT 1`,
      )
      .get(TUE) as CrmPatientRow;
    mocks.store.put<WaitlistEntry>('waitlist', 'wl_q1', {
      id: 'wl_q1',
      patient_id: patient.id,
      appointment_type: 'prophy',
      provider_id: null,
      preferred_days: [],
      preferred_from: null,
      preferred_to: null,
      emergency: false,
      created_at: '2026-09-01T16:00:00.000Z',
      note: null,
    });

    // The first open hygiene hour tomorrow, as Dentrix reports it: a person's OK starts a fill on it (FD-60's path).
    const hygienist = db.prepare("SELECT provider_id FROM crm_appointments WHERE type = 'prophy' ORDER BY id LIMIT 1").pluck().get() as string;
    const pms = deps.connectors.forRole('pms');
    if (!pms) throw new Error('no pms connector');
    const free = await pms.call('get_availability', { from: '2026-11-11', to: '2026-11-11', provider_id: hygienist, block_kinds: ['hygiene'], min_minutes: 60 });
    if (!free.ok || !free.value.free[0]) throw new Error('no open hygiene time tomorrow');
    const gap = free.value.free[0];
    const end = `${String(Number(gap.start.slice(0, 2)) + 1).padStart(2, '0')}:${gap.start.slice(3, 5)}`;
    const fill = await startFill(
      deps,
      { date: gap.date, start: gap.start, end, provider_id: hygienist, type: 'prophy', patient_id: null },
      { ref: `gap:${gap.date}:${hygienist}:${gap.start}`, actor: SYSTEM },
    );
    expect(fill.offers).toEqual([{ patient_id: patient.id, rank: 1, state: 'sent' }]);
    expect((await todayFor(deps, OWNER)).booked.from_waitlist).toBe(0);

    // The patient's YES, through FD-31's own responder: it books the time and writes the event.
    const c = recordInbound(db, { channel: 'sms', address: patient.phone ?? '', body: 'YES' }).conversation;
    const answer = await createOfferResponder(deps).respond(c, ['YES'], { dryRun: false, signal: new AbortController().signal });
    expect(answer.handled).toBe(true);
    expect(db.prepare('SELECT state FROM waitlist_fills WHERE id = ?').pluck().get(fill.id)).toBe('filled');

    const today = await todayFor(deps, OWNER);
    expect(today.booked.from_waitlist).toBe(1);
    expect(today.booked.items).toEqual([expect.objectContaining({ conversation_id: c.id, rescheduled: false, via: null })]);
  }, 30_000);

  // FD-65: a visit booked on a call is booked by phone; the count is of the bookings, a subset of the total.
  it('a visit booked on a call counts by phone', async () => {
    const { deps, db } = fresh();
    at(MON, '18:00');
    const call = openPatientConversation(db, { channel: 'voice', address: NADIA.phone ?? '', patient_id: NADIA.id }, SYSTEM).conversation;
    const text = inbound(db, 'Book me in', BRAM.phone ?? undefined);
    updateConversation(db, text.id, { patient_id: BRAM.id }, SYSTEM);
    const callBooking = addEvent(db, call.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: false, via: 'hours' }, ASSISTANT);
    // A recall workflow's call books through wf:recall on a voice thread: by phone and from recall.
    at(MON, '18:10');
    addEvent(db, call.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: true, via: 'wf:recall' }, { kind: 'workflow', key: 'recall' });
    at(MON, '18:20');
    const textBooking = addEvent(db, text.id, 'visit_booked', { appointment_id: 'apt_t2', rescheduled: false, via: 'hours' }, ASSISTANT);
    // A staff booking on the call's thread is not the assistant's, so not counted.
    addEvent(db, call.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: true, via: null }, { kind: 'staff', id: seedAgent(db, { first_name: 'Ilka', last_name: 'Fenmore' }).id });
    at(TUE, '09:00');

    const { booked } = await todayFor(deps, OWNER);
    expect(booked).toMatchObject({ total: 3, by_phone: 2, from_recall: 1, moved: 1 });
    expect(booked.items.find((b) => b.at === callBooking.at)).toMatchObject({ conversation_id: call.id, channel: 'voice' });
    expect(booked.items.find((b) => b.at === textBooking.at)).toMatchObject({ conversation_id: text.id, channel: 'sms' });
    expect(booked.items.filter((b) => b.channel === 'voice')).toHaveLength(booked.by_phone);
  });

  // FD-65: FD-64 hands a missed call off with via `missed_call` and a voicemail with `voicemail`.
  it('missed calls and voicemails read as such in Needs a person', async () => {
    const { deps, db, front } = fresh();
    at(TUE, '09:00');
    const needing = (via: string, address: string): number => {
      recordInbound(db, { channel: 'voice', address, body: 'Hello?', provider_message_id: `t-${(seq += 1)}`, kind: 'call_turn' });
      const id = openPatientConversation(db, { channel: 'voice', address }, SYSTEM).conversation.id;
      handOff(db, id, front.id, via, 'front_office');
      return id;
    };
    const missed = needing('missed_call', '+16025550171');
    const voicemail = needing('voicemail', '+16025550172');
    const { needs } = await todayFor(deps, OWNER);
    expect(needs.items.map((n) => [n.conversation_id, n.reason])).toEqual([
      [missed, 'Missed call'],
      [voicemail, 'Voicemail'],
    ]);
  });

  it('from_recall counts visit_booked via wf:recall, not every booking', async () => {
    const { deps, db } = fresh();
    at(MON, '18:00');
    const nadia = inbound(db, 'Yes, Tuesday works', NADIA.phone ?? undefined);
    updateConversation(db, nadia.id, { patient_id: NADIA.id }, SYSTEM);
    const bram = inbound(db, 'Book me in', BRAM.phone ?? undefined);
    updateConversation(db, bram.id, { patient_id: BRAM.id }, SYSTEM);
    const recall: ConversationActor = { kind: 'workflow', key: 'recall' };
    addEvent(db, nadia.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: false, via: 'wf:recall' }, recall);
    addEvent(db, bram.id, 'visit_booked', { appointment_id: 'apt_t2', rescheduled: false, via: 'wf:recall' }, recall);
    // Not from recall: another workflow's, a scenario's, the waitlist's fill and a booking with no source.
    addEvent(db, nadia.id, 'visit_booked', { appointment_id: 'apt_t1', rescheduled: true, via: 'wf:balance_reminders' }, { kind: 'workflow', key: 'balance_reminders' });
    addEvent(db, bram.id, 'visit_booked', { appointment_id: 'apt_t2', rescheduled: true, via: 'hours' }, ASSISTANT);
    addEvent(db, bram.id, 'visit_booked', { appointment_id: 'apt_t2', rescheduled: false, via: 'cancellation_fill' }, WAITLIST);
    at(TUE, '09:00');

    const { booked } = await todayFor(deps, OWNER);
    expect(booked).toMatchObject({ total: 5, from_recall: 2, from_waitlist: 1, moved: 2 });
  });

  it("a held emergency keeps its reason through a later hand-off; once it is answered the latest hand-off's label returns", async () => {
    const { deps, db, billing } = fresh();
    const clinical = createTeam(db, { key: 'clinical', name: 'Clinical' });
    const emergency = GUARDRAIL_CARDS.find((c) => c.id === 'emergency')?.title;
    const money = GUARDRAIL_CARDS.find((c) => c.id === 'money')?.title;
    expect([emergency, money]).toEqual(['Emergencies', 'Money']);
    const reasonOf = async (id: number): Promise<string | null | undefined> => (await todayFor(deps, OWNER)).needs.items.find((n) => n.conversation_id === id)?.reason;

    at(TUE, '09:00');
    const held = inbound(db, 'My face is swelling and I have a fever');
    handOff(db, held.id, clinical.id, 'card:emergency', 'clinical', 'urgent');
    expect(await reasonOf(held.id)).toBe(emergency);
    // A money question while the emergency waits: the hand-off sets the team and priority back, the reason stays.
    at(TUE, '09:05');
    handOff(db, held.id, billing.id, 'card:money');
    expect(await reasonOf(held.id)).toBe(emergency);
    // A conversation with no emergency still reads its latest hand-off.
    const plain = inbound(db, 'What does a crown cost?');
    handOff(db, plain.id, billing.id, 'card:insurance');
    at(TUE, '09:06');
    handOff(db, plain.id, billing.id, 'card:money');
    expect(await reasonOf(plain.id)).toBe(money);

    // Staff answer the emergency. A money hand-off after that is the reason again.
    at(TUE, '09:10');
    reply(db, held.id, { kind: 'staff', id: seedAgent(db, { first_name: 'Ilka', last_name: 'Fenmore' }).id });
    at(TUE, '09:15');
    handOff(db, held.id, billing.id, 'card:insurance');
    expect(await reasonOf(held.id)).toBe(GUARDRAIL_CARDS.find((c) => c.id === 'insurance')?.title);
  });

  it('todayFor carries the greeting, exceptions, tasks, engines, pause and demo state beside the rest', async () => {
    const { deps } = fresh();
    at(TUE, '09:00');
    const today = await todayFor(deps, OWNER);
    expect(Object.keys(today).sort()).toEqual(
      ['booked', 'callbacks', 'date', 'demo', 'engines', 'exceptions', 'greeting', 'handled', 'history_notice', 'huddle', 'huddle_at', 'needs', 'now', 'office', 'open_time', 'outreach', 'reports', 'since', 'viewer_first_name', 'workflow_tasks'],
    );
  });

  it("via reads as the scenario's title, the card's title or the fixed reason", () => {
    const { db } = fresh();
    expect(viaLabel(db, 'hours')).toBe('Hours, location and FAQ');
    expect(viaLabel(db, 'card:money')).toBe('Money');
    expect(viaLabel(db, 'card:clinical')).toBe('Clinical');
    expect(viaLabel(db, 'language')).toBe('Language not supported');
    expect(viaLabel(db, 'blocked_reply')).toBe('Reply held by a guardrail');
    expect(viaLabel(db, 'reply_cap')).toBe('Reply limit reached');
    expect(viaLabel(db, 'failed')).toBe('Assistant error');
    // Anything else reads as nothing: an unknown card or scenario, a waitlist fill, no via at all.
    expect(viaLabel(db, 'card:unknown')).toBeNull();
    expect(viaLabel(db, 'card:')).toBeNull();
    expect(viaLabel(db, 'no_such_scenario')).toBeNull();
    expect(viaLabel(db, 'cancellation_fill')).toBeNull();
    expect(viaLabel(db, null)).toBeNull();
  });

  it("via wf:<key> reads as the workflow's name", () => {
    at(TUE, '10:00');
    const { db } = fresh();
    const settings = { audience: { key: 'test_recall', params: {} }, steps: [], exit_on: [], on_exhausted: null, daily_cap: 5 };
    insertWorkflow(db, { key: 'recall_six', name: 'Six-month recall', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, settings, SYSTEM);
    expect(viaLabel(db, 'wf:recall_six')).toBe('Six-month recall');
    // A workflow that is not there reads as nothing, and a scenario's key is still a scenario's.
    expect(viaLabel(db, 'wf:no_such_workflow')).toBeNull();
    expect(viaLabel(db, 'wf:')).toBeNull();
    expect(viaLabel(db, 'hours')).toBe('Hours, location and FAQ');
  });
});
