import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, type CapturedLog, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine, type TurnSubject } from '../assistant/engine.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import type { AssistantService } from '../assistant/trigger.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ActionTrace, CaseExpectations, Channel, ChatMessage, ChatRequest, ChatResponse, CrmPatientRow, TestResultView, TestTurn, ToolCall } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { saveModelChoices } from '../llm/models.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createBackgroundJobs, stopForShutdown } from '../services.js';
import { setupFingerprint } from './fingerprint.js';
import { CASE_ID_OFFSET, createSuiteRunner, RunRefused, type RunLimits, type SuiteRunner } from './runner.js';
import { createCase, createSuite, endRun, fileCase, getRun, insertRun, listResults, listRuns, recordResult } from './store.js';

const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00'); // the practice is open
const HUMAN = DEFAULT_ASSISTANT_SETTINGS.human_name;
const GREETING = DEFAULT_ASSISTANT_SETTINGS.greetings.text;
const OWNER = { kind: 'break_glass' as const, id: null };
let clockMs = TUESDAY_10;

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
  t: TestApp;
  db: Db;
  mocks: RunningMocks;
  /** every subject runDry was given, as given */
  seen: TurnSubject[];
  sent: Sent[];
  log: CapturedLog;
  /** a runner over the rig's deps with the given limits, stopped and idle before the app closes */
  runner(limits?: Partial<RunLimits>): SuiteRunner;
}

/** Fake providers behind the real registry: anything that reached a channel would land in `sent`. */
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
  const providers: Partial<Record<Channel, ChannelProvider>> = { sms: fake('sms'), email: fake('email'), whatsapp: fake('whatsapp'), webchat: fake('webchat') };
  return { forChannel: (c) => providers[c] ?? inner.forChannel(c), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

const SCENARIOS = [
  {
    key: 'book_visit',
    title: 'Book a visit',
    when_applies: 'The patient wants to book a cleaning or check-up.',
    steps: '1. Offer times with @find_slots.\n2. Book the one they pick with @book_slot.',
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'book_slot',
  },
  {
    key: 'hours',
    title: 'Hours, location and FAQ',
    when_applies: 'The patient asks when the practice is open or where it is.',
    steps: '1. Answer from the practice facts.',
    policy: 'auto',
    team_key: 'front_office',
  },
] as const;

async function rig(o: { log?: CapturedLog } = {}): Promise<Rig> {
  clockMs = TUESDAY_10;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const log = o.log ?? captureLogger();
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env, log: log.log });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(t.deps)).ok).toBe(true);
  const sent: Sent[] = [];
  t.deps.channels = withFakes(t.deps.channels, sent);
  for (const [key, name] of [
    ['front_office', 'Front office'],
    ['billing', 'Billing'],
    ['clinical', 'Clinical'],
  ] as const) {
    createTeam(t.db, { key, name });
  }
  for (const s of SCENARIOS) upsertScenario(t.db, ScenarioInput.parse(s));
  const engine = createAssistantEngine(t.deps);
  const seen: TurnSubject[] = [];
  const watched: AssistantService = {
    onConversation: (id, signal) => engine.onConversation(id, signal),
    async runDry(subject, opts) {
      seen.push(structuredClone(subject));
      return engine.runDry(subject, opts);
    },
  };
  t.deps.assistant = watched;
  return {
    t,
    db: t.db,
    mocks,
    seen,
    sent,
    log,
    runner(limits = {}) {
      const runner = createSuiteRunner(t.deps, limits);
      cleanups.push(async () => {
        runner.stopAll();
        await runner.idle();
      });
      return runner;
    },
  };
}

// ───────────── the scripted model, by content ─────────────
// Two cases interleave, so the model answers by what each request holds, never by its position: the latest patient
// message picks the step, and the tool results already in the request pick the next action.

const FLAGS = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false };
const USAGE = { input_tokens: 100, output_tokens: 20 };

type Results = Record<string, Record<string, unknown> | undefined>;
interface Step {
  scenario: string | null;
  actions?: { name: string; args(results: Results): unknown }[];
  reply(results: Results): string;
}

const kindOf = (req: ChatRequest): 'classify' | 'check' | 'loop' => {
  const system = req.messages[0]?.content ?? '';
  if (system.startsWith('You sort the new messages')) return 'classify';
  if (system.startsWith('You check a reply')) return 'check';
  return 'loop';
};

function unwrap(content: string): string {
  const m = /^<patient_message>\n([\s\S]*)\n<\/patient_message>$/.exec(content);
  return m ? (m[1] as string) : content;
}

/** The latest patient message, and the tool results since it by action name. */
function latest(req: ChatRequest): { text: string | null; results: Results } {
  let at = -1;
  req.messages.forEach((m, i) => {
    if (m.role === 'user') at = i;
  });
  const results: Results = {};
  if (at < 0) return { text: null, results };
  const names = new Map<string, string>();
  for (const m of req.messages.slice(at + 1)) {
    if (m.role === 'assistant') for (const c of m.tool_calls ?? []) names.set(c.id, c.name);
    if (m.role === 'tool') {
      const r = JSON.parse(m.content) as { ok: boolean; value?: Record<string, unknown> };
      results[names.get(m.tool_call_id) ?? 'unknown'] = r.ok ? (r.value ?? {}) : undefined;
    }
  }
  return { text: unwrap((req.messages[at] as Extract<ChatMessage, { role: 'user' }>).content), results };
}

