import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, fakeChatModel, makeDeps, seedAgent, testEnv, type CapturedLog, type FakeChatModel, type TestDeps } from '../../test/helpers.js';
import { createAssistantEngine, loadSubject, type AssistantEngine } from '../assistant/engine.js';
import type { Classification } from '../assistant/classify.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { fixedText } from '../assistant/texts.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type CallbackHours, type Channel, type ConversationRow, type CrmPatientRow, type TurnResult } from '../contracts.js';
import { getConversation, listEvents, recordInbound, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { addToDemoAllowlist } from '../gate/allowlist.js';
import { sendReply } from '../inbox/actions.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { PatientNote } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { bookCallback, saveCallbackHours } from './book.js';
import { createCallbackOffer, createCallbackResponder } from './offers.js';
import { CALLBACK_TEXT_KEYS, callbackText } from './texts.js';

const TODAY = '2026-11-10'; // a Tuesday; the practice is open 07:30–16:30, the send window 08:00–19:00
const TOMORROW = '2026-11-11';
const phx = (date: string, time: string): string => zonedInstant(date, time, PRACTICE_TIME_ZONE).toISOString();
const HUMAN = DEFAULT_ASSISTANT_SETTINGS.human_name;
const MONEY = 'How much does a crown cost?';
let clockMs = Date.parse(phx(TODAY, '10:00'));

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Sent {
  channel: Channel;
  to: string;
  body: string;
}

interface Rig {
  mocks: RunningMocks;
  deps: TestDeps;
  db: Db;
  file: string;
  engine: AssistantEngine;
  sent: Sent[];
  log: CapturedLog;
}

/** The gate's registry with fake providers (voice included); the gate stays the one that asks. */
function withFakes(inner: ChannelRegistry, sent: Sent[]): ChannelRegistry {
  const fake = (channel: Channel): ChannelProvider => ({
    channel,
    integrationId: 0,
    from: channel === 'email' ? 'frontdesk@example.com' : '+16025550100',
    async send(to, content) {
      sent.push({ channel, to, body: content.body });
      return { provider_message_id: `${channel}_${sent.length}` };
    },
  });
  const providers: Partial<Record<Channel, ChannelProvider>> = { sms: fake('sms'), email: fake('email'), webchat: fake('webchat'), voice: fake('voice') };
  return { forChannel: (c) => providers[c] ?? inner.forChannel(c), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

/** Billing calls back 13:00–14:00 today and tomorrow, one call a slot, 30 minutes ahead. */
const BILLING_HOURS: CallbackHours = {
  teams: { billing: { days: { tue: [['13:00', '14:00']], wed: [['13:00', '14:00']] }, per_slot: 1 } },
  lead_minutes: 30,
};

async function rig(o: { hours?: CallbackHours | null } = {}): Promise<Rig> {
  clockMs = Date.parse(phx(TODAY, '10:00'));
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const log = captureLogger();
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const { deps, tmp } = makeDeps({ env, log: log.log });
  const real = deps.connectors;
  cleanups.push(async () => {
    await real.close();
    tmp.cleanup();
  });
  seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(deps)).ok).toBe(true);
  const sent: Sent[] = [];
  deps.channels = withFakes(deps.channels, sent);
  for (const [key, name] of [
    ['front_office', 'Front office'],
    ['billing', 'Billing'],
    ['clinical', 'Clinical'],
  ] as const) {
    createTeam(tmp.db, { key, name });
  }
  upsertScenario(
    tmp.db,
    ScenarioInput.parse({
      key: 'hours',
      title: 'Hours, location and FAQ',
      when_applies: 'The patient asks when the practice is open or who they will see.',
      steps: '1. Answer from the practice facts.',
      policy: 'auto',
      team_key: 'front_office',
    }),
  );
  if (o.hours !== null) saveCallbackHours(tmp.db, o.hours ?? BILLING_HOURS);
  const engine = createAssistantEngine(deps);
  deps.assistant = engine;
  deps.handoffOffers = [createCallbackOffer(deps)];
  deps.replyResponders = [createCallbackResponder(deps)];
  return { mocks, deps, db: tmp.db, file: tmp.file, engine, sent, log };
}

// ───────────── the scripted model ─────────────

const FLAGS: Classification['flags'] = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };

