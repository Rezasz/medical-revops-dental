// Play the night, end to end (FD-48): the real app (the scheduler with Recall on, the signed webhooks, the assistant
// engine) over the mock Dentrix, messaging and payer providers and the night's script, all in this process and sharing
// the clock. The night is played once, in beforeAll, and each test asserts on its result. The scripted model below is a
// test double: the product never plays the night on one (without an LLM key the button is blocked).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, testEnv, TEST_SETTINGS_KEY, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine } from '../assistant/engine.js';
import { createAssistantTrigger } from '../assistant/trigger.js';
import type { Classification, OutboundFlags } from '../assistant/classify.js';
import { getScenario } from '../assistant/scenarios.js';
import { inboundIdle } from '../channels/inbound.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ChatRequest, ChatResponse, NightView, TodayResponse, ToolCall } from '../contracts.js';
import { runFullSync } from '../crm/sync.js';
import { isOptedOut } from '../gate/optOut.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, IncompleteNote, Patient } from '../integrations/contracts/pms.js';
import { demoOffsetMs, now, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { nightModule, vaStateOf } from '../mocks/night/module.js';
import { payerModule } from '../mocks/payer/module.js';
import { getPracticeProfile } from '../practice/profile.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { claimDaily } from '../workflows/scheduler.js';
import { seedWorkflows } from '../workflows/store.js';
import { WORKFLOW_SEEDS } from '../workflows/seeds.js';
import { RECALL_SEED } from '../workflows/seeds/recall.js';
import { TREATMENT_SEED } from '../workflows/seeds/treatment.js';
import { workflowHint } from '../workflows/hint.js';
import type { MocksAdmin } from './mocksAdmin.js';
import { addPips, markInterrupted, readNight, startNight } from './night.js';

const T0 = Date.parse('2026-11-10T22:00:00.000Z'); // Tuesday 15:00 in Phoenix
const FROM = '2026-11-10T23:30:00.000Z'; // closing, 16:30
const TO = '2026-11-11T14:00:00.000Z'; // Wednesday 07:00
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);

// ───────────── the scripted model (the test double) ─────────────

const FLAGS: Classification['flags'] = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN: OutboundFlags = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };
const kindOf = (req: ChatRequest): 'classify' | 'check' | 'loop' => {
  const system = req.messages[0]?.content ?? '';
  if (system.startsWith('You sort the new messages')) return 'classify';
  if (system.startsWith('You check a reply')) return 'check';
  return 'loop';
};
let callSeq = 0;
const say = (content: string): ChatResponse => ({ content, tool_calls: [] });
const call = (name: string, args: unknown): ChatResponse => ({ content: null, tool_calls: [{ id: `call_${(callSeq += 1)}`, name, arguments: JSON.stringify(args) } satisfies ToolCall] });
type Offer = { slot_id: string; label: string };

/** The patient's newest text in the request, and the tool results since it. */
function turnOf(req: ChatRequest): { text: string; tools: { name: string; value: Record<string, unknown> | undefined }[] } {
  const at = req.messages.findLastIndex((m) => m.role === 'user');
  const names = new Map<string, string>();
  for (const m of req.messages) if (m.role === 'assistant') for (const c of m.tool_calls ?? []) names.set(c.id, c.name);
  const tools = req.messages
    .slice(at + 1)
    .flatMap((m) => (m.role === 'tool' ? [{ name: names.get(m.tool_call_id) ?? '', value: (JSON.parse(m.content) as { value?: Record<string, unknown> }).value }] : []));
  const last = req.messages[at];
  return { text: last?.role === 'user' ? last.content : '', tools };
}

/**
 * What the assistant says, as a person at the desk would: it finds openings and offers one; when the patient takes "the
 * first one", it finds them again and books it. Each conversation is given its own opening (several patients answer
 * in the same step, and two cannot hold one chair). A money question never reaches the loop: the Money card answers.
 * Only an English "cleaning" is placed by the classifier; a short reply is left to the workflow's hint, as in
 * workflows/recall.test.ts.
 */