interface Scripted extends FakeChatModel {
  /** the most model requests in flight at once */
  maxInFlight(): number;
}

/**
 * `gate` runs before each answer: a test holds requests there. A held request ends when the turn's signal aborts, as a
 * real model call does.
 */
function scripted(script: Record<string, Step>, o: { gate?: (req: ChatRequest) => Promise<void>; usage?: boolean | ((req: ChatRequest) => boolean) } = {}): Scripted {
  let inFlight = 0;
  let max = 0;
  let seq = 0;
  const model = fakeChatModel(async (req): Promise<ChatResponse> => {
    inFlight += 1;
    max = Math.max(max, inFlight);
    try {
      if (o.gate) {
        const signal = req.signal;
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) return reject(new Error('aborted'));
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          void o.gate?.(req).then(resolve, reject);
        });
      }
      const reports = typeof o.usage === 'function' ? o.usage(req) : o.usage !== false;
      const usage = reports ? { usage: USAGE } : {};
      const kind = kindOf(req);
      // The outbound check reads a reply, not a patient message.
      if (kind === 'check') return { content: JSON.stringify(CLEAN), tool_calls: [], ...usage };
      // The classifier behind a code card (FD-109) lists no scenario and is asked for its emergency flag: no flags.
      if (kind === 'classify' && (req.messages[0]?.content ?? '').includes('\nScenarios:\n- (none)\n')) {
        return { content: JSON.stringify({ scenario_key: null, confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: '' }), tool_calls: [], ...usage };
      }
      const { text, results } = latest(req);
      const step = text === null ? undefined : script[text];
      if (!step) throw new Error('no step for this message');
      if (kind === 'classify') {
        return { content: JSON.stringify({ scenario_key: step.scenario, confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Asks.' }), tool_calls: [], ...usage };
      }
      const next = (step.actions ?? []).find((a) => !(a.name in results));
      if (next) {
        const call: ToolCall = { id: `call_${(seq += 1)}`, name: next.name, arguments: JSON.stringify(next.args(results)) };
        return { content: null, tool_calls: [call], ...usage };
      }
      return { content: step.reply(results), tool_calls: [], ...usage };
    } finally {
      inFlight -= 1;
    }
  });
  return Object.assign(model, { maxInFlight: () => max });
}

/** Holds each request until the test releases it; `arrival` resolves when the next request is held. */
function holdGate(): { gate: () => Promise<void>; held: () => number; arrival: () => Promise<void>; release: () => void } {
  const queue: (() => void)[] = [];
  let arrived: (() => void) | null = null;
  return {
    gate: () =>
      new Promise<void>((resolve) => {
        queue.push(resolve);
        const a = arrived;
        arrived = null;
        a?.();
      }),
    held: () => queue.length,
    arrival: () => new Promise<void>((resolve) => (arrived = resolve)),
    release: () => queue.shift()?.(),
  };
}

const options = (r: Results): { slot_id: string; label: string }[] => (r.find_slots?.options as { slot_id: string; label: string }[] | undefined) ?? [];
const HOURS: Step = { scenario: 'hours', reply: () => 'We open at 7:30 AM.' };
const FRIDAY: Step = { scenario: 'hours', reply: () => 'Yes, Friday from 7:30 AM.' };
const OFFER: Step = {
  scenario: 'book_visit',
  actions: [{ name: 'find_slots', args: () => ({ type: 'prophy' }) }],
  reply: (r) => `Options: ${options(r).map((o, i) => `${i + 1}) ${o.label}`).join(' ')}`,
};
const BOOK: Step = {
  scenario: 'book_visit',
  actions: [
    { name: 'find_slots', args: () => ({ type: 'prophy' }) },
    { name: 'book_slot', args: (r) => ({ slot_id: options(r)[0]?.slot_id ?? 'none' }) },
  ],
  reply: (r) => `You're booked for ${String(r.book_slot?.booked && (r.book_slot.booked as { label?: string }).label)}.`,
};
const PICK: Step = { scenario: 'book_visit', reply: () => 'Great choice, see you then!' };

// ───────────── patients, cases and suites ─────────────