function scripted(classify: Partial<Classification> = {}, reply = "We're open weekdays 7:30 AM to 4:30 PM."): FakeChatModel {
  return fakeChatModel(async (req) => {
    const system = req.messages[0]?.content ?? '';
    if (system.startsWith('You sort the new messages')) {
      return { content: JSON.stringify({ scenario_key: null, confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Wants help.', ...classify }), tool_calls: [] };
    }
    if (system.startsWith('You check a reply')) {
      return { content: JSON.stringify({ price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false }), tool_calls: [] };
    }
    return { content: reply, tool_calls: [] };
  });
}
const classifyCalls = (m: FakeChatModel) => m.requests.filter((r) => (r.messages[0]?.content ?? '').startsWith('You sort the new messages'));

// ───────────── patients, turns and rows ─────────────

/** Patients on file for one number each, English-speaking, with no name like the human contact's. */
function patient(r: Rig, skip = 0): CrmPatientRow {
  const rows = r.db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND preferred_language = 'en'
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`,
    )
    .all() as CrmPatientRow[];
  const p = rows.filter((x) => x.first_name !== HUMAN)[skip];
  if (!p?.phone) throw new Error('no such patient in the dataset');
  return p;
}

function writes(r: Rig, address: string, body: string, channel: Channel = 'sms'): number {
  clockMs += 1_000;
  return recordInbound(r.db, { channel, address, body }).conversation.id;
}

async function turn(r: Rig, id: number): Promise<TurnResult> {
  clockMs += 1_000;
  return r.engine.runTurn(id, { signal: new AbortController().signal });
}

const row = (r: Rig, id: number): ConversationRow => getConversation(r.db, id) as ConversationRow;
const sentTo = (r: Rig, to: string): string[] => r.sent.filter((s) => s.to === to).map((s) => s.body);
interface OfferRow {
  id: number;
  conversation_id: number;
  team_key: string;
  slots: string;
  lang: string;
  phone: string;
  state: string;
}
const offers = (r: Rig) =>
  (r.db.prepare('SELECT id, conversation_id, team_key, slots, lang, phone, state FROM callback_offers ORDER BY id').all() as OfferRow[]).map((o) => ({
    ...o,
    slots: JSON.parse(o.slots) as string[],
  }));
const callbacks = (r: Rig) => r.db.prepare('SELECT * FROM callbacks ORDER BY id').all() as Record<string, unknown>[];
const notesOf = (r: Rig, patientId: string) => r.mocks.store.list<PatientNote>('patient_note').filter((n) => n.patient_id === patientId);
const sendLog = (r: Rig, id: number) =>
  r.db.prepare('SELECT kind, outcome, author_kind, message_id FROM send_log WHERE conversation_id = ? ORDER BY id').all(id) as {
    kind: string;
    outcome: string;
    author_kind: string;
  }[];
const handoffStep = (t: TurnResult) => t.steps.find((s) => s.kind === 'handoff')?.detail as Record<string, unknown> | undefined;

const say = (key: (typeof CALLBACK_TEXT_KEYS)[number], a?: string, b?: string, o: { voice?: boolean; lang?: 'en' | 'es' } = {}) =>
  callbackText(key, o.lang ?? 'en', { humanName: HUMAN, ...(a ? { a } : {}), ...(b ? { b } : {}) }, { voice: o.voice === true });
const OFFER_TODAY = say('OFFER_TWO', 'today at 1:00 PM', 'today at 1:15 PM');

/** A staff booking of a billing slot on another patient's thread (FD-65's road): it fills the slot. */
async function takeSlot(r: Rig, at: string, skip = 5): Promise<void> {
  const other = patient(r, skip);
  const thread = recordInbound(r.db, { channel: 'sms', address: other.phone!, body: 'Hello' }).conversation.id;
  await bookCallback(r.deps, { conversation_id: thread, team_key: 'billing', at, phone: other.phone!, patient_id: null, source: 'staff' }, { kind: 'system' });
}

describe('callback offers', () => {
  it('a money question offers the next two callback times instead of the holding message', async () => {
    const r = await rig();
    const model = scripted();
    r.deps.chatModel = model;
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    const t = await turn(r, id);
    expect(t.outcome).toBe('handed_off');
    // One request: the classifier behind the money card, asked with no scenarios for its emergency flag (FD-109).
    expect(model.requests.map((q) => (q.messages[0]?.content ?? '').startsWith('You sort the new messages') && (q.messages[0]?.content ?? '').includes('\nScenarios:\n- (none)\n'))).toEqual([true]);
    expect(OFFER_TODAY).toBe(
      `I can't give prices or payment details by text, but ${HUMAN} can call you to go over them. Reply 1 for today at 1:00 PM or 2 for today at 1:15 PM.`,
    );
    expect(sentTo(r, p.phone!)).toEqual([OFFER_TODAY]);
    expect(t.reply).toBe(OFFER_TODAY);
    expect(handoffStep(t)).toMatchObject({ team: 'billing', via: 'card:money' });
    expect(offers(r)).toEqual([
      { id: 1, conversation_id: id, team_key: 'billing', slots: [phx(TODAY, '13:00'), phx(TODAY, '13:15')], lang: 'en', phone: p.phone, state: 'open' },
    ]);
    expect(callbacks(r)).toEqual([]);
    // The log names the offer, never the number or the words.
    expect(r.log.lines().filter((l) => l.msg === 'callback offer')).toEqual([expect.objectContaining({ conversation_id: id, offer_id: 1, state: 'open' })]);
    expect(r.log.text()).not.toContain(p.phone!.slice(2));
  });

  it('with no open time the holding message goes out as before', async () => {
    const holding = fixedMessage('money_holding', 'en', { humanName: HUMAN });
    // No callback hours at all.
    const r = await rig({ hours: null });
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    const t = await turn(r, id);
    expect(t.outcome).toBe('handed_off');
    expect(sentTo(r, p.phone!)).toEqual([holding]);
    expect(handoffStep(t)).toMatchObject({ team: 'billing', message: 'money_holding' });
    expect(offers(r)).toEqual([]);
    // The hand-off's reply promise stands.
    expect(row(r, id).promise_kind).not.toBe('callback');

    // Hours, but today's only slot is taken and the next open day has none.
    saveCallbackHours(r.db, { teams: { billing: { days: { tue: [['13:00', '13:15']] }, per_slot: 1 } }, lead_minutes: 30 });
    await takeSlot(r, phx(TODAY, '13:00'));
    const q = patient(r, 1);
    const other = writes(r, q.phone!, MONEY);
    await turn(r, other);
    expect(sentTo(r, q.phone!)).toEqual([holding]);
    expect(offers(r)).toEqual([]);
  });

  it('a second money question repeats the open offer', async () => {
    const r = await rig();
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    await turn(r, id);
    writes(r, p.phone!, 'And how much is a filling?');
    await turn(r, id);
    expect(sentTo(r, p.phone!)).toEqual([OFFER_TODAY, OFFER_TODAY]);
    expect(offers(r).map((o) => o.state)).toEqual(['open']);

    // Once a slot it offered is taken, the next money question offers fresh times and replaces it.
    await takeSlot(r, phx(TODAY, '13:00'));
    writes(r, p.phone!, 'What about a bridge, what does that cost?');
    await turn(r, id);
    expect(sentTo(r, p.phone!).at(-1)).toBe(say('OFFER_TWO', 'today at 1:15 PM', 'today at 1:30 PM'));
    expect(offers(r).map((o) => [o.state, o.slots])).toEqual([
      ['replaced', [phx(TODAY, '13:00'), phx(TODAY, '13:15')]],
      ['open', [phx(TODAY, '13:15'), phx(TODAY, '13:30')]],
    ]);
  });

  it('picking a time books the callback, notes Dentrix and sets the callback promise on the item and the conversation', async () => {
    const r = await rig();
    const model = scripted();
    r.deps.chatModel = model;
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    await turn(r, id);
    writes(r, p.phone!, '2');
    const t = await turn(r, id);
    expect(t.outcome).toBe('replied');
    // The one request is the first turn's classifier behind the money card (FD-109): the pick asked none.
    expect(model.requests.map((q) => (q.messages[0]?.content ?? '').startsWith('You sort the new messages') && (q.messages[0]?.content ?? '').includes('\nScenarios:\n- (none)\n'))).toEqual([true]);
    const booked = say('BOOKED', 'today at 1:15 PM');
    expect(booked).toBe(`Thanks — ${HUMAN} will call you today at 1:15 PM at this number.`);
    expect(sentTo(r, p.phone!)).toEqual([OFFER_TODAY, booked]);
    expect(t.steps.find((s) => s.kind === 'responder')?.detail).toEqual({ key: 'callback_pick', detail: { offer_id: 1, callback_id: 1, result: 'booked' } });

    const at = phx(TODAY, '13:15');
    const [cb] = callbacks(r);
    expect(cb).toMatchObject({ id: 1, offer_id: 1, source: 'offer', conversation_id: id, team_key: 'billing', at, patient_id: p.id, phone: p.phone, state: 'booked', outcome: null, note_state: 'written', outcome_note_state: 'none', done_by: null });
    expect(offers(r).map((o) => o.state)).toEqual(['picked']);

    const item = row(r, cb!.item_id as number);
    expect(item).toMatchObject({ kind: 'operations', ops_type: 'callback', ops_ref: 'callback:1', title: 'Billing callback today at 1:15 PM', priority: 'normal', status: 'open' });
    expect(item.payload).toEqual({ callback_id: 1, patient_id: p.id, phone: p.phone, at });
    expect(r.db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(item.team_id)).toBe('billing');
    // The callback time is the promise on both: the hand-off's reply promise does not breach while the call waits.
    expect(item).toMatchObject({ promise_kind: 'callback', promise_due_at: at });
    expect(row(r, id)).toMatchObject({ promise_kind: 'callback', promise_due_at: at });

    expect(notesOf(r, p.id).map((n) => ({ text: n.text, author: n.author, category: n.category }))).toEqual([
      { text: 'Billing callback today at 1:15 PM', author: 'assistant', category: 'callback' },
    ]);
    // A second "2" has no open offer to answer: the normal turn runs.
    writes(r, p.phone!, '2');
    await turn(r, id);
    // The money card's classifier (FD-109), then the normal turn's.
    expect(classifyCalls(model)).toHaveLength(2);
    expect(callbacks(r)).toHaveLength(1);
  });

  it('a pick is read while the assistant is paused', async () => {
    const r = await rig();
    const model = scripted();
    r.deps.chatModel = model;
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    await turn(r, id);
    updateConversation(r.db, id, { assistant: 'paused', assistant_paused_until: new Date(clockMs + 3_600_000).toISOString() }, { kind: 'system' });
    writes(r, p.phone!, 'the first one');
    const t = await turn(r, id);
    expect(t.outcome).toBe('replied');
    // The one request is the first turn's classifier behind the money card (FD-109): the paused pick asked none.
    expect(model.requests.map((q) => (q.messages[0]?.content ?? '').startsWith('You sort the new messages') && (q.messages[0]?.content ?? '').includes('\nScenarios:\n- (none)\n'))).toEqual([true]);
    expect(sentTo(r, p.phone!)).toEqual([OFFER_TODAY, say('BOOKED', 'today at 1:00 PM')]);
    expect(callbacks(r).map((c) => [c.at, c.state])).toEqual([[phx(TODAY, '13:00'), 'booked']]);
    expect(row(r, id).assistant).toBe('paused');
  });

  it('a taken time offers the next ones', async () => {
    const r = await rig();
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    await turn(r, id);
    await takeSlot(r, phx(TODAY, '13:00'));
    writes(r, p.phone!, '1');
    const t = await turn(r, id);
    expect(t.outcome).toBe('replied');
    const taken = say('TAKEN_TWO', 'today at 1:15 PM', 'today at 1:30 PM');
    expect(taken).toBe('Sorry — that time was just taken. Reply 1 for today at 1:15 PM or 2 for today at 1:30 PM.');
    expect(sentTo(r, p.phone!)).toEqual([OFFER_TODAY, taken]);
    expect(offers(r).map((o) => [o.state, o.slots])).toEqual([
      ['replaced', [phx(TODAY, '13:00'), phx(TODAY, '13:15')]],
      ['open', [phx(TODAY, '13:15'), phx(TODAY, '13:30')]],
    ]);
    expect(callbacks(r).filter((c) => c.conversation_id === id)).toEqual([]);
    // The new offer books.
    writes(r, p.phone!, '1');
    await turn(r, id);
    expect(sentTo(r, p.phone!).at(-1)).toBe(say('BOOKED', 'today at 1:15 PM'));
    expect(callbacks(r).filter((c) => c.conversation_id === id).map((c) => c.at)).toEqual([phx(TODAY, '13:15')]);

    // A slot now too near (under 5 minutes) is gone too; with no other time, NONE and the offer expires.
    saveCallbackHours(r.db, { teams: { billing: { days: { tue: [['15:00', '15:15']] }, per_slot: 1 } }, lead_minutes: 30 });
    const q = patient(r, 1);
    const other = writes(r, q.phone!, MONEY);
    await turn(r, other);
    expect(sentTo(r, q.phone!)).toEqual([say('OFFER_ONE', 'today at 3:00 PM')]);
    clockMs = Date.parse(phx(TODAY, '14:56'));
    writes(r, q.phone!, '1');
    await turn(r, other);
    const none = say('NONE');
    expect(none).toBe(`Sorry — those times are no longer open. ${HUMAN} will call you as soon as possible.`);
    expect(sentTo(r, q.phone!).at(-1)).toBe(none);
    expect(offers(r).filter((o) => o.conversation_id === other).map((o) => o.state)).toEqual(['expired']);
    expect(callbacks(r).filter((c) => c.conversation_id === other)).toEqual([]);
  });

  it('two picks of the last place at once book once', async () => {
    const r = await rig({ hours: { teams: { billing: { days: { tue: [['13:00', '13:15']] }, per_slot: 1 } }, lead_minutes: 30 } });
    const [p, q] = [patient(r), patient(r, 1)];
    const a = writes(r, p.phone!, MONEY);
    const b = writes(r, q.phone!, MONEY);
    await turn(r, a);
    await turn(r, b);
    const one = say('OFFER_ONE', 'today at 1:00 PM');
    expect([sentTo(r, p.phone!), sentTo(r, q.phone!)]).toEqual([[one], [one]]);
    writes(r, p.phone!, '1');
    writes(r, q.phone!, '1');
    clockMs += 1_000;
    const turns = await Promise.all([a, b].map((id) => r.engine.runTurn(id, { signal: new AbortController().signal })));
    expect(turns.map((t) => t.outcome)).toEqual(['replied', 'replied']);
    const answers = [sentTo(r, p.phone!).at(-1), sentTo(r, q.phone!).at(-1)].sort();
    expect(answers).toEqual([say('NONE'), say('BOOKED', 'today at 1:00 PM')].sort());
    expect(callbacks(r)).toHaveLength(1);
  });

  it('two picks of the last place at once book once, from two connections', async () => {
    const r = await rig({ hours: { teams: { billing: { days: { tue: [['13:00', '13:15']] }, per_slot: 1 } }, lead_minutes: 30 } });
    const [p, q] = [patient(r), patient(r, 1)];
    const ids = [writes(r, p.phone!, MONEY), writes(r, q.phone!, MONEY)];
    for (const id of ids) await turn(r, id);
    for (const pt of [p, q]) writes(r, pt.phone!, '1');

    const gate = new Int32Array(new SharedArrayBuffer(4));
    const workers = ids.map(
      (id) => new Worker(new URL('./offers.race.worker.mjs', import.meta.url), { workerData: { file: r.file, conversationId: id, clockMs, start: gate.buffer } }),
    );
    const results = workers.map(
      (w) =>
        new Promise<{ reply?: string | null; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (m: unknown) => {
            if (m !== 'ready') resolve(m as { reply?: string | null; error?: string });
          });
        }),
    );
    // A worker that fails to start fails the test here, not by a timeout.
    await Promise.all(workers.map((w) => new Promise((resolve, reject) => (w.once('message', resolve), w.once('error', reject)))));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    const out = await Promise.all(results);
    expect(out.map((o) => o.error)).toEqual([undefined, undefined]);
    expect(out.map((o) => o.reply).sort()).toEqual([say('NONE'), say('BOOKED', 'today at 1:00 PM')].sort());
    expect(callbacks(r)).toHaveLength(1);
    expect(offers(r).map((o) => o.state).sort()).toEqual(['expired', 'picked']);
  });

  it('a conversation with no number to call gets the holding message', async () => {
    const r = await rig();
    const holding = fixedMessage('money_holding', 'en', { humanName: HUMAN });
    const id = writes(r, 'nobody@example.com', MONEY, 'email');
    expect(row(r, id).patient_id).toBeNull();
    await turn(r, id);
    expect(sentTo(r, 'nobody@example.com')).toEqual([holding]);
    expect(offers(r)).toEqual([]);

    // On a channel with no number, the linked patient's mobile from the mirror is the number to call.
    const p = patient(r);
    const linked = writes(r, 'linked@example.com', 'Hello', 'email');
    updateConversation(r.db, linked, { patient_id: p.id, identity: 'verified' }, { kind: 'system' });
    writes(r, 'linked@example.com', MONEY, 'email');
    await turn(r, linked);
    expect(sentTo(r, 'linked@example.com')).toEqual([OFFER_TODAY]);
    expect(offers(r).map((o) => [o.conversation_id, o.phone])).toEqual([[linked, p.phone]]);
  });

  it('a money question while a call back is booked repeats its time and makes no new offer, by text and on a call', async () => {
    const r = await rig();
    // By text: offer, pick, then another money question.
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    await turn(r, id);
    writes(r, p.phone!, '1');
    await turn(r, id);
    expect(sentTo(r, p.phone!).at(-1)).toBe(say('BOOKED', 'today at 1:00 PM'));
    writes(r, p.phone!, 'And how much is a filling?');
    const again = await turn(r, id);
    const repeated = say('BOOKED_AGAIN', 'today at 1:00 PM');
    expect(repeated).toBe(`${HUMAN} will call you today at 1:00 PM at this number to go over it.`);
    expect(again.outcome).toBe('handed_off');
    expect(sentTo(r, p.phone!)).toEqual([OFFER_TODAY, say('BOOKED', 'today at 1:00 PM'), repeated]);
    expect(offers(r).map((o) => o.state)).toEqual(['picked']);
    expect(callbacks(r)).toHaveLength(1);

    // On a call: spoken, the same sentence, and the same rule.
    const q = patient(r, 1);
    const voice = writes(r, q.phone!, MONEY, 'voice');
    const at = new Date(clockMs).toISOString();
    r.db
      .prepare(
        `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
         VALUES ('call_offer_2', ?, 'inbound', 'in_progress', 'agent', 'agent', 0, 0, 0, ?, ?, ?)`,
      )
      .run(voice, at, at, at);
    // The fake voice provider is not FD-63's mock: in fictional mode it speaks only to an allowlisted caller (rule 2).
    addToDemoAllowlist(r.db, { phone: q.phone!, label: 'Demo phone' }, null);
    await turn(r, voice);
    writes(r, q.phone!, 'The first one.', 'voice');
    await turn(r, voice);
    writes(r, q.phone!, 'Sorry, one more thing about the price.', 'voice');
    await turn(r, voice);
    const spoken = r.sent.filter((s) => s.channel === 'voice').map((s) => s.body);
    expect(spoken.at(-1)).toBe(say('BOOKED_AGAIN', 'today at 1:15 PM', undefined, { voice: true }));
    expect(spoken).toHaveLength(3);
    expect(offers(r).map((o) => o.state)).toEqual(['picked', 'picked']);
    expect(callbacks(r).map((c) => c.conversation_id)).toEqual([id, voice]);

    // A callback whose time has passed without an outcome does not hold the thread: the next question is offered times.
    clockMs = Date.parse(phx(TODAY, '13:30'));
    writes(r, p.phone!, 'What does a crown cost, again?');
    await turn(r, id);
    expect(sentTo(r, p.phone!).at(-1)).toBe(say('OFFER_TWO', 'tomorrow at 1:00 PM', 'tomorrow at 1:15 PM'));
  });

  it('a dry run offers but stores, books and notes nothing', async () => {
    const r = await rig();
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    const snapshot = () =>
      Object.fromEntries(['callback_offers', 'callbacks', 'conversations', 'conversation_events', 'send_log'].map((tb) => [tb, r.db.prepare(`SELECT * FROM ${tb} ORDER BY rowid`).all()]));
    const dry = () => r.engine.runDry(loadSubject(r.db, id), { signal: new AbortController().signal });

    const before = snapshot();
    const offered = await dry();
    expect(offered.reply).toBe(OFFER_TODAY);
    expect(snapshot()).toEqual(before);

    await turn(r, id);
    writes(r, p.phone!, '1');
    const held = snapshot();
    const sent = r.sent.length;
    const picked = await dry();
    expect(picked.reply).toBe(say('BOOKED', 'today at 1:00 PM'));
    expect(picked.steps.find((s) => s.kind === 'responder')?.detail).toEqual({ key: 'callback_pick', detail: { offer_id: 1, result: 'booked', dry_run: true } });
    expect(snapshot()).toEqual(held);
    expect(r.sent).toHaveLength(sent);
    expect(notesOf(r, p.id)).toEqual([]);
    // A dry pick of a taken slot answers with the next times, and still claims nothing.
    await takeSlot(r, phx(TODAY, '13:00'));
    const after = snapshot();
    expect((await dry()).reply).toBe(say('TAKEN_TWO', 'today at 1:15 PM', 'today at 1:30 PM'));
    expect(snapshot()).toEqual(after);
  });

  it('every callback text passes detectOutbound in both languages', () => {
    for (const lang of ['en', 'es'] as const) {
      const a = lang === 'en' ? 'today at 2:15 PM' : 'hoy a las 2:15 p. m.';
      const b = lang === 'en' ? 'tomorrow at 9:00 AM' : 'mañana a las 9:00 a. m.';
      for (const voice of [false, true]) {
        for (const key of CALLBACK_TEXT_KEYS) {
          for (const humanName of [HUMAN, '']) {
            const text = callbackText(key, lang, { humanName, a, b }, { voice });
            expect(text, `${key} ${lang}`).not.toMatch(/\{|\}/);
            expect(detectOutbound(text, { humanName }), `${key} ${lang} ${voice ? 'voice' : 'text'}`).toEqual([]);
          }
        }
      }
    }
    expect(callbackText('OFFER_TWO', 'es', { humanName: HUMAN, a: 'hoy a las 2:15 p. m.', b: 'mañana a las 9:00 a. m.' }, { voice: false })).toBe(
      `No puedo dar precios ni detalles de pago por mensaje, pero ${HUMAN} puede llamarle para revisarlos. Responda 1 para hoy a las 2:15 p. m. o 2 para mañana a las 9:00 a. m.`,
    );
    expect(callbackText('NONE', 'en', { humanName: '' }, { voice: false })).toBe('Sorry — those times are no longer open. Our team will call you as soon as possible.');
  });

  it('on a voice conversation the offer is worded for a call and a spoken pick books it', async () => {
    const r = await rig();
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY, 'voice');
    // A voice message exists only during a call (FD-64): a live agent call holds the thread through both turns.
    const at = new Date(clockMs).toISOString();
    r.db
      .prepare(
        `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
         VALUES ('call_offer_1', ?, 'inbound', 'in_progress', 'agent', 'agent', 0, 0, 0, ?, ?, ?)`,
      )
      .run(id, at, at, at);
    // The fake voice provider is not FD-63's mock: in fictional mode it speaks only to an allowlisted caller (rule 2).
    addToDemoAllowlist(r.db, { phone: p.phone!, label: 'Demo phone' }, null);
    await turn(r, id);
    const spoken = say('OFFER_TWO', 'today at 1:00 PM', 'today at 1:15 PM', { voice: true });
    expect(spoken).toBe(
      `I can't give prices or payment details on this call, but ${HUMAN} can call you back to go over them. Say one for today at 1:00 PM, or two for today at 1:15 PM.`,
    );
    expect(r.sent.filter((s) => s.channel === 'voice').map((s) => s.body)).toEqual([spoken]);
    writes(r, p.phone!, 'The second one.', 'voice');
    await turn(r, id);
    expect(r.sent.filter((s) => s.channel === 'voice').map((s) => s.body)).toEqual([spoken, say('BOOKED', 'today at 1:15 PM')]);
    expect(callbacks(r).map((c) => [c.conversation_id, c.at, c.phone])).toEqual([[id, phx(TODAY, '13:15'), p.phone]]);
  });

  it("an offer that fails keeps the money card's holding message and its Billing hand-off", async () => {
    const r = await rig();
    r.db.exec("CREATE TRIGGER callback_offers_refuse BEFORE INSERT ON callback_offers BEGIN SELECT RAISE(ABORT, 'refused'); END;");
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    const t = await turn(r, id);
    const holding = fixedMessage('money_holding', 'en', { humanName: HUMAN });
    expect(sentTo(r, p.phone!)).toEqual([holding]);
    expect(sentTo(r, p.phone!)).not.toContain(fixedText('fallback_ack', 'en'));
    // The money card routes to Billing and does not pause the assistant (FD-27's card).
    expect(t.steps.filter((s) => s.kind === 'handoff').map((s) => s.detail)).toEqual([
      { team: 'billing', priority: 'normal', paused: false, message: 'money_holding', via: 'card:money' },
    ]);
    expect(t.outcome).toBe('handed_off');
    expect(t.steps.filter((s) => s.kind === 'error')).toEqual([]);
    expect(offers(r)).toEqual([]);
    expect(r.log.lines().filter((l) => l.msg === 'callback offer failed')).toEqual([
      expect.objectContaining({ conversation_id: id, err_class: 'SqliteError' }),
    ]);
  });

  it('a dry run on an unsaved subject offers the times and writes nothing', async () => {
    const r = await rig();
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    const saved = loadSubject(r.db, id);
    // FD-34's Playground holds a subject with no row: its conversation id is the negative session id.
    const twin = { ...saved, conversation: { ...saved.conversation, id: -1 }, history: saved.history.map((m) => ({ ...m, conversation_id: -1 })) };
    const snapshot = () =>
      Object.fromEntries(['callback_offers', 'callbacks', 'conversations', 'conversation_events', 'send_log'].map((tb) => [tb, r.db.prepare(`SELECT * FROM ${tb} ORDER BY rowid`).all()]));
    const before = snapshot();
    const dry = await r.engine.runDry(twin, { signal: new AbortController().signal });
    expect(dry.reply).toBe(OFFER_TODAY);
    expect(dry.steps.filter((s) => s.kind === 'error')).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(r.db.prepare('SELECT count(*) FROM callback_offers').pluck().get()).toBe(0);
    expect(r.db.prepare('SELECT count(*) FROM callbacks').pluck().get()).toBe(0);
    expect(r.sent).toEqual([]);
  });

  it('a pick beside anything else goes to the normal turn', async () => {
    const r = await rig();
    const p = patient(r);
    const id = writes(r, p.phone!, MONEY);
    await turn(r, id);
    const model = scripted({ scenario_key: 'hours' }, 'Our hygienist Marisol sees patients on Tuesdays.');
    r.deps.chatModel = model;
    writes(r, p.phone!, '1');
    writes(r, p.phone!, 'is that with Marisol?');
    const t = await turn(r, id);
    expect(classifyCalls(model)).toHaveLength(1);
    expect(t.steps.find((s) => s.kind === 'responder')).toBeUndefined();
    expect(callbacks(r)).toEqual([]);
    expect(offers(r).map((o) => o.state)).toEqual(['open']);

    // Two different picks: the responder reads every text, so this is not handled either.
    writes(r, p.phone!, '1');
    writes(r, p.phone!, '2');
    const differing = await turn(r, id);
    expect(differing.steps.find((s) => s.kind === 'responder')).toBeUndefined();
    expect(classifyCalls(model)).toHaveLength(2);
    expect(callbacks(r)).toEqual([]);
    expect(offers(r).map((o) => o.state)).toEqual(['open']);

    // A pick that comes last, after a question.
    writes(r, p.phone!, 'is that with Marisol?');
    writes(r, p.phone!, '1');
    const lastPick = await turn(r, id);
    expect(lastPick.steps.find((s) => s.kind === 'responder')).toBeUndefined();
    expect(classifyCalls(model)).toHaveLength(3);
    expect(callbacks(r)).toEqual([]);
    expect(offers(r).map((o) => o.state)).toEqual(['open']);

    writes(r, p.phone!, '1');
    writes(r, p.phone!, '1!');
    const picked = await turn(r, id);
    expect(picked.steps.find((s) => s.kind === 'responder')?.detail).toMatchObject({ key: 'callback_pick', detail: { result: 'booked' } });
    expect(callbacks(r).map((c) => c.at)).toEqual([phx(TODAY, '13:00')]);
    expect(classifyCalls(model)).toHaveLength(3);
  });

  describe('rule 3: every callback text goes out as the assistant reply', () => {
    /** 19:30 on Tuesday: after the send window; billing's next slots are tomorrow's. */
    async function evening(): Promise<{ r: Rig; p: CrmPatientRow; id: number }> {
      const r = await rig();
      clockMs = Date.parse(phx(TODAY, '19:30'));
      const p = patient(r);
      const id = writes(r, p.phone!, MONEY);
      await turn(r, id);
      return { r, p, id };
    }
    const OFFER_TOMORROW = say('OFFER_TWO', 'tomorrow at 1:00 PM', 'tomorrow at 1:15 PM');

    it("the offer goes out as the money card's reply outside the send window", async () => {
      const { r, p, id } = await evening();
      expect(sentTo(r, p.phone!)).toEqual([OFFER_TOMORROW]);
      expect(sendLog(r, id)).toEqual([expect.objectContaining({ kind: 'reply', outcome: 'sent', author_kind: 'assistant' })]);
    });

    it('a pick outside the send window while paused is answered as a reply', async () => {
      const { r, p, id } = await evening();
      updateConversation(r.db, id, { assistant: 'paused', assistant_paused_until: new Date(clockMs + 3_600_000).toISOString() }, { kind: 'system' });
      clockMs = Date.parse(phx(TODAY, '19:40'));
      writes(r, p.phone!, '1');
      const t = await turn(r, id);
      expect(t.outcome).toBe('replied');
      const booked = say('BOOKED', 'tomorrow at 1:00 PM');
      expect(sentTo(r, p.phone!)).toEqual([OFFER_TOMORROW, booked]);
      expect(sendLog(r, id)).toEqual([
        expect.objectContaining({ kind: 'reply', outcome: 'sent', author_kind: 'assistant' }),
        expect.objectContaining({ kind: 'reply', outcome: 'sent', author_kind: 'assistant' }),
      ]);
      expect(callbacks(r).map((c) => c.at)).toEqual([phx(TOMORROW, '13:00')]);
    });

    it('a staff reply after the offer and the booking stays a reply outside the send window', async () => {
      const { r, p, id } = await evening();
      clockMs = Date.parse(phx(TODAY, '19:40'));
      writes(r, p.phone!, '2');
      await turn(r, id);
      expect(sentTo(r, p.phone!)).toEqual([OFFER_TOMORROW, say('BOOKED', 'tomorrow at 1:15 PM')]);
      const staff = seedAgent(r.db, { first_name: 'Quill', last_name: 'Ardent', role: 'staff' });
      clockMs += 60_000;
      const { decision } = await sendReply(r.deps, id, { kind: 'staff', id: staff.id }, { body: 'Billing here: we will call you tomorrow.', client_ref: 'staff-evening-1' });
      expect(decision.outcome).toBe('sent');
      expect(sentTo(r, p.phone!)).toEqual([OFFER_TOMORROW, say('BOOKED', 'tomorrow at 1:15 PM'), 'Billing here: we will call you tomorrow.']);
      expect(sendLog(r, id).map((s) => [s.kind, s.outcome, s.author_kind])).toEqual([
        ['reply', 'sent', 'assistant'],
        ['reply', 'sent', 'assistant'],
        ['reply', 'sent', 'staff'],
      ]);
      expect(listEvents(r.db, id).some((e) => e.type === 'promise_set')).toBe(true);
    });
  });

  it('es: a money question while a callback is booked repeats its time in Spanish', async () => {
    const r = await rig();
    r.deps.chatModel = scripted({ language: 'es', flags: { ...FLAGS, money: true } });
    const p = patient(r);
    const id = writes(r, p.phone!, '¿Cuánto cuesta una limpieza dental?');
    await turn(r, id);
    writes(r, p.phone!, '1');
    await turn(r, id);
    writes(r, p.phone!, '¿Y cuánto cuesta un empaste?');
    await turn(r, id);
    const out = sentTo(r, p.phone!);
    expect(out.at(-1)).toBe(`${HUMAN} le llamará hoy a la 1:00 p. m. a este número para revisarlo.`);
  });
});
