import { afterEach, describe, expect, it } from 'vitest';
import { callRig, callRow, mockCall, OPEN_AT, PRACTICE_PHONE, say, scripted, settle, tool, until, type CallRig } from '../../test/calls.js';
import { testAudience, testCadence, testEnv, TEST_SETTINGS_KEY, type TestDeps } from '../../test/helpers.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { upsertScenario, ScenarioInput } from '../assistant/scenarios.js';
import { callRecord, endCallRecord, finishCall, sweepLostCalls, type CallRecord } from '../calls/finish.js';
import { voiceReadiness } from '../calls/coverage.js';
import { isSpokenOptOut } from '../calls/optOut.js';
import { ChannelError } from '../channels/types.js';
import { createChannelRegistry } from '../channels/registry.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { PRACTICE_TIME_ZONE, type CadenceSettings, type CadenceStep, type ChatRequest } from '../contracts.js';
import { listEvents, openPatientConversation } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import { addressKey, sendThroughGate, setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { readablePhone } from '../lib/phone.js';
import { addDays, zonedInstant } from '../lib/time.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockCalls, setCallee, type CalleeMode, type VoiceTimings } from '../mocks/voice/calls.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { DEFAULT_PRACTICE_PROFILE, getPracticeProfile } from '../practice/profile.js';
import { ATLANTIC_SCENARIOS } from '../seed/atlanticSetup.js';
import { CALL_OPENINGS, CALL_RESULT_WAIT_MS, callResult, dialReady, nextDayAt, workflowCallEnded } from './call.js';
import { createWorkflowHint } from './hint.js';
import { advanceRun, deferRun, stopRun } from './runs.js';
import { createScheduler } from './scheduler.js';
import { previewCadence } from './preview.js';
import { getWorkflow, insertWorkflow, writeBatchCap } from './store.js';
import type { AudienceDef } from './types.js';

// FD-66: a cadence's call step through FD-16's gate and FD-64's voice provider (FD-63's mock), on FD-64's call rig, with
// FD-15's mock SMS beside it for the fallback. The scheduler is ticked by hand on a frozen clock; the callees' modes are
// set per number. Fictional patients from the Dentrix mirror; invented numbers only.

const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const TUE = '2026-11-10';
const WED = '2026-11-11';
const MIN = 60_000;
const FALLBACK = 'Hi {first_name}, it is {practice_name}. Reply to book, or STOP to opt out.';
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const callStep = (id: string, day: number, over: Partial<CadenceStep> = {}): CadenceStep =>
  ({ id, timing: { day, at: '10:00' }, kind: 'call', fallback: { template: FALLBACK }, ...over }) as CadenceStep;
const textStep = (id: string, day: number): CadenceStep =>
  ({ id, timing: { day, at: '10:00' }, kind: 'message', channel: 'sms', template: 'Hi {first_name}, a reminder from {practice_name}. Reply STOP to opt out.' }) as CadenceStep;

interface Person {
  id: string;
  phone: string;
  first_name: string;
}

interface World {
  r: CallRig;
  sms: RunningMocks;
  db: Db;
  deps: TestDeps;
  people: Person[];
  aud: AudienceDef;
  profile: ReturnType<typeof getPracticeProfile>;
  tick(): ReturnType<TestDeps['scheduler']['tick']>;
  /** Moves the pinned clock forward to a practice time. */
  goTo(date: string, time: string): void;
}

interface WorldOptions {
  at?: number;
  steps?: CadenceSettings['steps'];
  people?: number;
  model?: ReturnType<typeof scripted>;
  timings?: Partial<VoiceTimings>;
  settings?: Partial<CadenceSettings>;
  audience?: (base: AudienceDef) => AudienceDef;
  /** the patients' recall date is this day: their first step is due then */
  due?: string;
}

/**
 * The call rig with the mock SMS channel added, the Recall-shaped workflow on, and `people` fictional patients who are
 * the only ones due: English-speaking, a lone number the mock carrier delivers to, phone and text allowed, no email.
 */
async function world(o: WorldOptions = {}): Promise<World> {
  const at = o.at ?? phx(TUE, '10:00');
  const r = await callRig({ at: new Date(at).toISOString(), ...(o.model ? { model: o.model } : {}), ...(o.timings ? { timings: o.timings } : {}) });
  cleanups.push(() => r.close());
  const sms = await startMocks({ modules: [messagingModule] });
  cleanups.push(() => sms.close());
  const smsEnv = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: sms.url,
    MOCK_SMS_API_KEY: sms.ctx.secret('MOCK_SMS_API_KEY'),
    MOCK_SMS_WEBHOOK_SECRET: sms.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'),
  });
  // Idempotent per role: only the SMS channel is added, beside the voice one the rig seeded.
  expect(seedChannelsFromEnv(r.db, smsEnv, KEY).created).toContain('sms');
  // The second mock server is a second host: the registry's egress allowlist gets it too.
  r.deps.channels = createChannelRegistry({
    db: r.db,
    env: { ...r.deps.env, CONNECTOR_HOST_ALLOWLIST: [...r.deps.env.CONNECTOR_HOST_ALLOWLIST, new URL(sms.url).host] },
    log: r.deps.log,
    waSender: r.deps.waSender,
    waSessions: r.deps.waSessions,
  });
  setOutreachPaused(r.db, false);
  for (const [key, name] of [
    ['recall_reply', 'Recall reply'],
  ] as const) {
    upsertScenario(
      r.db,
      ScenarioInput.parse({
        key,
        title: name,
        when_applies: 'The patient is answering a recall reminder.',
        steps: '1. Check who it is with @verify_identity: last name and date of birth.\n2. Offer a time with @find_slots, type `prophy`.\n3. Book the one they pick with @book_slot.',
        policy: 'auto',
        team_key: 'front_office',
        completes_with: 'book_slot',
      }),
    );
  }
  const rows = r.db
    .prepare(
      `SELECT id, phone, first_name FROM crm_patients WHERE status = 'active' AND preferred_language = 'en' AND phone IS NOT NULL AND phone NOT LIKE '%0199'
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id LIMIT ?`,
    )
    .all(o.people ?? 1) as Person[];
  expect(rows).toHaveLength(o.people ?? 1);
  r.db.prepare('UPDATE crm_patients SET recall_due = NULL').run();
  for (const p of rows) r.db.prepare('UPDATE crm_patients SET recall_due = ?, contact_phone = 1, contact_sms = 1, contact_email = 0 WHERE id = ?').run(o.due ?? TUE, p.id);
  const base = testAudience({ reply_scenario: 'recall_reply' });
  const aud = o.audience ? o.audience(base) : base;
  r.deps.scheduler = createScheduler(r.deps, { audiences: [aud] });
  r.deps.turnHints = [createWorkflowHint([aud])];
  const settings = testCadence({ steps: o.steps ?? [callStep('s1', 0), textStep('s2', 14)], audience: { key: aud.key, params: { days: 30 } }, ...o.settings });
  insertWorkflow(r.db, { key: 'recall', name: 'Recall', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, settings, { kind: 'system' });
  return {
    r,
    sms,
    db: r.db,
    deps: r.deps,
    people: rows,
    aud,
    profile: getPracticeProfile(r.db),
    tick: () => r.deps.scheduler.tick(),
    goTo(date, time) {
      const ms = phx(date, time) - r.now();
      if (ms < 0) throw new Error('the clock only moves forward');
      r.advance(ms);
    },
  };
}