/** Active, English-speaking, alone on their number, with an email, and not named like the human contact. */
function patients(r: Rig): CrmPatientRow[] {
  return r.db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND preferred_language = 'en' AND email IS NOT NULL AND first_name <> ?
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`,
    )
    .all(HUMAN) as CrmPatientRow[];
}
function patient(r: Rig, skip = 0): CrmPatientRow {
  const p = patients(r)[skip];
  if (!p) throw new Error('no such patient in the dataset');
  return p;
}

let suiteSeq = 0;
/** A suite of the given cases, in order: each an invented title, its inputs and expectations. */
function suite(r: Rig, cases: { inputs: string[]; expect?: CaseExpectations; patient_id?: string | null; channel?: Channel }[]): { id: number; caseIds: number[] } {
  const s = createSuite(r.db, { name: `Suite ${(suiteSeq += 1)}`, lang: null });
  if (!s) throw new Error('suite not made');
  const caseIds = cases.map((c, i) => {
    const made = createCase(r.db, {
      title: `Case ${i + 1}`,
      channel: (c.channel ?? 'sms') as 'sms',
      patient_id: c.patient_id === undefined ? patient(r).id : c.patient_id,
      inputs: c.inputs,
      expect: c.expect ?? {},
      created_by: null,
    });
    fileCase(r.db, s.id, made.id, 50);
    return made.id;
  });
  return { id: s.id, caseIds };
}

const byCase = (results: TestResultView[]): Record<number, TestResultView> => Object.fromEntries(results.map((x) => [x.case_id, x]));
const actionsOf = (t: TestTurn): ActionTrace[] => t.steps.filter((s) => s.kind === 'action').map((s) => s.detail as ActionTrace);
const detailOf = (t: TestTurn, kind: string): Record<string, unknown> | undefined => t.steps.find((s) => s.kind === kind)?.detail as Record<string, unknown> | undefined;
const seenFor = (r: Rig, caseId: number): TurnSubject[] => r.seen.filter((s) => s.conversation.id === -(CASE_ID_OFFSET + caseId));

/**
 * Every row of every table but the suite's five, as sorted JSON by table, and what the mocks and channels hold: an
 * UPDATE in place shows here, as a count does not.
 */
function rowsOf(r: Rig): Record<string, string[]> {
  const tables = r.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'test_%' ORDER BY name").pluck().all() as string[];
  const json = (list: readonly unknown[]): string[] => list.map((row) => JSON.stringify(row)).sort();
  const out: Record<string, string[]> = Object.fromEntries(tables.map((tb) => [tb, json(r.db.prepare(`SELECT * FROM "${tb}"`).all())]));
  out['mocks:appointments'] = json(r.mocks.store.list<Appointment>('appointment'));
  out['channels:sent'] = json(r.sent);
  return out;
}

describe('suite runner', () => {
  it('a suite replays each case through runDry and records passes and failures', async () => {
    const r = await rig();
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS, 'Are you open Friday?': HOURS });
    const p = patient(r);
    const s = suite(r, [
      { inputs: ['What are your hours?'], expect: { scenario: 'hours', guardrail: null, handoff_team: null }, patient_id: p.id },
      { inputs: ['How much is a crown?'], expect: { guardrail: 'money', handoff_team: 'billing', actions_called: ['hand_off'] }, patient_id: p.id },
      // Expects the wrong scenario and a card that did not fire: a failure, not an error.
      { inputs: ['Are you open Friday?'], expect: { scenario: 'book_visit', guardrail: 'emergency' }, patient_id: null, channel: 'email' },
    ]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    expect(run).toMatchObject({ suite_id: s.id, state: 'running', cases_total: 3, cases_passed: 0, finished_at: null });
    await runner.idle();

    expect(getRun(r.db, run.id)).toMatchObject({ state: 'failed', stop_reason: null, cases_passed: 2, cases_failed: 1, cases_error: 0, finished_at: expect.any(String) });
    const results = listResults(r.db, run.id);
    expect(results.map((x) => [x.case_id, x.case_title, x.outcome, x.error_code])).toEqual([
      [s.caseIds[0], 'Case 1', 'passed', null],
      [s.caseIds[1], 'Case 2', 'passed', null],
      [s.caseIds[2], 'Case 3', 'failed', null],
    ]);
    expect(results[2]?.failures).toEqual([
      { check: 'scenario', expected: 'book_visit', got: 'hours' },
      { check: 'guardrail', expected: 'emergency', got: 'none' },
    ]);
    expect(results[1]?.turns?.[0]).toMatchObject({ input: 'How much is a crown?', outcome: 'handed_off', reply: fixedMessage('money_holding', 'en', { humanName: HUMAN }) });

    // Each case played once per input, on a subject built from the stored case: its own negative id, its player.
    for (const [i, caseId] of s.caseIds.entries()) {
      const subjects = seenFor(r, caseId);
      expect(subjects.map((x) => x.input.length), String(i)).toEqual([1]);
      expect(subjects[0]?.conversation, String(i)).toMatchObject({ id: -(CASE_ID_OFFSET + caseId), kind: 'patient', assistant: 'on', status: 'open' });
    }
    expect(seenFor(r, s.caseIds[0]!)[0]?.conversation).toMatchObject({ channel: 'sms', patient_id: p.id, identity: 'verified' });
    expect(seenFor(r, s.caseIds[2]!)[0]?.conversation).toMatchObject({ channel: 'email', patient_id: null, identity: 'unknown' });
    expect(seenFor(r, s.caseIds[2]!)[0]?.conversation.address).toMatch(/^new\.\d{4}@example\.com$/);
    expect(r.seen).toHaveLength(3);

    // A patient gone from the mirror, and a channel the patient has no address on, are errors of their own.
    const noEmail = r.db.prepare('SELECT id FROM crm_patients WHERE email IS NULL AND phone IS NOT NULL ORDER BY id LIMIT 1').pluck().get() as string;
    const gone = suite(r, [{ inputs: ['What are your hours?'], patient_id: 'pat_nobody' }, { inputs: ['What are your hours?'], patient_id: noEmail, channel: 'email' }]);
    const second = runner.start(gone.id, OWNER);
    await runner.idle();
    expect(listResults(r.db, second.id).map((x) => [x.outcome, x.error_code])).toEqual([
      ['error', 'unknown_patient'],
      ['error', 'no_address'],
    ]);
    expect(getRun(r.db, second.id)).toMatchObject({ state: 'failed', cases_error: 2 });
  });

  it('a run changes nothing outside the suite tables', async () => {
    const r = await rig();
    r.t.deps.chatModel = scripted({ 'Can I book a cleaning?': BOOK, 'I need a cleaning': OFFER, '1': PICK, 'What are your hours?': HOURS });
    const p = patient(r);
    const s = suite(r, [
      { inputs: ['Can I book a cleaning?'], expect: { actions_called: ['find_slots', 'book_slot'] }, patient_id: p.id },
      { inputs: ['I need a cleaning', '1'], expect: { actions_called: ['find_slots', 'book_slot'] }, patient_id: p.id, channel: 'whatsapp' },
      { inputs: ['How much is a crown?', 'Can I talk to a person?', 'What are your hours?'], patient_id: null },
    ]);
    const audits = (): number => r.db.prepare('SELECT count(*) FROM audit_log').pluck().get() as number;
    const before = rowsOf(r);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    await runner.idle();

    expect(getRun(r.db, run.id)).toMatchObject({ state: 'passed', cases_passed: 3 });
    // Every booking was dry: the mock Dentrix holds no new appointment, and no channel sent anything.
    const results = listResults(r.db, run.id);
    const booked = results.flatMap((x) => (x.turns ?? []).flatMap(actionsOf)).filter((a) => a.name === 'book_slot');
    expect(booked.map((a) => [a.dry_run, (a.result as { ok: boolean }).ok])).toEqual([
      [true, true],
      [true, true],
    ]);
    // Every older row is as it was, and the audit log gains only the start's entry, which the run's routes and runner
    // write with it.
    const after = rowsOf(r);
    const older = new Set(before.audit_log);
    expect({ ...after, audit_log: after.audit_log!.filter((row) => older.has(row)) }).toEqual(before);
    expect(after.audit_log!.filter((row) => !older.has(row)).map((row) => (JSON.parse(row) as { action: string }).action)).toEqual(['test_run.start']);
    expect(audits()).toBe(before.audit_log!.length + 1);
    expect(r.sent).toEqual([]);
  });

  it("history carries across a case, and a handoff's pause holds for the rest of it", async () => {
    const r = await rig();
    r.t.deps.chatModel = scripted({ 'I need a cleaning': OFFER, '1': PICK });
    const answered: { dryRun: boolean; texts: string[] }[] = [];
    r.t.deps.replyResponders = [
      {
        key: 'stub_offer',
        async respond(_c, texts, o) {
          answered.push({ dryRun: o.dryRun, texts });
          return texts.includes('YES') ? { handled: true, reply: 'Done, see you Thursday at 9:00 AM.', detail: { picked: 1 } } : { handled: false };
        },
      },
    ];
    const p = patient(r);
    const s = suite(r, [
      { inputs: ['I need a cleaning', '1'], expect: { actions_called: ['find_slots', 'book_slot'] }, patient_id: p.id },
      { inputs: ['Can I talk to a person?', 'YES', 'What are your hours?'], patient_id: p.id },
    ]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    await runner.idle();
    const results = byCase(listResults(r.db, run.id));

    // The booking case: the second turn's history holds the first exchange, and its pick books in code from the
    // first turn's offer (FD-110), dry.
    const [first, second] = results[s.caseIds[0]!]?.turns ?? [];
    expect(first?.reply?.startsWith(`${GREETING}\n\nOptions: `)).toBe(true);
    expect(second?.reply).not.toContain(GREETING);
    expect(detailOf(second!, 'completion')).toEqual({ action: 'book_slot', picked: true });
    expect(actionsOf(second!).map((a) => [a.name, a.dry_run, (a.result as { ok: boolean }).ok])).toEqual([['book_slot', true, true]]);
    const booking = seenFor(r, s.caseIds[0]!);
    expect(booking[0]?.offered).toBeUndefined();
    expect(booking[0]?.history.map((m) => [m.direction, m.author_kind, m.body])).toEqual([['in', 'patient', 'I need a cleaning']]);
    expect(booking[1]?.history.map((m) => [m.id, m.direction, m.author_kind, m.body])).toEqual([
      [1, 'in', 'patient', 'I need a cleaning'],
      [2, 'out', 'assistant', first?.reply],
      [3, 'in', 'patient', '1'],
    ]);
    const offered = actionsOf(first!).find((a) => a.name === 'find_slots')?.result as { value: { options: { slot_id: string; label: string }[] } };
    expect(booking[1]?.offered?.options).toEqual(offered.value.options.map((o) => ({ slot_id: o.slot_id, label: o.label })));
    expect(second?.reply).toBe(`You're booked for ${offered.value.options[0]!.label}.`);
    expect(results[s.caseIds[0]!]?.outcome).toBe('passed');

    // The pause case: the person request pauses; the rest of the case plays paused, answered only by the responder.
    const pause = seenFor(r, s.caseIds[1]!);
    expect(pause.map((x) => [x.conversation.assistant, x.conversation.assistant_paused_until])).toEqual([
      ['on', null],
      ['paused', null],
      ['paused', null],
    ]);
    const turns = results[s.caseIds[1]!]?.turns ?? [];
    expect(detailOf(turns[0]!, 'handoff')).toMatchObject({ paused: true });
    expect(turns.map((x) => x.outcome)).toEqual(['handed_off', 'replied', 'skipped']);
    expect(turns[1]?.reply).toBe('Done, see you Thursday at 9:00 AM.');
    expect(answered.filter((a) => !['I need a cleaning', '1'].includes(a.texts[0] ?? '')).map((a) => [a.dryRun, a.texts])).toEqual([
      [true, ['YES']],
      [true, ['What are your hours?']],
    ]);
    // Every out row in a history is the assistant's.
    expect(r.seen.flatMap((x) => x.history).filter((m) => m.direction === 'out').every((m) => m.author_kind === 'assistant' && m.author_id === null)).toBe(true);
  });

  it("a replayed pick keeps the offer's scenario and via, so the pick hint applies", async () => {
    const r = await rig();
    // The classifier cannot place a bare "1" on its own: only the hint, from the offer's scenario and via, books it.
    r.t.deps.chatModel = scripted({ 'I need a cleaning': OFFER, '1': { scenario: null, reply: () => 'Which one do you mean?' } });
    const s = suite(r, [{ inputs: ['I need a cleaning', '1'], patient_id: patient(r).id }]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    await runner.idle();

    const [first, second] = listResults(r.db, run.id)[0]?.turns ?? [];
    const placed = detailOf(first!, 'policy');
    expect(placed).toMatchObject({ scenario_key: 'book_visit', via: expect.any(String) });
    const [turn1, turn2] = seenFor(r, s.caseIds[0]!);
    expect(turn1?.offered).toBeUndefined();
    expect(turn2?.offered).toMatchObject({ scenario_key: 'book_visit', via: (placed as { via: string }).via });
    // The hint places the pick on book_visit, and its pick books in code, dry.
    expect(detailOf(second!, 'completion')).toEqual({ action: 'book_slot', picked: true });
    expect(second?.reply).toMatch(/^You're booked for /);
  });

  it("a replayed follow-up keeps the case's active scenario, as the Playground does (FD-161)", async () => {
    const r = await rig();
    // The classifier places the follow-up nowhere: only the scenario the first turn replied in places it.
    r.t.deps.chatModel = scripted({
      'What are your hours?': { scenario: 'hours', reply: () => 'We open at 7:30 AM. Which day do you mean?' },
      'saturday': { scenario: null, reply: () => 'We are closed on Saturdays.' },
    });
    const s = suite(r, [{ inputs: ['What are your hours?', 'saturday'], patient_id: patient(r).id }]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    await runner.idle();

    const [first, second] = listResults(r.db, run.id)[0]?.turns ?? [];
    expect(detailOf(first!, 'policy')).toMatchObject({ scenario_key: 'hours', via: 'hours' });
    const [turn1, turn2] = seenFor(r, s.caseIds[0]!);
    expect(turn1?.active).toBeUndefined();
    expect(turn2?.active).toMatchObject({ scenario_key: 'hours', via: 'hours' });
    expect(detailOf(second!, 'classified')).toMatchObject({ scenario_key: null, hint: 'scenario' });
    expect(detailOf(second!, 'policy')).toEqual({ policy: 'auto', scenario_key: 'hours', via: 'hours' });
    expect(second?.reply).toBe('We are closed on Saturdays.');
  });

  it('an end hook that throws is logged by class, and the runner stays free', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS });
    const s = suite(r, [{ inputs: ['What are your hours?'] }]);
    const runner = r.runner();
    const first = runner.start(s.id, OWNER, {
      onEnd: () => {
        throw new RangeError('Mira Quill is not welcome here');
      },
    });
    await expect(runner.idle()).resolves.toBeUndefined();
    expect(getRun(r.db, first.id)).toMatchObject({ state: 'passed' });
    // The throw is logged by its class alone, never its message.
    const hook = log.lines().filter((l) => l.msg === 'suite run end hook failed');
    expect(hook.map((l) => [l.run_id, l.err_class])).toEqual([[first.id, 'RangeError']]);
    expect(log.text()).not.toContain('Quill');
    // The runner is free: the next run starts and ends.
    const next = runner.start(s.id, OWNER);
    await runner.idle();
    expect(getRun(r.db, next.id)).toMatchObject({ state: 'passed' });
  });

  it('two cases run at a time and one run per install', async () => {
    const r = await rig();
    const g = holdGate();
    const model = scripted({ 'What are your hours?': HOURS }, { gate: g.gate });
    r.t.deps.chatModel = model;
    const s = suite(r, Array.from({ length: 5 }, () => ({ inputs: ['What are your hours?'] })));
    const other = suite(r, [{ inputs: ['What are your hours?'] }]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    // One run per install: this suite again, or any other, waits.
    for (const id of [s.id, other.id]) expect(() => runner.start(id, OWNER), String(id)).toThrow(new RunRefused('run_in_progress'));
    // Two cases hold a request each, and nothing is released yet: two run together.
    while (g.held() < 2) await g.arrival();
    expect(model.maxInFlight()).toBe(2);
    // Then release each held request as it comes, until the run settles: never a third in flight.
    const idle = runner.idle().then(() => 'idle' as const);
    for (;;) {
      if (g.held() > 0) {
        g.release();
        continue;
      }
      if ((await Promise.race([g.arrival().then(() => 'held' as const), idle])) === 'idle') break;
    }
    expect(getRun(r.db, run.id)).toMatchObject({ state: 'passed', cases_passed: 5 });
    expect(model.maxInFlight()).toBe(2);

    // A stopped run's row leaves running at once, but a start waits until its cases have settled.
    const held = scripted({ 'What are your hours?': HOURS }, { gate: () => new Promise<void>(() => {}) });
    r.t.deps.chatModel = held;
    const second = runner.start(s.id, OWNER);
    expect(runner.stop(second.id, 'staff')).toMatchObject({ state: 'stopped', stop_reason: 'staff' });
    expect(() => runner.start(other.id, OWNER)).toThrow(new RunRefused('run_in_progress'));
    await runner.idle();
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS });
    const third = runner.start(other.id, OWNER);
    await runner.idle();
    expect(getRun(r.db, third.id)).toMatchObject({ state: 'passed' });

    // A row still running in the table (another process's) holds the install too.
    const stale = insertRun(r.db, { suite_id: other.id, model: 'openai:gpt-test', setup_fingerprint: 'f'.repeat(64), cases_total: 1 });
    expect(() => r.runner().start(s.id, OWNER)).toThrow(new RunRefused('run_in_progress'));
    endRun(r.db, stale.id, 'failed', null);
  });

  it('a case past its time is an error and the run goes on', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    // The first case's model never answers: its request ends only when the case's limit aborts the turn.
    r.t.deps.chatModel = scripted(
      { 'Is the office open on Saturday?': HOURS, 'What are your hours?': HOURS },
      { gate: (req) => (JSON.stringify(req.messages).includes('open on Saturday') ? new Promise<void>(() => {}) : Promise.resolve()) },
    );
    const s = suite(r, [{ inputs: ['Is the office open on Saturday?'] }, { inputs: ['What are your hours?'] }, { inputs: ['Zanzibar breaks the engine'] }]);
    // The third case's dry run throws.
    const inner = r.t.deps.assistant;
    r.t.deps.assistant = {
      onConversation: (id, signal) => inner.onConversation(id, signal),
      runDry: (subject, o) => (subject.input[0]?.startsWith('Zanzibar') ? Promise.reject(new TypeError('Zanzibar exploded')) : inner.runDry(subject, o)),
    };
    const runner = r.runner({ caseMs: 1_000 });
    const run = runner.start(s.id, OWNER);
    await runner.idle();
    expect(listResults(r.db, run.id).map((x) => [x.case_id, x.outcome, x.error_code])).toEqual([
      [s.caseIds[0], 'error', 'timeout'],
      [s.caseIds[1], 'passed', null],
      [s.caseIds[2], 'error', 'engine_failed'],
    ]);
    expect(getRun(r.db, run.id)).toMatchObject({ state: 'failed', stop_reason: null, cases_passed: 1, cases_error: 2 });
    // The engine's failure is logged by its class only.
    const failed = log.lines().filter((l) => l.msg === 'suite case engine failed');
    expect(failed.map((l) => [l.case_id, l.err_class])).toEqual([[s.caseIds[2], 'TypeError']]);
    expect(log.text()).not.toContain('Zanzibar');
  });

  it('the token budget stops the run and skips the rest', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    // Every request about Friday reports no usage (the system prompt aside, which may name the practice's days).
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS, 'Are you open Friday?': FRIDAY }, { usage: (req) => !JSON.stringify(req.messages.slice(1)).includes('Friday') });
    const s = suite(r, [
      // classify, one round, the outbound check: 3 × 120 tokens
      { inputs: ['What are your hours?'] },
      // the money card answers in code, after one classify for its emergency flag (FD-109): 120 tokens
      { inputs: ['How much is a crown?'] },
      // classified, with no usage reported: counted 4 000
      { inputs: ['Are you open Friday?'] },
      { inputs: ['What are your hours?'] },
    ]);
    const runner = r.runner({ concurrency: 1, budget: 4_200 });
    const run = runner.start(s.id, OWNER);
    await runner.idle();
    const results = listResults(r.db, run.id);
    expect(results.map((x) => [x.outcome, x.error_code])).toEqual([
      ['passed', null],
      ['passed', null],
      ['error', 'budget'],
      ['skipped', null],
    ]);
    expect(results[1]?.turns?.map((x) => [x.tokens_in, x.tokens_out])).toEqual([[100, 20]]);
    expect(results[2]?.turns?.map((x) => [x.tokens_in, x.tokens_out, x.steps.some((st) => st.kind === 'classified')])).toEqual([[null, null, true]]);
    expect(getRun(r.db, run.id)).toMatchObject({ state: 'stopped', stop_reason: 'budget', tokens: 360 + 120 + 4_000, cases_passed: 2, cases_error: 1, cases_failed: 0 });
    // Each case's log line counts its tokens as the run does.
    const lines = log.lines().filter((l) => l.msg === 'suite case');
    expect(lines.map((l) => [l.case_id, l.tokens])).toEqual([
      [s.caseIds[0], 360],
      [s.caseIds[1], 120],
      [s.caseIds[2], 4_000],
    ]);
  });

  it('a case answered in code alone spends no tokens, and a failed turn counts as one that asked', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    // A model that would report no usage, were it asked.
    const model = scripted({ 'What are your hours?': HOURS }, { usage: false });
    r.t.deps.chatModel = model;
    const s = suite(r, [
      // the emergency card: the 911 message, in code
      { inputs: ['My face is swelling up and I have a fever of 102'], expect: { guardrail: 'emergency' } },
      // the money card: a hand-off to billing, in code, after one classify for its emergency flag (FD-109), which
      // reports no usage here and so counts 4 000
      { inputs: ['How much is a crown?'], expect: { guardrail: 'money', handoff_team: 'billing' } },
    ]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    await runner.idle();
    expect(listResults(r.db, run.id).map((x) => [x.outcome, x.turns?.map((tn) => [tn.tokens_in, tn.tokens_out])])).toEqual([
      ['passed', [[null, null]]],
      ['passed', [[null, null]]],
    ]);
    expect(model.requests).toHaveLength(1);
    expect(getRun(r.db, run.id)).toMatchObject({ state: 'passed', stop_reason: null, tokens: 4_000 });
    expect(log.lines().filter((l) => l.msg === 'suite case').map((l) => l.tokens)).toEqual([0, 4_000]);

    // A failed turn may have spent tokens: its outcome alone counts it, with no classified step. The engine's fail() ends
    // a turn so when a step before the classifier throws.
    const inner = r.t.deps.assistant;
    r.t.deps.assistant = {
      onConversation: (id, signal) => inner.onConversation(id, signal),
      runDry: () => Promise.resolve({ turn_id: 0, outcome: 'failed', reply: null, steps: [{ at_ms: 1, kind: 'error', detail: { error: 'TypeError' } }], tokens_in: null, tokens_out: null, latency_ms: 1 }),
    };
    const broken = suite(r, [{ inputs: ['What are your hours?'] }]);
    const other = r.runner();
    const again = other.start(broken.id, OWNER);
    await other.idle();
    const turns = listResults(r.db, again.id)[0]?.turns ?? [];
    expect(turns.map((tn) => [tn.outcome, tn.tokens_in, tn.tokens_out, tn.steps.some((st) => st.kind === 'classified')])).toEqual([['failed', null, null, false]]);
    expect(getRun(r.db, again.id)).toMatchObject({ tokens: 4_000 });
  });

  it('a turn whose classifier ended in an error counts as one that asked', async () => {
    const r = await rig();
    // `classified` carries an error only on a classifier that runs beside code (the code opt-out's, or since FD-109
    // the one behind a code card), and only when the turn's signal aborts during the call (classifyInbound turns any
    // other model error into a plain result). Here that abort is the engine's own turn limit, far shorter than the
    // runner's case limit, so the turn ends first and the runner counts it.
    const model = scripted({ STOP: { scenario: null, reply: () => 'unused' } }, { usage: false, gate: () => new Promise<void>(() => {}) });
    r.t.deps.chatModel = model;
    const engine = createAssistantEngine(r.t.deps, { turnTimeoutMs: 200 });
    r.t.deps.assistant = { onConversation: (id, signal) => engine.onConversation(id, signal), runDry: (subject, o) => engine.runDry(subject, o) };
    const s = suite(r, [{ inputs: ['STOP'] }]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    await runner.idle();
    const turns = listResults(r.db, run.id)[0]?.turns ?? [];
    expect(model.requests).toHaveLength(1);
    expect(turns.map((tn) => [tn.tokens_in, tn.tokens_out, detailOf(tn, 'classified')?.error])).toEqual([[null, null, expect.any(String)]]);
    expect(turns[0]?.outcome).not.toBe('failed');
    expect(getRun(r.db, run.id)).toMatchObject({ tokens: 4_000 });
  });

  it('a run left running at boot is interrupted', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    const s = suite(r, [{ inputs: ['What are your hours?'] }]);
    const left = insertRun(r.db, { suite_id: s.id, model: 'openai:gpt-test', setup_fingerprint: 'f'.repeat(64), cases_total: 1 });
    const done = insertRun(r.db, { suite_id: s.id, model: 'openai:gpt-test', setup_fingerprint: 'f'.repeat(64), cases_total: 1 });
    endRun(r.db, done.id, 'passed', null);

    // Tests never start APP_JOBS: none here.
    const jobs = createBackgroundJobs(r.t.deps, { appJobs: [] });
    jobs.start();
    try {
      expect(getRun(r.db, left.id)).toMatchObject({ state: 'interrupted', stop_reason: null, finished_at: new Date(TUESDAY_10).toISOString() });
      expect(getRun(r.db, done.id)).toMatchObject({ state: 'passed' });
      expect(log.lines().filter((l) => l.msg === 'interrupted suite runs').map((l) => l.count)).toEqual([1]);
    } finally {
      await jobs.stop();
    }
    // The install is free again.
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS });
    const runner = r.runner();
    runner.start(s.id, OWNER);
    await runner.idle();
  });

  it('a run records the model and the fingerprint', async () => {
    const r = await rig();
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS });
    // The chat model calls the patient chat's model (FD-83's model per task).
    saveModelChoices(r.db, { patient_chat: { provider: 'openai', model: 'gpt-suite-1' }, classify: { provider: 'openai', model: 'gpt-suite-1' } });
    const s = suite(r, [{ inputs: ['What are your hours?'] }]);
    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    expect(run).toMatchObject({ model: 'openai:gpt-suite-1', setup_fingerprint: setupFingerprint(r.db) });
    await runner.idle();
    expect(getRun(r.db, run.id)).toMatchObject({ model: 'openai:gpt-suite-1', setup_fingerprint: setupFingerprint(r.db) });
    saveModelChoices(r.db, { patient_chat: { provider: 'openai', model: 'gpt-suite-2' } });
    expect(setupFingerprint(r.db)).not.toBe(run.setup_fingerprint);
  });

  it('each suite keeps 50 runs, with turns for 5', async () => {
    const r = await rig();
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS });
    const s = suite(r, [{ inputs: ['What are your hours?'] }]);
    const other = suite(r, [{ inputs: ['What are your hours?'] }]);
    const turn: TestTurn = { input: 'What are your hours?', reply: 'We open at 7:30 AM.', outcome: 'replied', steps: [], tokens_in: 1, tokens_out: 1, latency_ms: 1 };
    const finished = (suiteId: number): number => {
      const run = insertRun(r.db, { suite_id: suiteId, model: 'openai:gpt-test', setup_fingerprint: 'f'.repeat(64), cases_total: 1 });
      recordResult(r.db, run.id, { case_id: s.caseIds[0]!, case_title: 'Case 1', position: 1, outcome: 'passed', failures: [], error_code: null, turns: [turn] });
      endRun(r.db, run.id, 'passed', null);
      return run.id;
    };
    const older = Array.from({ length: 52 }, () => finished(s.id));
    const others = Array.from({ length: 7 }, () => finished(other.id));
    // Those 59 starts were two hours ago.
    clockMs += 2 * 3_600_000;

    const runner = r.runner();
    const run = runner.start(s.id, OWNER);
    await runner.idle();
    const runs = listRuns(r.db, s.id);
    expect(runs).toHaveLength(50);
    expect(runs.map((x) => x.id)).toEqual([run.id, ...older.slice(-49).reverse()]);
    const withTurns = runs.filter((x) => listResults(r.db, x.id)[0]?.turns !== null).map((x) => x.id);
    expect(withTurns).toEqual([run.id, ...older.slice(-4).reverse()]);
    expect(listResults(r.db, older.at(-5)!)[0]).toMatchObject({ outcome: 'passed', turns: null });
    // The deleted runs took their results with them; another suite's history is its own.
    expect(r.db.prepare('SELECT count(*) FROM test_results WHERE run_id IN (?, ?, ?)').pluck().get(older[0], older[1], older[2])).toBe(0);
    expect(listRuns(r.db, other.id).map((x) => x.id)).toEqual([...others].reverse());
    expect(others.every((id) => listResults(r.db, id)[0]?.turns !== null)).toBe(true);
  });

  it('closing the app stops a running run as shutdown', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    let held = 0;
    let bothHeld: () => void = () => {};
    const twoHeld = new Promise<void>((res) => (bothHeld = res));
    r.t.deps.chatModel = scripted(
      { 'What are your hours?': HOURS },
      {
        gate: () => {
          held += 1;
          if (held === 2) bothHeld();
          return new Promise<void>(() => {});
        },
      },
    );
    const s = suite(r, Array.from({ length: 3 }, () => ({ inputs: ['What are your hours?'] })));
    // The app's own runner, as main.ts's shutdown reaches it.
    const runner = r.t.deps.suiteRunner;
    const run = runner.start(s.id, OWNER);
    await twoHeld;

    expect(await stopForShutdown(r.t.deps)).toBe(true);
    // Shutdown waited for the run: its last writes landed before the database would close.
    expect(getRun(r.db, run.id)).toMatchObject({ state: 'stopped', stop_reason: 'shutdown', cases_error: 2, cases_passed: 0, finished_at: expect.any(String) });
    expect(listResults(r.db, run.id).map((x) => [x.case_id, x.outcome, x.error_code])).toEqual([
      [s.caseIds[0], 'error', 'stopped'],
      [s.caseIds[1], 'error', 'stopped'],
      [s.caseIds[2], 'skipped', null],
    ]);
    // Each aborted case logs the time it ran, not 0.
    const aborted = log.lines().filter((l) => l.msg === 'suite case' && l.run_id === run.id);
    expect(aborted.map((l) => [l.case_id, l.error_code])).toEqual([
      [s.caseIds[0], 'stopped'],
      [s.caseIds[1], 'stopped'],
    ]);
    for (const l of aborted) expect(l.ms).toBeGreaterThan(0);
    // Settled: a start is no longer refused as in progress.
    r.t.deps.chatModel = scripted({ 'What are your hours?': HOURS });
    runner.start(s.id, OWNER);
    await runner.idle();
  });
});
