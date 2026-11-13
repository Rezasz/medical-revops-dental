import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, verifyMockWebhook } from '../../integrations/contracts/mockProvider.js';
import { MockVoiceEvent, callDurationS } from '../../integrations/contracts/mockVoice.js';
import type { Patient, Practice } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import type { MockContext, MockModule } from '../app.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { createMessagingModule, listOutbox, simulateInboundSms } from '../messaging/module.js';
import { enqueueEvent, listVoiceOutbox, startDelivery, type Delivery } from '../messaging/outbox.js';
import {
  VoiceStateError,
  advanceCalls,
  agentForward,
  agentHangUp,
  agentSay,
  answerOutbound,
  callerHangsUp,
  callerSays,
  listMockCalls,
  newCallerNumber,
  placeOutboundCall,
  setCallee,
  setDesk,
  simulateInboundCall,
  type MockCall,
} from './calls.js';
import { createVoiceModule } from './module.js';

// A small node:http server stands in for the app: it records every delivery and answers with a scripted status.
interface Hit {
  path: string;
  headers: IncomingHttpHeaders;
  raw: string;
  status: number;
}

interface Receiver {
  base: string;
  hits: Hit[];
  close(): Promise<void>;
}

async function startReceiver(answer: (hit: Omit<Hit, 'status'>, index: number) => number = () => 200): Promise<Receiver> {
  const hits: Hit[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const partial = { path: req.url ?? '', headers: req.headers, raw: Buffer.concat(chunks).toString('utf8') };
      const status = answer(partial, hits.length);
      hits.push({ ...partial, status });
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}/webhooks`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const accepted = (r: Receiver): Hit[] => r.hits.filter((h) => h.status >= 200 && h.status < 300);
const header = (h: Hit, name: string): string | undefined => {
  const v = h.headers[name];
  return Array.isArray(v) ? v[0] : v;
};
const waitUntil = (fn: () => void): Promise<void> => vi.waitFor(fn, { timeout: 5000, interval: 10 });

const SECRET_VOICE = 'invented-voice-webhook-secret-for-tests-01';
const SECRET_SMS = 'invented-sms-webhook-secret-for-tests-0001';
const FROM = '+16025550142';
const TO = '+16025550100';
const AT = '2026-11-10T17:00:00.000Z';

let probeCtx: MockContext | undefined;
let voiceLoop: Delivery | undefined;

/** Stands in for the voice module: a delivery loop that drains `voice` only, over the same store as messaging. */
const voiceProbe: MockModule = {
  name: 'voiceprobe',
  secrets: ['MOCK_VOICE_WEBHOOK_SECRET'],
  register(app, ctx) {
    probeCtx = ctx;
    voiceLoop = startDelivery(ctx, {
      channels: ['voice'],
      retryDelaysMs: [25, 25, 25, 25],
      pollMs: 10,
      webhookSecret: () => ctx.secret('MOCK_VOICE_WEBHOOK_SECRET'),
    });
    app.addHook('onClose', async () => {
      await voiceLoop?.stop();
    });
  },
};

const open: { mocks: RunningMocks[]; receivers: Receiver[] } = { mocks: [], receivers: [] };
afterEach(async () => {
  setClockForTests(null);
  for (const m of open.mocks.splice(0)) await m.close();
  for (const r of open.receivers.splice(0)) await r.close();
  probeCtx = undefined;
  voiceLoop = undefined;
});

async function setupOutbox(answer?: Parameters<typeof startReceiver>[0]): Promise<{ m: RunningMocks; app: Receiver; ctx: MockContext }> {
  const app = await startReceiver(answer);
  open.receivers.push(app);
  const messaging = createMessagingModule({ retryDelaysMs: [25, 25, 25, 25], pollMs: 10 });
  const m = await startMocks({
    modules: [messaging, voiceProbe],
    env: { MOCKS_APP_WEBHOOK_BASE: app.base, MOCK_VOICE_WEBHOOK_SECRET: SECRET_VOICE, MOCK_SMS_WEBHOOK_SECRET: SECRET_SMS },
  });
  open.mocks.push(m);
  return { m, app, ctx: probeCtx as MockContext };
}

const status = (call_id: string, state: 'in_progress' | 'ended') =>
  ({
    type: 'voice.call.status',
    call_id,
    state,
    answered_by: 'agent',
    end_reason: state === 'ended' ? 'completed' : null,
    hung_up_by: state === 'ended' ? 'caller' : null,
    duration_s: state === 'ended' ? 3 : null,
    at: AT,
  }) as const;

describe('the outbox carries voice events beside the messaging ones', () => {
  it('a voice event is signed with the voice secret and posted to /voice/mock; sms keeps its own path and secret', async () => {
    const { app, ctx } = await setupOutbox();
    enqueueEvent(ctx, 'voice', status('call_a', 'in_progress'));
    simulateInboundSms(ctx, { from: FROM, to: TO, body: 'Hello.' });
    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
    const voice = accepted(app).find((h) => h.path.endsWith('/voice/mock'));
    const sms = accepted(app).find((h) => h.path.endsWith('/sms/mock'));
    expect(voice, 'a post to /voice/mock').toBeDefined();
    expect(sms, 'a post to /sms/mock').toBeDefined();
    const check = (h: Hit, secret: string): boolean =>
      verifyMockWebhook(secret, { signature: header(h, MOCK_SIGNATURE_HEADER), timestamp: header(h, MOCK_TIMESTAMP_HEADER) }, h.raw, Date.now()).ok;
    expect(check(voice as Hit, SECRET_VOICE)).toBe(true);
    expect(check(voice as Hit, SECRET_SMS)).toBe(false);
    expect(check(sms as Hit, SECRET_SMS)).toBe(true);
    expect(check(sms as Hit, SECRET_VOICE)).toBe(false);
    expect(MockVoiceEvent.parse(JSON.parse((voice as Hit).raw))).toMatchObject({ type: 'voice.call.status', call_id: 'call_a' });
  });

  it('a delivery loop drains only the channels it is given', async () => {
    // Only the voice probe is running here: messaging's loop is not, so an sms row must stay pending.
    const app = await startReceiver();
    open.receivers.push(app);
    const m = await startMocks({
      modules: [voiceProbe],
      env: { MOCKS_APP_WEBHOOK_BASE: app.base, MOCK_VOICE_WEBHOOK_SECRET: SECRET_VOICE },
    });
    open.mocks.push(m);
    const ctx = probeCtx as MockContext;
    simulateInboundSms(ctx, { from: FROM, to: TO, body: 'Hello.' });
    enqueueEvent(ctx, 'voice', status('call_a', 'in_progress'));
    await waitUntil(() => expect(accepted(app)).toHaveLength(1));
    // A second voice event goes out only on a later poll, by which time the first poll's look at sms is long over.
    enqueueEvent(ctx, 'voice', status('call_a', 'ended'));
    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
    expect(app.hits.map((h) => h.path)).toEqual([expect.stringMatching(/\/voice\/mock$/), expect.stringMatching(/\/voice\/mock$/)]);
    expect(listOutbox(ctx).map((e) => e.state)).toEqual(['pending']);
  });

  it('listOutbox returns messaging entries only, never a voice one', async () => {
    const app = await startReceiver();
    open.receivers.push(app);
    // No webhook base: nothing is posted, every row stays pending and listed.
    const m = await startMocks({ modules: [createMessagingModule(), voiceProbe], env: { MOCK_VOICE_WEBHOOK_SECRET: SECRET_VOICE } });
    open.mocks.push(m);
    const ctx = probeCtx as MockContext;
    enqueueEvent(ctx, 'voice', status('call_a', 'in_progress'));
    simulateInboundSms(ctx, { from: FROM, to: TO, body: 'Hello.' });
    enqueueEvent(ctx, 'voice', status('call_a', 'ended'));
    expect(listOutbox(ctx)).toHaveLength(1);
    expect(listOutbox(ctx).map((e) => e.channel)).toEqual(['sms']);
    expect(listOutbox(ctx, 'sms')).toHaveLength(1);
    expect(listOutbox(ctx, 'email')).toEqual([]);
    expect(listVoiceOutbox(ctx).map((e) => e.channel)).toEqual(['voice', 'voice']);
    expect(listVoiceOutbox(ctx).map((e) => (e.event.type === 'voice.call.status' ? e.event.state : null))).toEqual(['in_progress', 'ended']);
  });

  it('a call is delivered in order, and an event the app refuses is retried before the next goes', async () => {
    // The app refuses the first attempt of the first event; the second event must wait for it.
    const { app, ctx } = await setupOutbox((_hit, i) => (i === 0 ? 500 : 200));
    enqueueEvent(ctx, 'voice', status('call_a', 'in_progress'));
    enqueueEvent(ctx, 'voice', status('call_a', 'ended'));
    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
    expect(app.hits.map((h) => h.status)).toEqual([500, 200, 200]);
    const states = app.hits.map((h) => (JSON.parse(h.raw) as { state: string }).state);
    expect(states).toEqual(['in_progress', 'in_progress', 'ended']);
    // One event id across the retry.
    expect(JSON.parse(app.hits[0]?.raw ?? '{}')).toMatchObject({ event_id: (JSON.parse(app.hits[1]?.raw ?? '{}') as { event_id: string }).event_id });
  });
});

// ------------------------------------------------------------------------------------------------ the state machine
// A fake clock drives every deadline, and `advanceCalls` is called by hand: the module's own timer is set so slow it
// never runs, so a test sees each step happen exactly when it asks for it.

const PRACTICE_PHONE = '+16025550100';
const CALLER = '+14805550177';
const PATIENT_PHONE = '+16025550142';
const T0 = Date.UTC(2026, 10, 10, 17, 0, 0);
const T = { decideMs: 10_000, deskAnswerMs: 3_000, deskRingMs: 20_000, ringMs: 30_000, scriptDelayMs: 1_500, maxCallMs: 900_000 };

let clock = T0;

function patientDoc(id: string, first: string, last: string, dob: string, phone: string | null): Patient {
  return {
    id,
    first_name: first,
    last_name: last,
    date_of_birth: dob,
    phone,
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
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

const PATIENTS = [
  patientDoc('pat_1', 'Tessa', 'Brandt', '1987-03-04', PATIENT_PHONE),
  patientDoc('pat_2', 'Marcus', 'Oyelaran', '1990-11-23', '+14805550143'),
];

/** The Dentrix documents the voice module reads, with invented people: re-written after every reset like the real seed. */
const fixture: MockModule = {
  name: 'fixture',
  seed(ctx) {
    const practice: Practice = {
      name: 'Test Dental',
      time_zone: 'America/Phoenix',
      phone: PRACTICE_PHONE,
      email: 'frontdesk@example.com',
      address: { line1: '1 Test Way', city: 'Phoenix', state: 'AZ', zip: '85016' },
    };
    ctx.store.put('practice', 'practice', practice);
    for (const p of PATIENTS) ctx.store.put('patient', p.id, p);
  },
  register(_app, ctx) {
    this.seed?.(ctx);
  },
};

async function setupState(opts: Partial<typeof T> = {}, env: Record<string, string> = {}): Promise<{ m: RunningMocks; ctx: MockContext }> {
  clock = T0;
  setClockForTests(() => clock);
  const m = await startMocks({ modules: [fixture, createVoiceModule({ ...opts, pollMs: 3_600_000 })], env });
  open.mocks.push(m);
  return { m, ctx: m.ctx };
}

const tick = (ctx: MockContext, ms: number): void => {
  clock += ms;
  advanceCalls(ctx);
};

function only(ctx: MockContext): MockCall {
  const calls = listMockCalls(ctx);
  expect(calls).toHaveLength(1);
  return calls[0] as MockCall;
}

const events = (ctx: MockContext) => listVoiceOutbox(ctx).map((e) => e.event);
const kinds = (ctx: MockContext): string[] =>
  events(ctx).map((e) => (e.type === 'voice.call.status' ? `status:${e.state}:${e.answered_by ?? '-'}:${e.end_reason ?? '-'}` : e.type === 'voice.call.turn' ? `turn:${e.voicemail ? 'box' : 'live'}` : e.type));
const stateError = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    return err instanceof VoiceStateError ? err.code : `other:${(err as Error).constructor.name}`;
  }
  return undefined;
};
const dial = (ctx: MockContext, extra: Record<string, unknown> = {}): { id: string } =>
  placeOutboundCall(ctx, { from: PRACTICE_PHONE, to: PATIENT_PHONE, say: 'Hello, this is Test Dental.', ...extra });

describe('an inbound call', () => {
  it('rings, the first say answers it, and caller turns are posted in order', async () => {
    const { ctx } = await setupState();
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    let call = only(ctx);
    expect(call).toMatchObject({ id, direction: 'inbound', from: CALLER, to: PRACTICE_PHONE, state: 'ringing', desk: 'free', answered_by: null, turns: [] });
    expect(call.started_at).toBe(new Date(T0).toISOString());
    expect(events(ctx)).toEqual([expect.objectContaining({ type: 'voice.call.incoming', call_id: id, from: CALLER, to: PRACTICE_PHONE, desk: 'free', at: new Date(T0).toISOString() })]);

    clock += 2000;
    const said = agentSay(ctx, id, { text: 'Thanks for calling Test Dental.' });
    call = only(ctx);
    expect(call).toMatchObject({ state: 'in_progress', answered_by: 'agent', answered_at: new Date(clock).toISOString(), due_ms: null });
    expect(call.turns).toEqual([expect.objectContaining({ id: said.id, speaker: 'agent', text: 'Thanks for calling Test Dental.', voicemail: false })]);

    const first = callerSays(ctx, id, 'I need to move my cleaning.');
    clock += 1000;
    const second = callerSays(ctx, id, 'Sometime next week.');
    expect(first.id).not.toBe(second.id);
    // The app's own turn is not echoed; the caller's turns arrive after the answer, in the order they were spoken.
    expect(kinds(ctx)).toEqual(['voice.call.incoming', 'status:in_progress:agent:-', 'turn:live', 'turn:live']);
    const turns = events(ctx).filter((e) => e.type === 'voice.call.turn');
    expect(turns.map((e) => (e.type === 'voice.call.turn' ? e.text : ''))).toEqual(['I need to move my cleaning.', 'Sometime next week.']);
    expect(turns.map((e) => (e.type === 'voice.call.turn' ? e.turn_id : ''))).toEqual([first.id, second.id]);
    expect(only(ctx).turns.map((t) => t.speaker)).toEqual(['agent', 'caller', 'caller']);

    callerHangsUp(ctx, id);
    expect(only(ctx)).toMatchObject({ state: 'ended', end_reason: 'completed', hung_up_by: 'caller', ended_at: new Date(clock).toISOString() });
    expect(kinds(ctx).at(-1)).toBe('status:ended:agent:completed');
  });

  it('with no decision in decideMs goes to the desk; a free desk answers with no turns', async () => {
    const { ctx } = await setupState();
    simulateInboundCall(ctx, { from: CALLER });
    tick(ctx, T.decideMs - 1);
    expect(only(ctx).state).toBe('ringing');
    tick(ctx, 1);
    // Forwarded: still ringing, now a desk call, so the app can no longer answer it.
    expect(only(ctx)).toMatchObject({ state: 'ringing', answered_by: null });
    expect(stateError(() => agentSay(ctx, only(ctx).id, { text: 'Too late.' }))).toBe('not_in_progress');
    tick(ctx, T.deskAnswerMs - 1);
    expect(only(ctx).state).toBe('ringing');
    tick(ctx, 1);
    expect(only(ctx)).toMatchObject({ state: 'in_progress', answered_by: 'desk', turns: [] });
    expect(kinds(ctx)).toEqual(['voice.call.incoming', 'status:in_progress:desk:-']);

    // A desk call is never transcribed; its connected real time is what counts.
    expect(stateError(() => callerSays(ctx, only(ctx).id, 'Hello?'))).toBe('not_in_progress');
    tick(ctx, 4000);
    callerHangsUp(ctx, only(ctx).id);
    expect(only(ctx)).toMatchObject({ state: 'ended', desk_ms: 4000, duration_s: 4, turns: [] });
  });

  it('a busy desk rings out to the box; the message is a voicemail turn and ends the call', async () => {
    const { ctx } = await setupState();
    setDesk(ctx, 'busy');
    simulateInboundCall(ctx, { from: CALLER });
    expect(only(ctx).desk).toBe('busy');
    expect(events(ctx)[0]).toMatchObject({ type: 'voice.call.incoming', desk: 'busy' });
    tick(ctx, T.decideMs);
    tick(ctx, T.deskRingMs - 1);
    expect(only(ctx).state).toBe('ringing');
    tick(ctx, 1);
    expect(only(ctx)).toMatchObject({ state: 'in_progress', answered_by: 'voicemail' });
    callerSays(ctx, only(ctx).id, 'Please call me back about my appointment.');
    expect(only(ctx)).toMatchObject({ state: 'ended', end_reason: 'voicemail', hung_up_by: 'caller' });
    expect(only(ctx).turns).toEqual([expect.objectContaining({ speaker: 'caller', voicemail: true })]);
    expect(kinds(ctx)).toEqual(['voice.call.incoming', 'status:in_progress:voicemail:-', 'turn:box', 'status:ended:voicemail:voicemail']);
  });

  it('forwarded by the app while live, it goes to the desk the same way', async () => {
    const { ctx } = await setupState();
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    agentSay(ctx, id, { text: 'How can I help?' });
    agentForward(ctx, id);
    // While it is being put through the agent's line is dead and so is the caller's.
    expect(stateError(() => agentSay(ctx, id, { text: 'Hello?' }))).toBe('not_in_progress');
    expect(stateError(() => callerSays(ctx, id, 'Hello?'))).toBe('not_in_progress');
    tick(ctx, T.deskAnswerMs);
    expect(only(ctx)).toMatchObject({ state: 'in_progress', answered_by: 'desk' });
    expect(kinds(ctx)).toEqual(['voice.call.incoming', 'status:in_progress:agent:-', 'status:in_progress:desk:-']);
    agentHangUp(ctx, id);
    expect(only(ctx)).toMatchObject({ state: 'ended', hung_up_by: 'practice', end_reason: 'completed' });
    // The agent's one turn and nothing else is in the words; the desk time is real time.
    expect(only(ctx).turns).toHaveLength(1);
  });

  it('a call left to the busy desk after the agent forwarded it reaches the box', async () => {
    const { ctx } = await setupState();
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    agentSay(ctx, id, { text: 'How can I help?' });
    setDesk(ctx, 'busy');
    agentForward(ctx, id);
    tick(ctx, T.deskAnswerMs);
    expect(only(ctx).answered_by).toBe('agent');
    tick(ctx, T.deskRingMs);
    expect(only(ctx)).toMatchObject({ state: 'in_progress', answered_by: 'voicemail' });
  });

  it('a call past maxCallMs is ended by the provider', async () => {
    const { ctx } = await setupState();
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    agentSay(ctx, id, { text: 'Hello.' });
    tick(ctx, T.maxCallMs - 1);
    expect(only(ctx).state).toBe('in_progress');
    tick(ctx, 1);
    expect(only(ctx)).toMatchObject({ state: 'ended', end_reason: 'completed', hung_up_by: 'provider' });
    expect(kinds(ctx).at(-1)).toBe('status:ended:agent:completed');
  });

  it('a duration is the words, never typing time or wall time', async () => {
    const { ctx } = await setupState();
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    // 10 words (4 s) from the app, 5 words (2 s) from the caller, minutes apart.
    agentSay(ctx, id, { text: 'one two three four five six seven eight nine ten' });
    clock += 600_000;
    callerSays(ctx, id, 'one two three four five');
    clock += 600_000;
    callerHangsUp(ctx, id);
    // 4 s + 2 s of speech and one 0.7 s gap, rounded: 7. The wall time was twenty minutes.
    expect(only(ctx).duration_s).toBe(7);
    expect(only(ctx).duration_s).toBe(callDurationS(only(ctx).turns, 0));
    const last = events(ctx).at(-1);
    expect(last).toMatchObject({ type: 'voice.call.status', state: 'ended', duration_s: 7 });
  });
});

describe('an outbound call', () => {
  it('speaks its opening only to a person; a machine hears nothing until the next say', async () => {
    const { ctx } = await setupState();
    setCallee(ctx, PATIENT_PHONE, 'person');
    const person = dial(ctx);
    expect(only(ctx)).toMatchObject({ id: person.id, direction: 'outbound', state: 'queued', opening: 'Hello, this is Test Dental.', patient_id: 'pat_1' });
    expect(events(ctx)).toEqual([]);
    advanceCalls(ctx);
    expect(only(ctx).state).toBe('ringing');
    advanceCalls(ctx);
    expect(only(ctx)).toMatchObject({ state: 'in_progress', answered_by: 'person' });
    expect(only(ctx).turns).toEqual([expect.objectContaining({ speaker: 'agent', text: 'Hello, this is Test Dental.' })]);
    expect(kinds(ctx)).toEqual(['status:ringing:-:-', 'status:in_progress:person:-']);
    // The person speaks; the machine below does not.
    callerSays(ctx, person.id, 'Hello?');
    expect(kinds(ctx).at(-1)).toBe('turn:live');
    agentHangUp(ctx, person.id);

    setCallee(ctx, PATIENT_PHONE, 'machine');
    const machine = dial(ctx);
    advanceCalls(ctx);
    advanceCalls(ctx);
    const call = listMockCalls(ctx).find((c) => c.id === machine.id) as MockCall;
    expect(call).toMatchObject({ state: 'in_progress', answered_by: 'machine', turns: [] });
    agentSay(ctx, machine.id, { text: 'This is a message from Test Dental.' });
    expect((listMockCalls(ctx).find((c) => c.id === machine.id) as MockCall).turns).toEqual([expect.objectContaining({ speaker: 'agent', text: 'This is a message from Test Dental.' })]);
  });

  it.each([
    ['busy', 'busy'],
    ['fail', 'failed'],
    ['no_answer', 'no_answer'],
  ] as const)('%s ends with the reason %s, no turns and zero seconds', async (mode, reason) => {
    const { ctx } = await setupState();
    setCallee(ctx, PATIENT_PHONE, mode);
    dial(ctx);
    advanceCalls(ctx);
    expect(only(ctx).state).toBe('ringing');
    advanceCalls(ctx);
    if (mode === 'no_answer') {
      expect(only(ctx).state).toBe('ringing');
      tick(ctx, T.ringMs - 1);
      expect(only(ctx).state).toBe('ringing');
      tick(ctx, 1);
    }
    expect(only(ctx)).toMatchObject({ state: 'ended', end_reason: reason, turns: [], duration_s: 0, desk_ms: 0, answered_at: null });
    expect(kinds(ctx)).toEqual(['status:ringing:-:-', `status:ended:-:${reason}`]);
  });

  it('with no choice, ask goes to the machine; a choice answers it', async () => {
    const { ctx } = await setupState();
    dial(ctx);
    advanceCalls(ctx);
    advanceCalls(ctx);
    expect(only(ctx)).toMatchObject({ state: 'ringing' });
    tick(ctx, T.ringMs - 1);
    expect(only(ctx).state).toBe('ringing');
    tick(ctx, 1);
    expect(only(ctx)).toMatchObject({ state: 'in_progress', answered_by: 'machine', turns: [] });

    // As a patient: the opening is spoken. Decline: the call ends busy.
    const second = dial(ctx, { client_ref: 'again-1', to: '+14805550143' });
    advanceCalls(ctx);
    advanceCalls(ctx);
    answerOutbound(ctx, second.id, 'person');
    const answered = listMockCalls(ctx).find((c) => c.id === second.id) as MockCall;
    expect(answered).toMatchObject({ state: 'in_progress', answered_by: 'person' });
    expect(answered.turns).toHaveLength(1);
    const third = dial(ctx, { client_ref: 'again-2', to: '+14805550144' });
    advanceCalls(ctx);
    advanceCalls(ctx);
    answerOutbound(ctx, third.id, 'decline');
    expect(listMockCalls(ctx).find((c) => c.id === third.id)).toMatchObject({ state: 'ended', end_reason: 'busy', turns: [] });
    // A call that is not waiting on a choice cannot be answered.
    expect(stateError(() => answerOutbound(ctx, second.id, 'machine'))).toBe('not_in_progress');
  });

  it('a repeated client_ref dials nothing and adds no turn', async () => {
    const { ctx } = await setupState();
    setCallee(ctx, PATIENT_PHONE, 'person');
    const a = dial(ctx, { client_ref: 'recall-1' });
    const b = dial(ctx, { client_ref: 'recall-1', say: 'A different opening.' });
    expect(b.id).toBe(a.id);
    expect(listMockCalls(ctx)).toHaveLength(1);
    expect(only(ctx).opening).toBe('Hello, this is Test Dental.');
    advanceCalls(ctx);
    advanceCalls(ctx);
    expect(kinds(ctx)).toEqual(['status:ringing:-:-', 'status:in_progress:person:-']);
    // Another reference is another call.
    expect(dial(ctx, { client_ref: 'recall-2' }).id).not.toBe(a.id);

    const first = agentSay(ctx, a.id, { text: 'Are you still there?', client_ref: 'say-1' });
    const again = agentSay(ctx, a.id, { text: 'Are you still there?', client_ref: 'say-1' });
    expect(again.id).toBe(first.id);
    expect((listMockCalls(ctx).find((c) => c.id === a.id) as MockCall).turns).toHaveLength(2);
    // Without a reference every say is a turn.
    agentSay(ctx, a.id, { text: 'Hello again.' });
    agentSay(ctx, a.id, { text: 'Hello again.' });
    expect((listMockCalls(ctx).find((c) => c.id === a.id) as MockCall).turns).toHaveLength(4);
  });
});

describe('the rules every call follows', () => {
  it('a say on an ended, ringing-out or desk call is 409 not_in_progress; an unknown call is not_found', async () => {
    const { ctx } = await setupState();
    // ended
    const inbound = simulateInboundCall(ctx, { from: CALLER });
    agentSay(ctx, inbound.id, { text: 'Hello.' });
    callerHangsUp(ctx, inbound.id);
    expect(stateError(() => agentSay(ctx, inbound.id, { text: 'Hello?' }))).toBe('not_in_progress');
    expect(stateError(() => callerSays(ctx, inbound.id, 'Hello?'))).toBe('not_in_progress');
    expect(stateError(() => agentForward(ctx, inbound.id))).toBe('not_in_progress');
    expect(stateError(() => agentHangUp(ctx, inbound.id))).toBe('not_in_progress');
    expect(stateError(() => callerHangsUp(ctx, inbound.id))).toBe('not_in_progress');
    // ringing out (outbound, nobody has picked up)
    setCallee(ctx, PATIENT_PHONE, 'no_answer');
    const out = dial(ctx);
    expect(stateError(() => agentSay(ctx, out.id, { text: 'Hello?' }))).toBe('not_in_progress'); // queued
    advanceCalls(ctx);
    expect(stateError(() => agentSay(ctx, out.id, { text: 'Hello?' }))).toBe('not_in_progress'); // ringing
    // an outbound call is never forwarded to the front desk
    expect(stateError(() => agentForward(ctx, out.id))).toBe('not_in_progress');
    // unknown
    expect(stateError(() => agentSay(ctx, 'call_missing', { text: 'Hello?' }))).toBe('not_found');
    expect(stateError(() => callerSays(ctx, 'call_missing', 'Hello?'))).toBe('not_found');
    expect(stateError(() => callerHangsUp(ctx, 'call_missing'))).toBe('not_found');
    expect(stateError(() => answerOutbound(ctx, 'call_missing', 'person'))).toBe('not_found');
  });

  it('takes at most 200 turns a call and 20 live calls', async () => {
    const { ctx } = await setupState();
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    agentSay(ctx, id, { text: 'Hello.' });
    for (let i = 1; i < 200; i++) callerSays(ctx, id, `Turn ${i}.`);
    expect(only(ctx).turns).toHaveLength(200);
    expect(stateError(() => callerSays(ctx, id, 'One more.'))).toBe('turn_limit');
    expect(stateError(() => agentSay(ctx, id, { text: 'One more.' }))).toBe('turn_limit');
    expect(only(ctx).turns).toHaveLength(200);
    callerHangsUp(ctx, id);
    // An ended call is not live: twenty more fit, the twenty-first does not.
    for (let i = 0; i < 20; i++) simulateInboundCall(ctx, { from: CALLER });
    expect(stateError(() => simulateInboundCall(ctx, { from: CALLER }))).toBe('too_many_calls');
    expect(stateError(() => dial(ctx))).toBe('too_many_calls');
    expect(listMockCalls(ctx)).toHaveLength(21);
  });

  it('lists calls newest first, and by either party', async () => {
    const { ctx } = await setupState();
    const a = simulateInboundCall(ctx, { from: CALLER });
    const b = simulateInboundCall(ctx, { from: PATIENT_PHONE });
    const c = simulateInboundCall(ctx, { from: CALLER });
    expect(listMockCalls(ctx).map((x) => x.id)).toEqual([c.id, b.id, a.id]);
    expect(listMockCalls(ctx, { party: CALLER }).map((x) => x.id)).toEqual([c.id, a.id]);
    expect(listMockCalls(ctx, { party: PRACTICE_PHONE })).toHaveLength(3);
    expect(listMockCalls(ctx, { party: '+19995550100' })).toEqual([]);
  });

  it('refuses a turn over 1,600 characters before anything is stored or queued, on every path', async () => {
    const { ctx } = await setupState();
    const long = 'x'.repeat(1601);
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    agentSay(ctx, id, { text: 'Hello.' });
    const before = { events: events(ctx).length, turns: only(ctx).turns.length };
    expect(stateError(() => agentSay(ctx, id, { text: long }))).toBe('other:ZodError');
    expect(stateError(() => callerSays(ctx, id, long))).toBe('other:ZodError');
    expect(stateError(() => dial(ctx, { say: long }))).toBe('other:ZodError');
    expect(listMockCalls(ctx)).toHaveLength(1);
    expect(events(ctx)).toHaveLength(before.events);
    expect(only(ctx).turns).toHaveLength(before.turns);
    // 1,600 exactly is a turn; blank text is not.
    expect(stateError(() => callerSays(ctx, id, 'y'.repeat(1600)))).toBeUndefined();
    expect(stateError(() => callerSays(ctx, id, '   '))).toBe('other:ZodError');
    // The scripted caller's lines are held to the same cap once the patient's name is in them.
    setPatientName(ctx, 'x'.repeat(1700));
    expect(stateError(() => simulateInboundCall(ctx, { from: CALLER, script: 'reschedule', patient_id: 'pat_1' }))).toBe('other:ZodError');
    expect(listMockCalls(ctx)).toHaveLength(1);
    expect(events(ctx)).toHaveLength(before.events + 1);
  });

  it('a new caller is given a fictional number that is never a patient\'s or the practice\'s', async () => {
    const { ctx } = await setupState();
    // Make a collision likely: every other number of the 602 area is a patient's (the practice's is +16025550100).
    for (let n = 2; n < 100; n += 2) {
      const phone = `+160255501${String(n).padStart(2, '0')}`;
      ctx.store.put('patient', `pat_fill_${n}`, patientDoc(`pat_fill_${n}`, 'Fill', 'Person', '1980-01-01', phone));
    }
    const taken = new Set([PRACTICE_PHONE, ...ctx.store.list<Patient>('patient').map((p) => p.phone)]);
    const seen = new Set<string>();
    for (let i = 0; i < 600; i++) {
      const number = newCallerNumber(ctx);
      expect(number).toMatch(/^\+1(602|480|623|520)55501\d{2}$/);
      expect(taken.has(number), 'a new caller must not use a number on file').toBe(false);
      seen.add(number);
    }
    // It is a pool, not one number.
    expect(seen.size).toBeGreaterThan(20);
  });
});

describe('time', () => {
  it('after a reset nothing fires and nothing is queued', async () => {
    const { m, ctx } = await setupState();
    simulateInboundCall(ctx, { from: CALLER });
    setCallee(ctx, PATIENT_PHONE, 'person');
    dial(ctx);
    setDesk(ctx, 'busy');
    expect(listMockCalls(ctx)).toHaveLength(2);
    expect(events(ctx).length).toBeGreaterThan(0);
    const res = await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${m.adminToken}` } });
    expect(res.status).toBe(200);
    expect(listMockCalls(ctx)).toEqual([]);
    expect(events(ctx)).toEqual([]);
    // Every deadline that was pending is long past; none fires, and nothing is queued.
    tick(ctx, 3_600_000);
    tick(ctx, 3_600_000);
    expect(listMockCalls(ctx)).toEqual([]);
    expect(events(ctx)).toEqual([]);
    // The desk and the callees are back to their defaults: a new call rings a free desk, and a callee is asked.
    simulateInboundCall(ctx, { from: CALLER });
    expect(only(ctx).desk).toBe('free');
    dial(ctx);
    advanceCalls(ctx);
    advanceCalls(ctx);
    expect(listMockCalls(ctx)[0]).toMatchObject({ state: 'ringing' });
  });

  it('deadlines run on real time and stored times on practice time', async () => {
    const { m, ctx } = await setupState();
    simulateInboundCall(ctx, { from: CALLER });
    // The demo jumps three days ahead: no deadline moves with it.
    const jump = 3 * 86_400_000;
    const res = await fetch(`${m.url}/admin/clock`, {
      method: 'POST',
      headers: { authorization: `Bearer ${m.adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ offset_ms: jump }),
    });
    expect(res.status).toBe(200);
    advanceCalls(ctx);
    expect(only(ctx).state).toBe('ringing');
    expect(only(ctx).answered_by).toBeNull();
    tick(ctx, T.decideMs);
    tick(ctx, T.deskAnswerMs);
    expect(only(ctx)).toMatchObject({ state: 'in_progress', answered_by: 'desk' });
    // What the call carries is practice time: the real clock plus the jump.
    expect(only(ctx).answered_at).toBe(new Date(clock + jump).toISOString());
    expect(only(ctx).started_at).toBe(new Date(T0).toISOString());
    expect(events(ctx).at(-1)).toMatchObject({ at: new Date(clock + jump).toISOString() });
  });
});

function setPatientName(ctx: MockContext, first: string): void {
  const p = ctx.store.get<Patient>('patient', 'pat_1') as Patient;
  ctx.store.put('patient', 'pat_1', { ...p, first_name: first });
}

describe('the voice module delivers its events', () => {
  it('voice webhooks are signed with the voice secret, posted to /voice/mock and retried', async () => {
    const app = await startReceiver((_hit, i) => (i === 0 ? 503 : 200));
    open.receivers.push(app);
    const m = await startMocks({
      modules: [fixture, createVoiceModule({ pollMs: 10, retryDelaysMs: [25, 25, 25, 25] }), createMessagingModule()],
      env: { MOCKS_APP_WEBHOOK_BASE: app.base },
    });
    open.mocks.push(m);
    const ctx = m.ctx;
    const { id } = simulateInboundCall(ctx, { from: CALLER });
    await waitUntil(() => expect(accepted(app)).toHaveLength(1));
    // The first attempt was refused and retried: the same event, afresh signed.
    expect(app.hits.map((h) => h.status)).toEqual([503, 200]);
    expect(JSON.parse(app.hits[0]?.raw ?? '{}')).toEqual(JSON.parse(app.hits[1]?.raw ?? '{}'));
    for (const hit of app.hits) {
      expect(hit.path).toBe('/webhooks/voice/mock');
      const given = { signature: header(hit, MOCK_SIGNATURE_HEADER), timestamp: header(hit, MOCK_TIMESTAMP_HEADER) };
      expect(verifyMockWebhook(m.ctx.secret('MOCK_VOICE_WEBHOOK_SECRET'), given, hit.raw, Date.now())).toEqual({ ok: true });
      expect(verifyMockWebhook(m.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'), given, hit.raw, Date.now()).ok).toBe(false);
    }
    expect(MockVoiceEvent.parse(JSON.parse(app.hits[1]?.raw ?? '{}'))).toMatchObject({ type: 'voice.call.incoming', call_id: id });

    // The rest of the call follows in order, behind it.
    agentSay(ctx, id, { text: 'Hello.' });
    callerSays(ctx, id, 'Hi.');
    callerHangsUp(ctx, id);
    await waitUntil(() => expect(accepted(app)).toHaveLength(4));
    const seen = accepted(app).map((h) => {
      const e = MockVoiceEvent.parse(JSON.parse(h.raw));
      return e.type === 'voice.call.status' ? `status:${e.state}` : e.type;
    });
    expect(seen).toEqual(['voice.call.incoming', 'status:in_progress', 'voice.call.turn', 'status:ended']);
    // The receiver has the fourth post before the delivery loop has marked its row: wait for the row.
    await waitUntil(() => expect(listVoiceOutbox(ctx).every((e) => e.state === 'delivered')).toBe(true));
  });
});