const dials = (w: World) => listMockCalls(w.r.m.ctx).filter((c) => c.direction === 'outbound');
/** The only call placed so far: a missing one fails here, on its own assertion. */
function firstDial(w: World) {
  const placed = dials(w);
  expect(placed, 'the calls placed').toHaveLength(1);
  return placed[0] as (typeof placed)[number];
}
const texts = (w: World) => listMockMessages(w.sms.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound');
const runOf = (w: World, patient: string) => w.db.prepare('SELECT * FROM workflow_runs WHERE subject_id = ? ORDER BY id DESC LIMIT 1').get(patient) as Record<string, unknown> & { id: number };
const rowsOf = (w: World, patient: string) =>
  w.db
    .prepare('SELECT s.step_id, s.attempt, s.channel, s.outcome, s.reason FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE r.subject_id = ? ORDER BY s.id')
    .all(patient) as { step_id: string; attempt: number; channel: string | null; outcome: string; reason: string | null }[];
const iso = (ms: number): string => new Date(ms).toISOString();
const callOf = (w: World, providerId: string) => callRow(w.db, providerId);
const setMode = (w: World, p: Person, mode: CalleeMode, script?: string): void => setCallee(w.r.m.ctx, p.phone, mode, script);
const rowCount = (w: World, patient: string, channel: string, outcome: string): number => rowsOf(w, patient).filter((x) => x.channel === channel && x.outcome === outcome).length;

/** The practice's name as the patient hears it, and the opening for a first name. */
const openingFor = (w: World, first: string): string =>
  `Hi, this is the virtual assistant at ${w.profile.name}, calling for ${first}. It's time to plan your next visit — would you like me to find a time? If you'd rather not get these calls, just say stop calling.`;
const fallbackText = (w: World, first: string): string => `Hi ${first}, it is ${w.profile.name}. Reply to book, or STOP to opt out.`;

/** The first call's end, awaited: the provider's status, the record and what runs after it. */
async function callEnds(w: World, providerId: string): Promise<void> {
  await until('the call ends', () => callOf(w, providerId)?.outcome);
  await settle(w.r);
}

/** The first slot the assistant's find_slots result offers, from the newest tool message. */
function firstOffer(req: ChatRequest): { slot_id: string; label: string } {
  const m = [...req.messages].reverse().find((x) => x.role === 'tool');
  const parsed = JSON.parse(m && m.role === 'tool' ? m.content : '{}') as { value?: { options?: { slot_id: string; label: string }[] } };
  return parsed.value?.options?.[0] ?? { slot_id: '', label: '' };
}

describe('the pure part', () => {
  const rec = (o: Partial<CallRecord>): CallRecord => ({
    id: 1,
    provider_call_id: 'call_x',
    conversation_id: 1,
    direction: 'outbound',
    patient_id: null,
    handled_by: 'agent',
    answered_by: null,
    end_reason: null,
    outcome: null,
    dial_message_id: 1,
    started_at: '2026-11-10T17:00:00.000Z',
    ended_at: '2026-11-10T17:01:00.000Z',
    ...o,
  });

  it('callResult reads person, machine, no answer, lost and missing calls', () => {
    expect(callResult(null)).toBe('unknown');
    expect(callResult(rec({ ended_at: null }))).toBe('pending');
    expect(callResult(rec({ ended_at: null, answered_by: 'person' }))).toBe('pending');
    expect(callResult(rec({ answered_by: 'person', end_reason: 'completed', outcome: 'booked' }))).toBe('answered');
    expect(callResult(rec({ answered_by: 'person', end_reason: 'completed', outcome: 'answered' }))).toBe('answered');
    // Lost after a person picked up (its end never came) is still a call that was answered.
    expect(callResult(rec({ answered_by: 'person', end_reason: 'lost', outcome: 'answered' }))).toBe('answered');
    expect(callResult(rec({ answered_by: 'machine', end_reason: 'completed', outcome: 'voicemail' }))).toBe('voicemail');
    for (const end_reason of ['no_answer', 'busy', 'failed', 'lost']) {
      expect(callResult(rec({ answered_by: null, end_reason, outcome: 'no_answer' })), end_reason).toBe('unanswered');
    }
  });

  it('nextDayAt skips closed days and holidays', () => {
    const p = { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-11-26'] };
    const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
    // The next open day after today, at the step's time, whatever the hour is now.
    expect(nextDayAt(at(TUE, '10:00'), '10:00', p)).toEqual(at(WED, '10:00'));
    expect(nextDayAt(at(TUE, '17:30'), '09:15', p)).toEqual(at(WED, '09:15'));
    expect(nextDayAt(at(TUE, '06:00'), '10:00', p)).toEqual(at(WED, '10:00'));
    // Friday: the weekend is closed.
    expect(nextDayAt(at('2026-11-13', '10:00'), '10:00', p)).toEqual(at('2026-11-16', '10:00'));
    expect(nextDayAt(at('2026-11-14', '10:00'), '10:00', p)).toEqual(at('2026-11-16', '10:00'));
    // The eve of a holiday: the holiday is skipped.
    expect(nextDayAt(at('2026-11-25', '10:00'), '10:00', p)).toEqual(at('2026-11-27', '10:00'));
  });

  it('the openings pass detectOutbound in English and Spanish, say virtual assistant, and their stop phrase is a spoken opt-out', () => {
    expect(Object.keys(CALL_OPENINGS).sort()).toEqual(['default', 'recall', 'speed_to_lead']);
    for (const [kind, line] of Object.entries(CALL_OPENINGS)) {
      for (const lang of ['en', 'es'] as const) {
        const text = (line as { en: string; es: string })[lang].replaceAll('{practice_name}', 'Juniper Family Dental').replaceAll('{first_name}', 'Wren');
        expect(text, `${kind}/${lang}`).not.toMatch(/[{}]/);
        expect(detectOutbound(text, { humanName: 'Dana' }), `${kind}/${lang}`).toEqual([]);
        expect(text.toLowerCase(), `${kind}/${lang}`).toMatch(lang === 'en' ? /virtual assistant/ : /asistente virtual/);
        expect(text).toContain('Juniper Family Dental');
        expect(text).toContain('Wren');
        // Nothing but the practice and the first name.
        expect(text).not.toMatch(/\d/);
        // Its stop phrase, said back by the patient, is a spoken opt-out.
        const phrase = lang === 'en' ? 'stop calling' : 'no me llamen';
        expect(text).toContain(phrase);
        expect(isSpokenOptOut(phrase), `${kind}/${lang}`).toBe(true);
      }
    }
    expect(CALL_OPENINGS.recall?.en).toBe(
      "Hi, this is the virtual assistant at {practice_name}, calling for {first_name}. It's time to plan your next visit — would you like me to find a time? If you'd rather not get these calls, just say stop calling.",
    );
    expect(CALL_OPENINGS.default.es).toBe(
      'Hola, le habla el asistente virtual de {practice_name}, llamando a {first_name}. ¿Tiene un minuto? Si prefiere no recibir estas llamadas, diga no me llamen.',
    );
    expect(CALL_OPENINGS.speed_to_lead).toEqual({
      en: "Hi {first_name}, this is {practice_name}'s virtual assistant, following up on your request for a visit. If you'd rather not get these calls, just say stop calling.",
      es: 'Hola {first_name}, le habla el asistente virtual de {practice_name}, para dar seguimiento a su solicitud de una visita. Si prefiere no recibir estas llamadas, diga no me llamen.',
    });
    expect(CALL_RESULT_WAIT_MS).toBe(30 * MIN);
  });
});

describe('a call step on the voice provider', () => {
  it('a due call step dials once through the gate with the workflow author, priority and client_ref', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    await w.tick();
    const run = runOf(w, p.id);
    const placed = dials(w);
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ to: p.phone, from: PRACTICE_PHONE, opening: openingFor(w, p.first_name) });
    const log = w.db.prepare("SELECT client_ref, channel, author_kind, workflow_key, priority, kind, outcome FROM send_log WHERE channel = 'voice'").all();
    expect(log).toEqual([{ client_ref: `wf:${run.id}:s1:1`, channel: 'voice', author_kind: 'workflow', workflow_key: 'recall', priority: 'recall', kind: 'proactive', outcome: 'sent' }]);
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: null }]);
    // The run waits 30 minutes for the call's result, on the same step, and the dial is the run's last send.
    expect(run).toMatchObject({ state: 'active', next_step_id: 's1', next_due_at: iso(w.r.now() + CALL_RESULT_WAIT_MS), last_sent_at: iso(w.r.now()) });
    expect(texts(w)).toEqual([]);
    // Nothing is due before then.
    await w.tick();
    expect([dials(w).length, texts(w).length, rowsOf(w, p.id).length]).toEqual([1, 0, 1]);
  });

  it('while the practice is closed the step waits for the next opening', async () => {
    // 17:00 is inside the send window (to 19:00) and after closing (16:30): only the practice's hours hold the dial.
    const w = await world({ at: phx(TUE, '17:00') });
    const p = w.people[0] as Person;
    await w.tick();
    expect(dials(w)).toEqual([]);
    expect(texts(w)).toEqual([]);
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'deferred', reason: 'practice_closed' }]);
    expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's1', next_due_at: iso(phx(WED, '07:30')) });
    // The practice opens at 07:30 and the send window at 08:00: the call goes at 08:00.
    w.goTo(WED, '07:30');
    await w.tick();
    expect(dials(w)).toEqual([]);
    w.goTo(WED, '08:00');
    await w.tick();
    expect(dials(w)).toHaveLength(1);
    expect(rowsOf(w, p.id).map((x) => [x.attempt, x.channel, x.outcome])).toEqual([
      [1, 'voice', 'deferred'],
      [2, 'voice', 'sent'],
    ]);
  });

  /** A person answers, verifies and books through recall_reply: world()'s own row, or the seed's (FD-132). */
  async function personBooks(o: { seedReply: boolean }): Promise<void> {
    let offer = { slot_id: '', label: '' };
    let who = { last_name: '', date_of_birth: '' };
    // A call is verified by last name and date of birth before anything is booked (FD-64); the first turn then offers a
    // time and the next books the one offered: the assistant books only what the patient was told.
    const model = scripted({
      classify: { scenario_key: null, confidence: 'low' },
      loop: [
        () => tool('verify_identity', who),
        () => tool('find_slots', { type: 'prophy' }),
        (req) => {
          offer = firstOffer(req);
          return say(`I can offer ${offer.label}. Would that work?`);
        },
        () => tool('book_slot', { slot_id: offer.slot_id }),
        () => say(`You are booked for ${offer.label}.`),
        () => say('Thank you.'),
      ],
    });
    const w = await world({ model });
    // FD-132: the seed's recall_reply in place of world()'s own, which names @verify_identity; the seed's never does.
    if (o.seedReply) {
      const seeded = ATLANTIC_SCENARIOS.find((s) => s.key === 'recall_reply')!;
      expect(seeded.steps).not.toContain('@verify_identity');
      upsertScenario(w.db, seeded);
    }
    const p = w.people[0] as Person;
    who = w.db.prepare('SELECT last_name, date_of_birth FROM crm_patients WHERE id = ?').get(p.id) as typeof who;
    setMode(w, p, 'person', 'recall_yes');
    await w.tick();
    const runId = runOf(w, p.id).id;
    // The patient's words come after the dial, as they do in time.
    w.r.advance(1_000);
    const id = firstDial(w).id;
    await callEnds(w, id);
    expect(mockCall(w.r, id).turns[0]).toMatchObject({ speaker: 'agent', text: openingFor(w, p.first_name) });
    const call = callOf(w, id);
    expect(call).toMatchObject({ direction: 'outbound', answered_by: 'person', outcome: 'booked' });
    // The assistant answered with recall_reply, named by the workflow's hint.
    const traces = (w.db.prepare('SELECT trace FROM assistant_turns WHERE conversation_id = ? ORDER BY id').pluck().all(call?.conversation_id) as string[]).flatMap(
      (t) => JSON.parse(t) as { kind: string; detail: unknown }[],
    );
    expect(traces.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'recall_reply', via: 'wf:recall' });
    const booked = listEvents(w.db, call?.conversation_id as number).filter((e) => e.type === 'visit_booked');
    expect(booked.map((e) => [e.actor_kind, (e.detail as { via: string }).via])).toEqual([['assistant', 'wf:recall']]);
    // The call's end advanced the run: the answered call used the step.
    expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's2', last_step_id: 's1' });
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: 'call:answered' }]);
    expect(texts(w)).toEqual([]);
    // The patient spoke after the run's last send, so the next exit check ends it replied. (The booking then refreshes the
    // mirror, and the patient's new due date enrols a later run: this one is read by id.)
    w.r.advance(MIN);
    await w.tick();
    expect(w.db.prepare('SELECT state, exit_reason, goal FROM workflow_runs WHERE id = ?').get(runId)).toMatchObject({ state: 'exited', exit_reason: 'replied' });
  }

  it('a person who answers hears the opening, books through recall_reply, and the run exits replied with the booking via wf:recall', () => personBooks({ seedReply: false }));

  it("a person who answers a recall call verifies and books through the seed's recall_reply", () => personBooks({ seedReply: true }));

  it('a machine gets the voicemail line, the step advances and no text is sent', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    setMode(w, p, 'machine');
    await w.tick();
    const id = firstDial(w).id;
    await callEnds(w, id);
    expect(mockCall(w.r, id).turns.map((t) => [t.speaker, t.text])).toEqual([
      ['agent', `Hi, this is the virtual assistant at ${w.profile.name} with a message for ${p.first_name}. Please call us back at ${readablePhone(w.profile.phone)}. Thank you.`],
    ]);
    expect(callOf(w, id)).toMatchObject({ answered_by: 'machine', outcome: 'voicemail' });
    expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's2' });
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: 'call:voicemail' }]);
    // Nothing goes out at the next opening either.
    w.goTo(WED, '10:00');
    await w.tick();
    expect([texts(w).length, dials(w).length]).toEqual([0, 1]);
  });

  describe('no answer, busy, a failed call or a failed dial', () => {
    const cases: [string, CalleeMode | 'gate'][] = [
      ['no answer', 'no_answer'],
      ['busy', 'busy'],
      ['a provider-failed call', 'fail'],
      ['a dial the gate answers failed', 'gate'],
    ];
    for (const [name, mode] of cases) {
      it(`${name} sends the SMS fallback once, on the next practice day at the step's time`, async () => {
        const w = await world({ timings: { ringMs: 0 } });
        const p = w.people[0] as Person;
        if (mode === 'gate') {
          const inner = w.deps.channels;
          w.deps.channels = {
            forChannel: (c) => {
              const provider = inner.forChannel(c);
              return c === 'voice' && provider ? { ...provider, send: async () => Promise.reject(new ChannelError('unavailable')) } : provider;
            },
            reload: () => inner.reload(),
            webhookSecret: (c) => inner.webhookSecret(c),
            voiceControl: () => inner.voiceControl?.() ?? null,
          };
        } else setMode(w, p, mode);
        await w.tick();
        if (mode === 'gate') {
          expect(dials(w)).toEqual([]);
          expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'failed', reason: 'unavailable' }]);
        } else {
          const id = firstDial(w).id;
          await callEnds(w, id);
          expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: 'call:unanswered' }]);
        }
        // Nothing yet: the dial used today's contact, the text waits for the next practice day at the step's time.
        expect(texts(w)).toEqual([]);
        expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's1', next_due_at: iso(phx(WED, '10:00')) });
        w.r.advance(31 * MIN);
        await w.tick();
        expect(texts(w)).toEqual([]);
        w.goTo(WED, '10:00');
        await w.tick();
        expect(texts(w).map((m) => [m.to, m.body])).toEqual([[p.phone, fallbackText(w, p.first_name)]]);
        expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's2', last_step_id: 's1' });
        expect(rowsOf(w, p.id).map((x) => [x.channel, x.outcome])).toEqual([
          ['voice', mode === 'gate' ? 'failed' : 'sent'],
          ['sms', 'sent'],
        ]);
        // Once: another tick sends nothing more.
        await w.tick();
        expect([texts(w).length, dials(w).length]).toEqual([1, mode === 'gate' ? 0 : 1]);
      });
    }
  });

  it('a number that opted out of calls gets the fallback at once; one that texted STOP gets neither', async () => {
    const w = await world({ people: 3 });
    const [voiceOnly, stopped, stoppedWithEmail] = w.people as [Person, Person, Person];
    const optOut = (channel: string, phone: string): void =>
      void w.db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, '2026-11-01T00:00:00.000Z')").run(channel, phone);
    w.db.prepare("UPDATE crm_patients SET email = 'wren.test@example.com', contact_email = 1 WHERE id = ?").run(stoppedWithEmail.id);
    optOut('voice', voiceOnly.phone);
    optOut('sms', stopped.phone);
    optOut('sms', stoppedWithEmail.phone);
    await w.tick();
    // No call went to any of the three numbers.
    expect(dials(w)).toEqual([]);
    // "Stop calling" is a call opt-out: this step texts instead, at once.
    expect(texts(w).map((m) => [m.to, m.body])).toEqual([[voiceOnly.phone, fallbackText(w, voiceOnly.first_name)]]);
    expect(rowsOf(w, voiceOnly.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'sms', outcome: 'sent', reason: null }]);
    expect(runOf(w, voiceOnly.id)).toMatchObject({ state: 'active', next_step_id: 's2' });
    // An SMS STOP stops the calls too, and the text. With no other channel the patient is not enrolled at all.
    expect(runOf(w, stopped.id)).toBeUndefined();
    expect(rowsOf(w, stopped.id)).toEqual([]);
    // With an email address the run goes on: this step is skipped, blocked as opted out, and nothing is sent.
    expect(rowsOf(w, stoppedWithEmail.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'blocked', reason: 'opted_out' }]);
    expect(runOf(w, stoppedWithEmail.id)).toMatchObject({ state: 'active', next_step_id: 's2', last_step_id: 's1' });
  });

  it('Pause all outreach holds a call step like a text', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    setOutreachPaused(w.db, true);
    await w.tick();
    expect([dials(w).length, texts(w).length, rowsOf(w, p.id).length]).toEqual([0, 0, 0]);
    expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's1' });
    setOutreachPaused(w.db, false);
    await w.tick();
    expect(dials(w)).toHaveLength(1);
  });

  it("a dial uses the day's contact and counts toward the weekly and batch caps", async () => {
    const w = await world({ people: 3 });
    const [a, b, c] = w.people as [Person, Person, Person];
    // The batch cap of the workflow is one a day.
    writeBatchCap(w.db, 'recall', 1);
    // The weekly cap: c has had three proactive contacts this week, on other days.
    const conv = openPatientConversation(w.db, { channel: 'sms', address: c.phone, patient_id: c.id }, { kind: 'system' }).conversation;
    for (const day of ['2026-11-05', '2026-11-06', '2026-11-07']) {
      w.db
        .prepare(
          "INSERT INTO send_log (client_ref, conversation_id, channel, patient_id, address_key, kind, author_kind, workflow_key, priority, outcome, practice_day, at) VALUES (NULL, ?, 'sms', ?, ?, 'proactive', 'workflow', 'other', 'review', 'sent', ?, ?)",
        )
        .run(conv.id, c.id, addressKey('sms', c.phone), day, `${day}T17:00:00.000Z`);
    }
    await w.tick();
    // a was dialled; b met the batch cap; c is not reached this tick (the cap stops it).
    expect(dials(w).map((d) => d.to)).toEqual([a.phone]);
    expect(rowsOf(w, a.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: null }]);
    expect(rowsOf(w, b.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'deferred', reason: 'batch_cap' }]);
    expect(runOf(w, b.id)).toMatchObject({ state: 'active', next_step_id: 's1', next_due_at: iso(phx(WED, '08:00')) });
    // The dial is a's contact for the day: a text from another workflow is held by the daily cap.
    const thread = openPatientConversation(w.db, { channel: 'sms', address: a.phone, patient_id: a.id }, { kind: 'system' }).conversation;
    const text = await sendThroughGate(w.deps, {
      conversationId: thread.id,
      content: { body: 'Hi, a reminder from the practice. Reply STOP to opt out.' },
      author: { kind: 'workflow', key: 'other' },
      kind: 'proactive',
      workflow: { key: 'other', priority: 'review' },
    });
    expect(text).toMatchObject({ outcome: 'blocked', reason: 'daily_cap' });
    // Next day, c's three contacts this week hold the dial: the weekly cap, held to the next practice day's window.
    writeBatchCap(w.db, 'recall', 50);
    w.goTo(WED, '10:00');
    await w.tick();
    expect(dials(w).map((d) => d.to).sort()).toEqual([a.phone, b.phone].sort());
    expect(rowsOf(w, c.id).at(-1)).toEqual({ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'deferred', reason: 'weekly_cap' });
    expect(runOf(w, c.id)).toMatchObject({ next_step_id: 's1', next_due_at: iso(phx('2026-11-12', '08:00')) });
  });

  it('two ticks at once dial once', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    const other = createScheduler(w.deps, { audiences: [w.aud] });
    await Promise.all([w.tick(), other.tick()]);
    expect(dials(w)).toHaveLength(1);
    expect(w.db.prepare("SELECT COUNT(*) FROM send_log WHERE channel = 'voice'").pluck().get()).toBe(1);
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: null }]);
  });

  it('a crash after claiming re-dials with the same client_ref and the patient gets one call', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    await w.tick();
    const run = runOf(w, p.id);
    // The process stopped after the gate dialled and before the step was settled: the row is still claimed and the run
    // is where it was; its lease has ended.
    w.db.prepare("UPDATE workflow_run_steps SET outcome = 'claimed', message_id = NULL").run();
    w.db.prepare('UPDATE workflow_runs SET next_due_at = ?, last_sent_at = NULL').run(iso(w.r.now()));
    await w.tick();
    expect(dials(w)).toHaveLength(1);
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: null }]);
    expect(w.db.prepare('SELECT COUNT(*) FROM send_log WHERE client_ref = ?').pluck().get(`wf:${run.id}:s1:1`)).toBe(1);
    expect(texts(w)).toEqual([]);
    expect(runOf(w, p.id)).toMatchObject({ next_step_id: 's1', next_due_at: iso(w.r.now() + CALL_RESULT_WAIT_MS) });
  });

  it('a dial while the thread has a call that has not ended waits 30 minutes and dials again; it writes no failed row and is never skipped', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    // The patient's thread has a call that has not ended (a staff member's, say): the gate's call_state.
    const conv = openPatientConversation(w.db, { channel: 'voice', address: p.phone, patient_id: p.id }, { kind: 'system' }).conversation;
    const at = iso(w.r.now());
    const callId = Number(
      w.db
        .prepare(
          `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
           VALUES ('call_held', ?, 'inbound', 'in_progress', 'desk', 'staff', 0, 0, 0, ?, ?, ?)`,
        )
        .run(conv.id, at, at, at).lastInsertRowid,
    );
    // Every wait finds the call still there, and the step is neither failed nor skipped.
    for (let n = 1; n <= 3; n += 1) {
      await w.tick();
      expect(dials(w)).toEqual([]);
      expect(rowsOf(w, p.id).map((x) => [x.attempt, x.channel, x.outcome, x.reason])).toEqual(
        Array.from({ length: n }, (_, i) => [i + 1, 'voice', 'deferred', 'call_state']),
      );
      expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's1', next_due_at: iso(w.r.now() + 30 * MIN) });
      w.r.advance(30 * MIN);
    }
    expect(texts(w)).toEqual([]);
    // The call ends: the step dials again, with a new attempt's client_ref.
    w.db.prepare("UPDATE calls SET state = 'ended', ended_at = ? WHERE id = ?").run(iso(w.r.now()), callId);
    await w.tick();
    expect(dials(w)).toHaveLength(1);
    expect(rowsOf(w, p.id).at(-1)).toEqual({ step_id: 's1', attempt: 4, channel: 'voice', outcome: 'sent', reason: null });
    expect(w.db.prepare("SELECT COUNT(*) FROM workflow_run_steps WHERE outcome = 'failed'").pluck().get()).toBe(0);
  });

  it('a call whose end never arrives is closed by FD-64\'s sweep and the run advances without a text', async () => {
    const w = await world({ people: 2 });
    const [connected, ringing] = w.people as [Person, Person];
    // One call was answered by a person and its ended status never came; the other still rings.
    setMode(w, connected, 'person');
    await w.tick();
    const ids = new Map(dials(w).map((d) => [d.to, d.id]));
    expect([...ids.keys()].sort()).toEqual([connected.phone, ringing.phone].sort());
    await until('both calls are recorded', () => callOf(w, ids.get(connected.phone) as string) && callOf(w, ids.get(ringing.phone) as string));
    await until('the person answered', () => callOf(w, ids.get(connected.phone) as string)?.answered_by === 'person');
    // The call ends at the provider's own pace: not at all here. The sweep takes it after 30 minutes.
    w.r.advance(31 * MIN);
    expect(await sweepLostCalls(w.deps)).toHaveLength(2);
    // The connected call was answered: the run moves on with no text now or later.
    expect(callOf(w, ids.get(connected.phone) as string)).toMatchObject({ end_reason: 'lost', answered_by: 'person' });
    expect(runOf(w, connected.id)).toMatchObject({ state: 'active', next_step_id: 's2' });
    expect(rowsOf(w, connected.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: 'call:answered' }]);
    // The ringing one was lost before an answer: unanswered, so its text goes at the next opening.
    expect(runOf(w, ringing.id)).toMatchObject({ state: 'active', next_step_id: 's1', next_due_at: iso(phx(WED, '10:00')) });
    expect(texts(w)).toEqual([]);
    w.goTo(WED, '10:00');
    await w.tick();
    expect(texts(w).map((m) => m.to)).toEqual([ringing.phone]);
  });

  it('a call still not ended after two waits advances the run without a text', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    await w.tick();
    const id = firstDial(w).id;
    await until('the call is recorded', () => callOf(w, id));
    // The call rings on; the run waits 30 minutes, twice, and then moves on.
    for (let n = 1; n <= 2; n += 1) {
      w.r.advance(30 * MIN);
      await w.tick();
      expect(rowsOf(w, p.id).filter((x) => x.reason === 'call_pending')).toHaveLength(n);
      expect(runOf(w, p.id)).toMatchObject({ next_step_id: 's1', next_due_at: iso(w.r.now() + 30 * MIN) });
    }
    w.r.advance(30 * MIN);
    await w.tick();
    expect(rowsOf(w, p.id).filter((x) => x.reason === 'call_pending')).toHaveLength(2);
    expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's2' });
    expect(texts(w)).toEqual([]);
    expect(dials(w)).toHaveLength(1);
  });

  it('with no voice channel a call step sends its fallback at once', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    w.db.prepare("UPDATE integrations SET enabled = 0 WHERE kind = 'channel' AND role = 'voice'").run();
    w.deps.channels.reload();
    await w.tick();
    expect(dials(w)).toEqual([]);
    expect(texts(w).map((m) => [m.to, m.body])).toEqual([[p.phone, fallbackText(w, p.first_name)]]);
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'sms', outcome: 'sent', reason: null }]);
    expect(runOf(w, p.id)).toMatchObject({ next_step_id: 's2', last_step_id: 's1' });
  });

  it('with no model key a call step sends its fallback at once, and the preview shows SMS', async () => {
    const w = await world();
    const p = w.people[0] as Person;
    Object.assign(w.deps.env, { OPENAI_API_KEY: '', DEEPINFRA_API_KEY: '' });
    expect(voiceReadiness(w.deps)).toEqual({ channel: true, llm: false });
    // The preview reads the same predicate: a text, not a call.
    const wf = getWorkflow(w.db, 'recall') as NonNullable<ReturnType<typeof getWorkflow>>;
    const preview = previewCadence(w.deps, wf, wf.settings as CadenceSettings, w.aud, new Date(w.r.now()));
    expect(preview.first_batch.map((m) => [m.patient_id, m.step_id, m.channel])).toEqual([[p.id, 's1', 'sms']]);
    await w.tick();
    expect(dials(w)).toEqual([]);
    expect(texts(w).map((m) => m.to)).toEqual([p.phone]);
    expect(rowsOf(w, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'sms', outcome: 'sent', reason: null }]);
  });

  it('a patient whose phone preference is off, or a run with no linked patient, gets the fallback at once and no dial', async () => {
    const off = await world();
    const p = off.people[0] as Person;
    // Dentrix's phone preference, as the mirror holds it after a spoken "stop calling".
    off.db.prepare('UPDATE crm_patients SET contact_phone = 0 WHERE id = ?').run(p.id);
    await off.tick();
    expect(dials(off)).toEqual([]);
    expect(texts(off).map((m) => [m.to, m.body])).toEqual([[p.phone, fallbackText(off, p.first_name)]]);
    expect(rowsOf(off, p.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'sms', outcome: 'sent', reason: null }]);

    // A run whose subject is a conversation has no patient: FD-73 decides calls to leads, so a text goes now.
    const convs = new Set<number>();
    const lead = await world({
      people: 0,
      audience: (base) => ({
        ...base,
        key: 'conv_aud',
        subject: 'conversation',
        goal: null,
        members: (db) =>
          (db.prepare("SELECT id, patient_id FROM conversations WHERE kind = 'patient' ORDER BY id").all() as { id: number; patient_id: string | null }[])
            .filter((c) => convs.has(c.id))
            .map((c) => ({ subject_id: `c_${c.id}`, patient_id: c.patient_id, conversation_id: c.id, audience_ref: 'lead', anchor: TUE, rank: 0, first_name: 'Quill', language: 'en' })),
        stillMatches: () => true,
        goalMet: () => null,
      }),
    });
    const { conversation } = openPatientConversation(lead.db, { channel: 'sms', address: '+14805550161' }, { kind: 'system' });
    convs.add(conversation.id);
    await lead.tick();
    expect(dials(lead)).toEqual([]);
    expect(rowsOf(lead, `c_${conversation.id}`)).toEqual([{ step_id: 's1', attempt: 1, channel: 'sms', outcome: 'sent', reason: null }]);
    expect(texts(lead).map((m) => m.to)).toEqual(['+14805550161']);
  });
});