function scriptedNight(): FakeChatModel {
  const lanes = new Map<string, number>();
  const laneOf = (req: ChatRequest): number => {
    const key = req.messages.find((m) => m.role !== 'system')?.content ?? '';
    if (!lanes.has(key)) lanes.set(key, lanes.size);
    return lanes.get(key) as number;
  };
  return fakeChatModel((req) => {
    const kind = kindOf(req);
    const { text, tools } = turnOf(req);
    const spanish = /[¿áéíóúñ]/.test(text);
    if (kind === 'classify') {
      const money = /payment plan/i.test(text);
      const places = /\bcleaning\b/i.test(text);
      return {
        content: JSON.stringify({ scenario_key: places ? 'recall_reply' : null, confidence: places ? 'high' : 'low', language: spanish ? 'es' : 'en', reason: 'scripted', flags: { ...FLAGS, money }, summary: 'Replies to a message.' }),
        tool_calls: [],
      };
    }
    if (kind === 'check') return { content: JSON.stringify(CLEAN), tool_calls: [] };
    const found = tools.find((t) => t.name === 'find_slots');
    const options = (found?.value?.options as Offer[] | undefined) ?? [];
    const booked = tools.find((t) => t.name === 'book_slot');
    const takes = /first one works|primera está bien/i.test(text);
    if (!found) return call('find_slots', { type: 'prophy' });
    const pick = options.length > 0 ? options[laneOf(req) % options.length] : undefined;
    if (booked) return say(spanish ? `Listo, su cita es ${pick?.label}.` : `You're booked for ${pick?.label}.`);
    if (takes && pick) return call('book_slot', { slot_id: pick.slot_id });
    return say(spanish ? `La primera opción es ${pick?.label}. ¿Le sirve?` : `The first opening is ${pick?.label}. Does that work?`);
  });
}

// ───────────── the played night ─────────────

interface Played {
  t: TestApp;
  mocks: RunningMocks;
  night: NightView;
  /** the demo time at each scheduler tick */
  ticks: string[];
  /** the beforeAll's own duration */
  ms: number;
  today: TodayResponse;
  /** the log lines that carry a night id */
  nightLog: Record<string, unknown>[];
}
let played: Played;
let model: FakeChatModel;

beforeAll(async () => {
  const started = performance.now();
  setClockForTests(() => T0);
  const mocks = await startMocks({ modules: [dentrixModule, messagingModule, payerModule, nightModule] });
  const secret = (n: string): string => mocks.ctx.secret(n);
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCKS_ADMIN_TOKEN: mocks.adminToken,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    MOCK_PAYER_PORTAL_TOKEN: mocks.token('payer_portal'),
    MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
    MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
    MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
    MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
  });
  const captured = captureLogger();
  const t = await buildTestApp({ env, log: captured.log });
  const { deps, db } = t;
  seedConnectorsFromEnv(db, env, KEY);
  seedChannelsFromEnv(db, env, KEY);
  deps.channels.reload();
  seedAtlanticSetup(db);
  setOutreachPaused(db, false);
  expect((await runFullSync(deps)).ok).toBe(true);
  // Every workflow, as main.ts seeds them: the night runs beside treatment follow-up and the rest, which text before recall does.
  const seeded = seedWorkflows(db, 'atlantic', WORKFLOW_SEEDS);
  expect(seeded.skipped).toEqual([]);
  expect(seeded.written).toHaveLength(WORKFLOW_SEEDS.length);
  model = scriptedNight();
  deps.chatModel = model;
  deps.assistant = createAssistantEngine(deps);
  deps.turnHints = [workflowHint];
  // The assistant's quiet period after a message is 6 s in production; a step waits for it, so the test shortens it.
  deps.assistantTrigger = Object.assign(createAssistantTrigger(deps, { debounceMs: 250 }), { heard: [] });

  // The mocks' provider posts what the patients say to the app's own signed webhooks.
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  mocks.env.MOCKS_APP_WEBHOOK_BASE = `http://127.0.0.1:${(t.app.server.address() as { port: number }).port}/webhooks`;

  const ticks: string[] = [];
  const tick = deps.scheduler.tick.bind(deps.scheduler);
  deps.scheduler.tick = async () => {
    ticks.push(now().toISOString());
    // A stand-in for a daily job of FD-55 or FD-57 (a 02:00 check): it claims its day through the scheduler's own claimDaily.
    claimDaily(db, 'night_test_daily', '02:00', now(), getPracticeProfile(db));
    return tick();
  };

  const { night: started0, done } = startNight(deps, { kind: 'break_glass', id: null });
  expect(started0).toMatchObject({ state: 'running', from: FROM, to: TO });
  const night = await done;
  await inboundIdle();

  // Today at 07:00 on Wednesday, as the staff would open it.
  const owner = authCookie(t.app, db, { kind: 'owner' });
  const today = (await t.app.inject({ method: 'GET', url: '/api/today', headers: { cookie: owner } })).json() as TodayResponse;
  const nightLog = captured.lines().filter((l) => typeof l.night === 'string');
  played = { t, mocks, night, ticks, ms: Math.round(performance.now() - started), today, nightLog };
  process.stdout.write(`night.test beforeAll: ${played.ms} ms\n`);
}, 60_000);

afterAll(async () => {
  await played?.t.cleanup();
  await played?.mocks.close();
  setClockForTests(null);
});

// ───────────── what to read back ─────────────

const MIN = 60_000;
const db = () => played.t.db;
/** The cadence texts sent in the night, by every workflow, or by the one workflow `key`. */
const sentRows = (key?: string) =>
  db()
    .prepare(
      `SELECT s.at, w.subject_id FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id JOIN workflows f ON f.id = w.workflow_id
       WHERE s.outcome = 'sent' AND (? IS NULL OR f.key = ?) ORDER BY s.id`,
    )
    .all(key ?? null, key ?? null) as { at: string; subject_id: string }[];
const mockPatients = (): Patient[] => played.mocks.store.list<Patient>('patient');
const patientById = (id: string): Patient => mockPatients().find((p) => p.id === id) as Patient;
const inbound = () => listMockMessages(played.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'inbound').sort((a, b) => a.seq - b.seq);
const outbound = () => listMockMessages(played.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound').sort((a, b) => a.seq - b.seq);
const firedKeys = (): string[] => played.mocks.store.get<{ fired: string[] }>('night', 'state')?.fired ?? [];
/** The patient a rule fired for. */
const patientFor = (rule: string): Patient => {
  const key = firedKeys().find((k) => k.startsWith(`${rule}:`) && k.split(':').length === 2);
  if (!key) throw new Error(`${rule} did not fire`);
  return patientById(key.split(':')[1] as string);
};
const conversationOf = (p: Patient): number => db().prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = 'sms' AND address = ?").pluck().get(p.phone) as number;
const events = (conversation: number, type: string) =>
  (db().prepare('SELECT actor_kind, detail FROM conversation_events WHERE conversation_id = ? AND type = ? ORDER BY id').all(conversation, type) as { actor_kind: string; detail: string }[]).map((e) => ({
    actor_kind: e.actor_kind,
    detail: JSON.parse(e.detail) as Record<string, unknown>,
  }));
/** Practice time, as the staff read it. */
const practice = (iso: string): string => new Date(iso).toLocaleString('sv-SE', { timeZone: 'America/Phoenix' });

describe('play the night', () => {
  it('the night jumps to 16:30, sends recall only inside the evening window, plays the replies and ends at Wednesday 07:00 as done', () => {
    const { night, ticks } = played;
    expect(night).toMatchObject({ state: 'done', error: null, from: FROM, to: TO, at: TO });
    expect(night.finished_at).not.toBeNull();
    expect(readNight(db())).toEqual(night);

    // The scheduler ticked at every quarter hour, the first on closing and the last on 07:00.
    expect(practice(ticks[0] as string)).toBe('2026-11-10 16:30:00');
    expect(practice(ticks[ticks.length - 1] as string)).toBe('2026-11-11 07:00:00');
    expect(ticks).toHaveLength(59);
    expect(ticks.slice(1).map((t, i) => Date.parse(t) - Date.parse(ticks[i] as string))).toEqual(Array<number>(58).fill(15 * MIN));
    // Demo time stays where the night reached: the app's offset and, sharing the clock here, the mocks'.
    expect(demoOffsetMs()).toBe(Date.parse(TO) - T0);
    expect(now().toISOString()).toBe(TO);

    // The workflows' texts (Recall's among them) went out between 16:30 and the end of the send window (19:00, exclusive), and not after.
    const sent = sentRows();
    expect(sent.length).toBe(night.counts.sent);
    expect(sent.length).toBeGreaterThan(10);
    for (const s of sent) {
      const local = practice(s.at);
      expect(local >= '2026-11-10 16:30:00' && local < '2026-11-10 19:00:00', `${s.subject_id} sent at ${local}`).toBe(true);
    }
    // The mock provider holds exactly those texts, one per run step, plus the assistant's and the opt-out confirmation.
    expect(outbound().filter((m) => m.at >= '2026-11-11T02:00:00.000Z' && m.body.includes('Reply STOP')).length).toBe(0);

    // The scripted patients answered through the webhooks: every fired reply is a recorded inbound message, once.
    const replies = inbound();
    expect(replies.length).toBe(night.counts.reply);
    expect(replies.length).toBeGreaterThanOrEqual(9);
    for (const r of replies) {
      expect(db().prepare('SELECT COUNT(*) FROM conversation_messages WHERE provider_message_id = ?').pluck().get(r.id), r.id).toBe(1);
    }
    expect(firedKeys().map((k) => k.split(':')[0]).filter((r, i, a) => a.indexOf(r) === i).sort()).toEqual(['crown_question', 'day_close', 'recall_es', 'recall_yes_1', 'recall_yes_2', 'recall_yes_3', 'stop', 'va_booking']);
    // Nothing fired twice.
    expect(new Set(firedKeys()).size).toBe(firedKeys().length);
  });

  it('the recall yeses and the Spanish reply are booked by the assistant via wf:recall', () => {
    const sentTo = new Set(sentRows('recall').map((s) => s.subject_id));
    const booked: { rule: string; p: Patient }[] = ['recall_yes_1', 'recall_yes_2', 'recall_yes_3', 'recall_es'].map((rule) => ({ rule, p: patientFor(rule) }));
    expect(new Set(booked.map((b) => b.p.id)).size).toBe(4);
    const slots = new Set<string>();
    for (const { rule, p } of booked) {
      // Picked by data: a recipient of Recall's text, in the rule's language, not on the VA's plan.
      expect(sentTo.has(p.id), `${rule} was texted by Recall`).toBe(true);
      expect(p.preferred_language).toBe(rule === 'recall_es' ? 'es' : 'en');
      expect(p.insurance?.plan_type).not.toBe('va');
      const made = events(conversationOf(p), 'visit_booked');
      expect(made, rule).toHaveLength(1);
      expect(made[0]).toMatchObject({ actor_kind: 'assistant', detail: { via: 'wf:recall', rescheduled: false } });
      // The visit is in Dentrix itself: a hygiene visit for that patient, booked by the assistant.
      const visit = played.mocks.store.get<Appointment>('appointment', made[0]?.detail.appointment_id as string);
      expect(visit, rule).toMatchObject({ patient_id: p.id, type: 'prophy', booked_by: 'assistant', status: 'scheduled' });
      slots.add(`${visit?.date} ${visit?.start}`);
    }
    // Four patients, four chairs.
    expect(slots.size).toBe(4);
    // The night's five bookings: these four recall rules, and va_booking's pick, which the pick hint books (asserted in
    // the va_booking test).
    expect(played.night.counts.booked).toBe(5);
    // Each answered 20 minutes after Recall's text at the earliest, and the follow-up came after the practice's reply.
    for (const { rule, p } of booked) {
      const mine = [...inbound(), ...outbound()].filter((m) => (m.direction === 'inbound' ? m.from : m.to) === p.phone).sort((a, b) => a.seq - b.seq);
      expect(mine.map((m) => m.direction), rule).toEqual(['outbound', 'inbound', 'outbound', 'inbound', 'outbound']);
      expect(Date.parse((mine[1] as { at: string }).at) - Date.parse((mine[0] as { at: string }).at), rule).toBeGreaterThanOrEqual(20 * MIN);
    }
  });

  it('STOP opts the number out and nothing more is sent to it', () => {
    const p = patientFor('stop');
    expect(p.insurance?.plan_type).not.toBe('va');
    expect(isOptedOut(db(), 'sms', p.phone as string)).toBe(true);
    expect(played.night.counts.opt_out).toBe(1);
    const mine = [...inbound(), ...outbound()].filter((m) => (m.direction === 'inbound' ? m.from : m.to) === p.phone).sort((a, b) => a.seq - b.seq);
    // Recall's text, the patient's STOP, the one confirmation: and nothing through the rest of the night (to Wednesday 07:00).
    expect(mine.map((m) => [m.direction, m.body.slice(0, 22)])).toEqual([
      ['outbound', expect.stringContaining('')],
      ['inbound', 'STOP'],
      ['outbound', "You're unsubscribed fr"],
    ]);
    const stopAt = (mine[1] as { at: string }).at;
    expect(db().prepare("SELECT COUNT(*) FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE w.subject_id = ? AND s.outcome = 'sent' AND s.at > ?").pluck().get(p.id, stopAt)).toBe(0);
    // It happened at the step the patient wrote in, as an opt-out and a reply.
    const pip = played.night.pips.find((x) => x.kind === 'opt_out');
    expect(pip).toBeDefined();
    expect(played.night.pips.some((x) => x.kind === 'reply' && x.at === pip?.at)).toBe(true);
  });

  it('the crown question hands off to Billing and is on Today\'s Needs a person at 07:00', () => {
    const p = patientFor('crown_question');
    const conversation = conversationOf(p);
    // A patient with a proposed crown in a plan, asked unprompted at 20:15 (nobody with one was texted by Recall).
    expect(played.mocks.store.list<{ patient_id: string; items: { status: string; cdt_code: string }[] }>('treatment_plan').some((t) => t.patient_id === p.id && t.items.some((i) => i.status === 'proposed' && i.cdt_code.startsWith('D27')))).toBe(true);
    expect(events(conversation, 'handoff')).toEqual([{ actor_kind: 'assistant', detail: { team: 'billing', via: 'card:money' } }]);
    expect(events(conversation, 'visit_booked')).toEqual([]);
    expect(played.night.counts.handoff).toBeGreaterThanOrEqual(1);

    // Today opens on it: the demo clock is Wednesday 07:00, before the practice opens.
    const { today } = played;
    expect(today.date).toBe('2026-11-11');
    expect(today.office.state).toBe('before_open');
    const need = today.needs.items.find((n) => n.conversation_id === conversation);
    expect(need).toMatchObject({ reason: 'Money', team: { key: 'billing' } });
    expect(need?.preview).toBe('Is there any way to do a payment plan for the crown?');
    // And the night's bookings are on it: four via Recall, and the VA patient's, labelled by the stage that names its via.
    expect(today.booked.total).toBe(5);
    const vaVia = events(conversationOf(patientFor('va_booking')), 'visit_booked')[0]?.detail.via as string;
    const vaLabel = vaVia.startsWith('wf:')
      ? (db().prepare('SELECT name FROM workflows WHERE key = ?').pluck().get(vaVia.slice('wf:'.length)) as string | undefined)
      : getScenario(db(), vaVia)?.title;
    expect(vaLabel).toBeDefined();
    expect(today.booked.items.map((b) => b.via).sort()).toEqual(['Recall', 'Recall', 'Recall', 'Recall', vaLabel].sort());
    // from_recall is a recount of the night's bookings via wf:recall, as demo2.test.ts reads it.
    const vias = (db().prepare("SELECT detail FROM conversation_events WHERE type = 'visit_booked' AND at >= ?").pluck().all(FROM) as string[]).map((d) => (JSON.parse(d) as { via: string }).via);
    expect(today.booked.from_recall).toBe(vias.filter((v) => v === 'wf:recall').length);
  });

  it('va_booking books a VA patient whose authorization is not in place, the 02:00 check opens its VA item, and day_close leaves one unsigned note', () => {
    const va = patientFor('va_booking');
    expect(va.insurance?.plan_type).toBe('va');
    expect(['pending', 'expired']).toContain(vaStateOf(played.mocks.ctx, va.id));
    // No VA patient before it in id order was passed over for a reason other than the data: approved, no number, texting off, a shared number or a visit.
    const phones = new Map<string, number>();
    for (const q of mockPatients()) if (q.phone) phones.set(q.phone, (phones.get(q.phone) ?? 0) + 1);
    for (const q of mockPatients().filter((x) => x.insurance?.plan_type === 'va' && x.id < va.id)) {
      const reason = q.status !== 'active' || !q.phone || !q.contact_prefs.sms || phones.get(q.phone) !== 1 || vaStateOf(played.mocks.ctx, q.id) === 'approved' || q.phone.endsWith('0199');
      const visits = played.mocks.store.list<Appointment>('appointment').some((a) => a.patient_id === q.id && ['scheduled', 'confirmed'].includes(a.status) && a.date >= '2026-11-10');
      expect(reason || visits, q.id).toBe(true);
    }
    // It texted at 19:30 or later, unprompted, and no recall rule used a VA patient.
    const ask = inbound().find((m) => m.from === va.phone);
    expect(ask?.body).toBe('Hi, can I book a cleaning next week?');
    expect(practice(ask?.at as string) >= '2026-11-10 19:30:00').toBe(true);
    for (const rule of ['recall_yes_1', 'recall_yes_2', 'recall_yes_3', 'recall_es', 'stop', 'crown_question']) expect(patientFor(rule).insurance?.plan_type, rule).not.toBe('va');

    // day_close: one new note, missing its signature, on a visit of the first day with the dentist.
    const added = played.mocks.store.list<IncompleteNote>('incomplete_note').filter((n) => n.id.startsWith('note_n'));
    expect(added).toHaveLength(1);
    const note = added[0] as IncompleteNote;
    expect(note).toMatchObject({ date: '2026-11-10', missing: 'signature' });
    expect(firedKeys()).toContain(`day_close:${note.appointment_id}`);
    expect(played.mocks.store.get<{ kind: string }>('provider', note.provider_id)?.kind).toBe('dentist');
    // The visit the note is on is completed in Dentrix (a held one is completed by the effect, as a finished visit has its note).
    expect(played.mocks.store.get<Appointment>('appointment', note.appointment_id)?.status).toBe('completed');
    expect(played.mocks.store.list<IncompleteNote>('incomplete_note').filter((n) => n.appointment_id === note.appointment_id)).toHaveLength(1);

    // The booking, the 02:00 VA item and the night's own exception items, each counted before any is read, so a missing
    // booking still shows whether the item opened.
    const made = events(conversationOf(va), 'visit_booked');
    const visitId = made[0]?.detail.appointment_id as string | undefined;
    const vaItems = db()
      .prepare(
        "SELECT c.id, c.created_at FROM conversations c JOIN exception_checks e ON e.conversation_id = c.id WHERE c.kind = 'operations' AND c.ops_type = 'exc_va_authorization' AND c.status != 'resolved' AND e.appointment_id = ? ORDER BY c.id",
      )
      .all(visitId ?? null) as { id: number; created_at: string }[];
    // Strictly after FROM: the night's first tick, at FROM, is the seeded checks' catch-up, which opens their stock backlog.
    const opened = (
      db()
        .prepare("SELECT e.check_key, e.ref FROM conversations c JOIN exception_checks e ON e.conversation_id = c.id WHERE c.kind = 'operations' AND c.ops_type LIKE 'exc!_%' ESCAPE '!' AND c.created_at > ?")
        .all(FROM) as { check_key: string; ref: string }[]
    )
      .map((r) => [r.check_key, r.ref])
      .sort();
    expect.soft(made, 'the VA booking').toHaveLength(1);
    // One open VA item on that visit, opened by the 02:00 check on Wednesday (practice time).
    expect.soft(vaItems, 'the 02:00 VA item').toEqual([{ id: expect.any(Number), created_at: '2026-11-11T09:00:00.000Z' }]);
    expect.soft(opened, "the night's own exception items").toEqual(
      [
        ['unsigned_notes', `note:${note.id}`],
        ['va_authorization', `appt:${visitId}`],
      ].sort(),
    );
    // The patient's pick, booked in code as the assistant.
    expect(made[0]).toMatchObject({ actor_kind: 'assistant', detail: { rescheduled: false } });
    // Its via is the offering turn's (the pick hint, FD-129 item 10): the 19:30 turn writes that via in its policy step, and
    // the pick's turn writes the booking.
    const offering = (db().prepare('SELECT started_at, trace FROM assistant_turns WHERE conversation_id = ? ORDER BY id').all(conversationOf(va)) as { started_at: string; trace: string }[]).filter((r) =>
      practice(r.started_at).startsWith('2026-11-10 19:30'),
    );
    expect(offering).toHaveLength(1);
    const policy = (JSON.parse(offering[0]?.trace as string) as { kind: string; detail: { scenario_key: string | null; via: string } }[]).find((s) => s.kind === 'policy');
    expect(made[0]?.detail.via).toBe(policy?.detail.via);
    // The offering turn placed the ask's "cleaning" in recall_reply and no hint named it (no workflow texted this patient), so place() gives the scenario's key.
    expect(policy?.detail).toMatchObject({ scenario_key: 'recall_reply', via: 'recall_reply' });
    // The visit is in Dentrix, on none of the four recall visits' times.
    const visit = played.mocks.store.get<Appointment>('appointment', visitId as string);
    expect(visit).toMatchObject({ patient_id: va.id, type: 'prophy', booked_by: 'assistant', status: 'scheduled' });
    const recallSlots = ['recall_yes_1', 'recall_yes_2', 'recall_yes_3', 'recall_es'].map((rule) => {
      const v = played.mocks.store.get<Appointment>('appointment', events(conversationOf(patientFor(rule)), 'visit_booked')[0]?.detail.appointment_id as string);
      return `${v?.date} ${v?.start}`;
    });
    expect(recallSlots).toHaveLength(4);
    expect(recallSlots).not.toContain(`${visit?.date} ${visit?.start}`);
    // The 02:00 check's item is for that patient, with the payer's reason.
    const reason = { pending: 'authorization_pending', expired: 'authorization_expired' }[vaStateOf(played.mocks.ctx, va.id) as 'pending' | 'expired'];
    expect(db().prepare('SELECT check_key, appointment_id, patient_id, reason FROM exception_checks WHERE conversation_id = ?').get(vaItems[0]?.id)).toEqual({
      check_key: 'va_authorization',
      appointment_id: visitId,
      patient_id: va.id,
      reason,
    });

    // Today's new needs at 07:00 are the crown question alone. new_total and new_items count the first tick's 16:30 backlog here (19 items, 6 listed), so they stay unasserted; demo2.test.ts asserts the three-item headline after its 15:00 tick (PM consult 34).
    expect(played.today.greeting.new_need_ids).toEqual([conversationOf(patientFor('crown_question'))]);
  });

  it('counts and pips hold kinds and numbers only', () => {
    const { night } = played;
    const text = JSON.stringify(night);
    expect(Object.keys(night).sort()).toEqual(['at', 'counts', 'error', 'finished_at', 'from', 'id', 'pips', 'started_at', 'state', 'to']);
    expect(Object.keys(night.counts).sort()).toEqual(['booked', 'handoff', 'job', 'opt_out', 'reply', 'sent']);
    // No run of seven digits (a phone number) and none of the patients' names, in the view, the saved row or the log.
    const saved = db().prepare("SELECT value FROM settings WHERE key = 'demo_night'").pluck().get() as string;
    // The logger's own pid and millisecond time are digits too; what the night adds is what is read.
    const logged = JSON.stringify(played.nightLog.map(({ level, time, pid, hostname, ...own }) => own));
    const names = [...new Set(mockPatients().flatMap((p) => [p.first_name, p.last_name]))].filter((n) => n.length >= 3);
    for (const [what, where] of [['the view', text], ['the saved row', saved], ['the log', logged]] as const) {
      expect(where, what).not.toMatch(/\d{7,}/);
      const leaked = names.filter((n) => new RegExp(`\\b${n}\\b`).test(where));
      expect(leaked, `${what} names`).toEqual([]);
    }
    expect(played.nightLog.length).toBeGreaterThanOrEqual(59);
    for (const line of played.nightLog) expect(Object.keys(line).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg', 'night', 'step', 'counts', 'fired', 'err_class', 'reqId'].includes(k)), String(line.msg)).toEqual([]);

    // Pips: one per kind and step, at a step's time, with a count; their sums are the counts (there are far fewer than 200).
    expect(night.pips.length).toBeLessThanOrEqual(200);
    const ticks = new Set(played.ticks);
    const sums = { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 };
    for (const p of night.pips) {
      expect(ticks.has(p.at), p.at).toBe(true);
      expect(p.n).toBeGreaterThan(0);
      sums[p.kind] += p.n;
    }
    expect(sums).toEqual(night.counts);
    // A reply and what the assistant did with it are one step's: each booking sits in a step that has a reply (the step waits for the assistant).
    for (const p of night.pips.filter((x) => x.kind === 'booked' || x.kind === 'handoff')) {
      if (p.kind === 'handoff' && !night.pips.some((x) => x.kind === 'reply' && x.at === p.at)) throw new Error(`a hand-off at ${p.at} with no reply in its step`);
      expect(night.pips.some((x) => x.kind === 'reply' && x.at === p.at), `${p.kind} at ${p.at}`).toBe(true);
    }
    // A daily job is counted by the day that moved: Tuesday's first tick, and the hour it comes due on Wednesday. The stand-in (a
    // 02:00 check) is one; with every workflow seeded, the exception and report schedules claim theirs too (01:30, 05:00, 06:00, 07:00).
    expect(night.pips.filter((x) => x.kind === 'job').map((x) => practice(x.at))).toEqual([
      '2026-11-10 16:30:00',
      '2026-11-11 01:30:00',
      '2026-11-11 02:00:00',
      '2026-11-11 05:00:00',
      '2026-11-11 06:00:00',
      '2026-11-11 07:00:00',
    ]);
  });

  it('a running night becomes interrupted at boot', () => {
    const { night } = played;
    const running = { ...night, state: 'running' as const, finished_at: null };
    const put = (value: string): void => void db().prepare("UPDATE settings SET value = ? WHERE key = 'demo_night'").run(value);
    put(JSON.stringify(running));
    markInterrupted(db());
    expect(readNight(db())).toMatchObject({ ...night, state: 'interrupted' });
    expect(readNight(db())?.finished_at).not.toBeNull();
    // A finished night is left as it was, and a row that cannot be read is no night (and no error at boot).
    put(JSON.stringify(night));
    markInterrupted(db());
    expect(readNight(db())).toEqual(night);
    for (const bad of ['{"state":"running"}', 'not json', JSON.stringify({ ...night, extra: 1 }), JSON.stringify({ ...night, counts: { ...night.counts, sent: -1 } })]) {
      put(bad);
      expect(() => markInterrupted(db())).not.toThrow();
      expect(readNight(db()), bad).toBeNull();
    }
    put(JSON.stringify(night));
  });
});

describe('the refs a step passes', () => {
  it('each step passes the refs of the night\'s recall sends only', async () => {
    // Its own app and a stand-in for the mocks process that records what each step is given.
    setClockForTests(() => T0);
    setDemoOffsetMs(0);
    const t = await buildTestApp({ env: testEnv({ MOCKS_URL: 'http://127.0.0.1:1', MOCKS_ADMIN_TOKEN: 'a'.repeat(48) }) });
    try {
      const { db: appDb, deps } = t;
      seedAtlanticSetup(appDb);
      setOutreachPaused(appDb, false);
      expect(seedWorkflows(appDb, 'atlantic', [RECALL_SEED, TREATMENT_SEED]).skipped).toEqual([]);
      let rows = 0;
      const addSend = (workflowKey: string | null, outcome: string, at: string): number => {
        rows += 1;
        return Number(
          appDb
            .prepare(
              `INSERT INTO send_log (client_ref, channel, address_key, kind, author_kind, workflow_key, outcome, practice_day, at)
               VALUES (NULL, 'sms', ?, 'proactive', 'workflow', ?, ?, '2026-11-10', ?)`,
            )
            .run(`address_${rows}`, workflowKey, outcome, at).lastInsertRowid,
        );
      };
      const ms = (iso: string, by: number): string => new Date(Date.parse(iso) + by).toISOString();
      // Before the night: recall's own text from earlier in the day, which is no part of the night.
      addSend('recall', 'sent', ms(FROM, -1));
      const first = addSend('recall', 'sent', FROM); // at the start itself: in
      addSend('treatment_followup', 'sent', ms(FROM, 5 * MIN)); // another workflow's: out
      const second = addSend('recall', 'sent', ms(FROM, 10 * MIN));
      // A text that did not go out is not one a patient can answer.
      for (const outcome of ['blocked', 'failed', 'reserved']) addSend('recall', outcome, ms(FROM, 11 * MIN));
      addSend(null, 'sent', ms(FROM, 12 * MIN)); // a person's own text: no workflow

      const calls: { recall_refs: readonly string[] }[] = [];
      let third = 0;
      const mocks: MocksAdmin = {
        async setClock() {},
        async nightStart() {},
        async nightStep(input) {
          calls.push({ recall_refs: [...input.recall_refs] });
          // Recall's and treatment follow-up's texts of a later step: the next steps carry the new recall one only.
          if (calls.length === 3) {
            third = addSend('recall', 'sent', now().toISOString());
            addSend('treatment_followup', 'sent', now().toISOString());
          }
          return { fired: [] };
        },
        async reset() {},
      };
      const { night, done } = startNight(deps, { kind: 'break_glass', id: null }, { mocks });
      expect(night).toMatchObject({ state: 'running', from: FROM, to: TO });
      expect(await done).toMatchObject({ state: 'done', error: null });

      expect(calls).toHaveLength(59);
      const early = [`send_${first}`, `send_${second}`];
      expect(calls.slice(0, 3).map((c) => c.recall_refs)).toEqual([early, early, early]);
      // In id order, and each later step still carries the earlier ones.
      expect(third).toBeGreaterThan(second);
      for (const c of calls.slice(3)) expect(c.recall_refs).toEqual([...early, `send_${third}`]);
    } finally {
      await t.cleanup();
    }
  }, 60_000);
});

describe('the night strip', () => {
  const zero = { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 };
  it('past 200 pips a step adds to the last pip of its kind, and a new kind still has its place', () => {
    let pips: NightView['pips'] = [];
    for (let i = 0; i < 200; i += 1) pips = addPips(pips, `2026-11-10T23:${String(i % 60).padStart(2, '0')}:00.000Z`, { ...zero, sent: 1 });
    expect(pips).toHaveLength(200);
    // Another step of the same kind adds to the last sent pip.
    const more = addPips(pips, '2026-11-11T09:00:00.000Z', { ...zero, sent: 3 });
    expect(more).toHaveLength(200);
    expect(more[199]).toMatchObject({ kind: 'sent', n: 4 });
    expect(more.slice(0, 199)).toEqual(pips.slice(0, 199));
    // A kind with no pip yet is not lost: it takes the place of the oldest pip of the commonest kind.
    const rare = addPips(more, '2026-11-11T09:15:00.000Z', { ...zero, opt_out: 1 });
    expect(rare).toHaveLength(200);
    expect(rare[199]).toEqual({ at: '2026-11-11T09:15:00.000Z', kind: 'opt_out', n: 1 });
    expect(rare.filter((p) => p.kind === 'sent')).toHaveLength(199);
    // Under the cap each kind with something in it is its own pip, and zeros make none.
    expect(addPips([], 'x', { ...zero, reply: 2, handoff: 1 })).toEqual([{ at: 'x', kind: 'reply', n: 2 }, { at: 'x', kind: 'handoff', n: 1 }]);
    expect(addPips([], 'x', zero)).toEqual([]);
  });
});