describe('when the call ends', () => {
  /** Every patient's dial placed by one tick, each call recorded and still ringing: the calls' record ids, in order. */
  async function dialAll(w: World): Promise<number[]> {
    await w.tick();
    const ids: number[] = [];
    for (const p of w.people) {
      const placed = dials(w).find((d) => d.to === p.phone);
      expect(placed, 'the call to the patient').toBeDefined();
      ids.push(((await until('the call is recorded', () => callOf(w, (placed as { id: string }).id))) as { id: number }).id);
    }
    return ids;
  }
  const endNoAnswer = (w: World, id: number) => finishCall(w.deps, id, { end_reason: 'no_answer', duration_s: null });

  it('the end handler acts once, and not on a run that has moved on or exited', async () => {
    const w = await world({ people: 3 });
    const [once, moved, exited] = w.people as [Person, Person, Person];
    const ids = await dialAll(w);
    // The run moved on past the step, or ended, before the call's end came.
    w.db.prepare("UPDATE workflow_runs SET next_step_id = 's2' WHERE subject_id = ?").run(moved.id);
    stopRun(w.db, runOf(w, exited.id).id, { kind: 'system' });
    const movedDue = runOf(w, moved.id).next_due_at;
    w.r.advance(10 * MIN);
    for (const id of ids) await endNoAnswer(w, id);
    // The run that was on its step: unanswered, so its next day at the step's time.
    expect(runOf(w, once.id)).toMatchObject({ next_step_id: 's1', next_due_at: iso(phx(WED, '10:00')) });
    expect(rowsOf(w, once.id)).toEqual([{ step_id: 's1', attempt: 1, channel: 'voice', outcome: 'sent', reason: 'call:unanswered' }]);
    // The others were left alone, and their rows say nothing of the call.
    expect(runOf(w, moved.id)).toMatchObject({ state: 'active', next_step_id: 's2', next_due_at: movedDue });
    expect(runOf(w, exited.id)).toMatchObject({ state: 'exited', exit_reason: 'stopped' });
    expect([moved, exited].map((p) => rowsOf(w, p.id).map((x) => x.reason))).toEqual([[null], [null]]);
    // A repeated end (a late sweep, a retried status) does nothing more: a day on, the run is not held again.
    w.goTo('2026-11-12', '12:00');
    const call = callRecord(w.db, ids[0] as number) as CallRecord;
    const acted = (): number => w.r.log.lines().filter((l) => l.msg === 'workflow call ended').length;
    expect(acted()).toBe(1);
    await workflowCallEnded.run(w.deps, call, new AbortController().signal);
    await workflowCallEnded.run(w.deps, call, new AbortController().signal);
    expect(acted()).toBe(1);
    expect(runOf(w, once.id)).toMatchObject({ next_step_id: 's1', next_due_at: iso(phx(WED, '10:00')) });
    expect(w.r.log.text()).not.toContain(once.phone);
  });

  it('the end handler and a due re-entry at once advance the run one step', async () => {
    const w = await world({ steps: [callStep('s1', 0), textStep('s2', 14), textStep('s3', 28)] });
    const p = w.people[0] as Person;
    const [id] = await dialAll(w);
    // The patient answered and the call ended; the re-entry (30 minutes on) and the end handler arrive together.
    const ended = endCallRecord(w.db, id as number, { end_reason: 'completed', duration_s: 30, answered_by: 'person' }) as CallRecord;
    w.r.advance(CALL_RESULT_WAIT_MS);
    await Promise.all([w.tick(), workflowCallEnded.run(w.deps, ended, new AbortController().signal)]);
    expect(runOf(w, p.id)).toMatchObject({ state: 'active', next_step_id: 's2', last_step_id: 's1' });
    expect(texts(w)).toEqual([]);
    expect(rowsOf(w, p.id).map((x) => [x.channel, x.outcome])).toEqual([['voice', 'sent']]);
    // Advanced once: a second advance from a reader of the step before changes nothing, even after the run was held.
    const runId = runOf(w, p.id).id;
    const system = { kind: 'system' } as const;
    deferRun(w.db, runId, new Date(w.r.now() + 3 * 86_400_000), 'test', system);
    const held = runOf(w, p.id).next_due_at;
    expect(advanceRun(w.db, runId, new Date(w.r.now()), system, { step_id: 's1' })).toBe(false);
    expect(runOf(w, p.id)).toMatchObject({ next_step_id: 's2', last_step_id: 's1', next_due_at: held });
    // A reader of s2 may advance it, once.
    expect(advanceRun(w.db, runId, new Date(w.r.now()), system, { step_id: 's2' })).toBe(true);
    expect(advanceRun(w.db, runId, new Date(w.r.now()), system, { step_id: 's2' })).toBe(false);
    expect(runOf(w, p.id)).toMatchObject({ next_step_id: 's3', last_step_id: 's2' });
    // And a run that is no longer active is never advanced.
    stopRun(w.db, runId, system);
    expect(advanceRun(w.db, runId, new Date(w.r.now()), system, { step_id: 's3' })).toBe(false);
    expect(runOf(w, p.id)).toMatchObject({ state: 'exited', exit_reason: 'stopped', next_due_at: null });
  });
});

describe('the readiness of a dial', () => {
  it('a dial is ready only with a voice channel and an LLM key, as voiceReadiness reads them', async () => {
    const w = await world();
    const cases = [
      { channel: false, key: false, ready: false },
      { channel: true, key: false, ready: false },
      { channel: false, key: true, ready: false },
      { channel: true, key: true, ready: true },
    ];
    for (const c of cases) {
      w.db.prepare("UPDATE integrations SET enabled = ? WHERE kind = 'channel' AND role = 'voice'").run(c.channel ? 1 : 0);
      w.deps.channels.reload();
      Object.assign(w.deps.env, { OPENAI_API_KEY: c.key ? 'sk-test' : '', DEEPINFRA_API_KEY: c.key ? 'di-test' : '' });
      expect(voiceReadiness(w.deps), JSON.stringify(c)).toEqual({ channel: c.channel, llm: c.key });
      expect(dialReady(w.deps), JSON.stringify(c)).toBe(c.ready);
    }
    // The other provider's key counts when the practice runs on it.
    w.db.prepare("INSERT INTO settings (key, value) VALUES ('llm_provider', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify('deepinfra'));
    w.db.prepare("UPDATE integrations SET enabled = 1 WHERE kind = 'channel' AND role = 'voice'").run();
    w.deps.channels.reload();
    Object.assign(w.deps.env, { OPENAI_API_KEY: '', DEEPINFRA_API_KEY: 'di-test' });
    expect(dialReady(w.deps)).toBe(true);
  });
});
