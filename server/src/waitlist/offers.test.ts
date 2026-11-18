import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, fakeChatModel, makeDeps, testEnv, type CapturedLog, type FakeChatModel, type TestDeps } from '../../test/helpers.js';
import { slotLabel } from '../actions/slots.js';
import type { Classification } from '../assistant/classify.js';
import { createAssistantEngine, loadSubject, type AssistantEngine } from '../assistant/engine.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import type { RoleClient } from '../connectors/client.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import type { ConnectorRole } from '../connectors/roles.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type Channel, type CrmAppointmentRow, type CrmPatientRow, type TurnResult } from '../contracts.js';
import { getConversation, listEvents, listMessages, recordInbound, recordOutbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync, runIncrementalSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, WaitlistEntry } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { runFillSweep, startFillSweep } from './fill.js';
import { createOfferResponder } from './offers.js';
import { fillText, type FillTextKey } from './texts.js';

const TODAY = '2026-11-10'; // a Tuesday; the send window is 08:00–19:00
const TOMORROW = '2026-11-11';
const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const MINUTE = 60_000;
const GREETING = DEFAULT_ASSISTANT_SETTINGS.greetings.text;
const MODEL_REPLY = "We're open weekdays 7:30 AM to 4:30 PM.";
let clockMs = phx(TODAY, '10:00');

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
  env: TestDeps['env'];
  engine: AssistantEngine;
  model: FakeChatModel;
  /** the Dentrix registry the app reads, which a test may swap */
  real: ConnectorRegistry;
  pms: RoleClient<'pms'>;
  calls: string[];
  sent: Sent[];
  log: CapturedLog;
}

/** The gate's registry with a fake SMS provider (the gate stays the one that asks). */
function withFakes(inner: ChannelRegistry, sent: Sent[]): ChannelRegistry {
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ channel: 'sms', to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  return { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

/** The real registry, with each pms call's tool name recorded (and, given `stall`, that tool never answering until the caller aborts). */
function recording(real: ConnectorRegistry, calls: string[], stall?: string): ConnectorRegistry {
  return {
    forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
      const client = real.forRole(role);
      if (!client) return null;
      return {
        call(tool, args, signal) {
          calls.push(tool);
          if (tool === stall) {
            // As an aborted request does: the abort's reason, once the caller gives up.
            return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
          }
          return client.call(tool, args, signal);
        },
        listServerTools: (signal) => client.listServerTools(signal),
      };
    },
    status: () => real.status(),
    reload: () => real.reload(),
    close: () => real.close(),
  };
}

/** A registry whose pms client answers every call with one connector error code. */
function failing(code: 'unavailable' | 'timeout'): ConnectorRegistry {
  const client: RoleClient<'pms'> = { call: async () => ({ ok: false, code }), listServerTools: async () => [] };
  return {
    forRole: <R extends ConnectorRole>(role: R) => (role === 'pms' ? (client as unknown as RoleClient<R>) : null),
    status: () => [],
    reload: () => {},
    close: async () => {},
  };
}

const FLAGS: Classification['flags'] = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };

function scripted(): FakeChatModel {
  return fakeChatModel(async (req) => {
    const system = req.messages[0]?.content ?? '';
    if (system.startsWith('You sort the new messages')) {
      return { content: JSON.stringify({ scenario_key: 'hours', confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Asks a question.' }), tool_calls: [] };
    }
    if (system.startsWith('You check a reply')) {
      return { content: JSON.stringify({ price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false }), tool_calls: [] };
    }
    return { content: MODEL_REPLY, tool_calls: [] };
  });
}
const classifyCalls = (m: FakeChatModel) => m.requests.filter((r) => (r.messages[0]?.content ?? '').startsWith('You sort the new messages'));

async function rig(o: { turnTimeoutMs?: number } = {}): Promise<Rig> {
  clockMs = phx(TODAY, '10:00');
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
  const calls: string[] = [];
  deps.connectors = recording(real, calls);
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
      key: 'cancellation_fill',
      title: 'Cancellation → fill the gap',
      when_applies: 'A visit was cancelled in Dentrix and its time can go to the waitlist.',
      steps: '1. Offer the time to the best waitlist matches.',
      policy: 'auto',
      team_key: 'front_office',
    }),
  );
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
  const model = scripted();
  deps.chatModel = model;
  const engine = createAssistantEngine(deps, o.turnTimeoutMs !== undefined ? { turnTimeoutMs: o.turnTimeoutMs } : {});
  deps.assistant = engine;
  deps.replyResponders = [createOfferResponder(deps)];
  // Only the tests' own invented entries are on the waitlist.
  for (const w of mocks.store.list<WaitlistEntry>('waitlist')) mocks.store.remove('waitlist', w.id);
  return { mocks, deps, db: tmp.db, file: tmp.file, env, engine, model, real, pms: real.forRole('pms') as RoleClient<'pms'>, calls, sent, log };
}

// ───────────── the dataset, the waitlist and Dentrix ─────────────

/** Tomorrow's live prophy visit, the latest of the day: the one a test cancels. */
function visitToCancel(r: Rig): CrmAppointmentRow {
  const v = r.db
    .prepare("SELECT * FROM crm_appointments WHERE date = ? AND type = 'prophy' AND status IN ('scheduled', 'confirmed') ORDER BY start DESC, id LIMIT 1")
    .get(TOMORROW) as CrmAppointmentRow | undefined;
  if (!v) throw new Error('no such visit in the dataset');
  return v;
}

/** Active patients on file for a number of their own, in a language, with no visit to come. */
function freePatients(r: Rig, n: number, lang: 'en' | 'es' = 'en'): CrmPatientRow[] {
  const rows = r.db
    .prepare(
      `SELECT * FROM crm_patients p WHERE status = 'active' AND preferred_language = ? AND phone IS NOT NULL
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
         AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= ? AND a.status != 'cancelled')
       ORDER BY id LIMIT ?`,
    )
    .all(lang, TODAY, n) as CrmPatientRow[];
  if (rows.length < n) throw new Error('not enough patients in the dataset');
  return rows;
}

let entrySeq = 0;
/** An invented prophy waitlist entry; each one listed is newer than the last. */
function onList(r: Rig, p: CrmPatientRow): WaitlistEntry {
  entrySeq += 1;
  const e: WaitlistEntry = {
    id: `wl_t${String(entrySeq).padStart(3, '0')}`,
    patient_id: p.id,
    appointment_type: 'prophy',
    provider_id: null,
    preferred_days: [],
    preferred_from: null,
    preferred_to: null,
    emergency: false,
    created_at: new Date(phx('2026-09-01', '09:00') + entrySeq * MINUTE).toISOString(),
    note: null,
  };
  r.mocks.store.put('waitlist', e.id, e);
  return e;
}

/** Puts the patients on the waitlist in this order, cancels tomorrow's visit after fills began, and sweeps once. */
async function offering(r: Rig, ps: readonly CrmPatientRow[], v: CrmAppointmentRow = visitToCancel(r)): Promise<CrmAppointmentRow> {
  for (const p of ps) onList(r, p);
  await runFillSweep(r.deps);
  clockMs += 1_000;
  const done = await r.pms.call('cancel_appointment', { appointment_id: v.id, reason: 'patient', idempotency_key: `test_cancel:${v.id}` });
  expect(done.ok).toBe(true);
  expect((await runIncrementalSync(r.deps)).ok).toBe(true);
  await runFillSweep(r.deps);
  return v;
}

function writes(r: Rig, address: string, body: string): number {
  clockMs += 1_000;
  return recordInbound(r.db, { channel: 'sms', address, body }).conversation.id;
}

async function turn(r: Rig, id: number): Promise<TurnResult> {
  clockMs += 1_000;
  return r.engine.runTurn(id, { signal: new AbortController().signal });
}

const fills = (r: Rig) => r.db.prepare('SELECT * FROM waitlist_fills ORDER BY id').all() as Record<string, unknown>[];
const offers = (r: Rig) => r.db.prepare('SELECT * FROM waitlist_offers ORDER BY id').all() as { id: number; patient_id: string; conversation_id: number; state: string; slot: string }[];
const offerStates = (r: Rig) => offers(r).map((o) => o.state);
const providerName = (r: Rig, id: string): string => r.db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck().get(id) as string;
const say = (r: Rig, key: FillTextKey, v: Pick<CrmAppointmentRow, 'date' | 'start' | 'provider_id'>, lang: 'en' | 'es' = 'en'): string =>
  fillText(key, lang, { label: slotLabel(v, providerName(r, v.provider_id), lang) });
const greeted = (text: string): string => `${GREETING}\n\n${text}`;
const sentTo = (r: Rig, to: string): string[] => r.sent.filter((s) => s.to === to).map((s) => s.body);
/** Live visits in Dentrix at the freed time. */
const visitsAt = (r: Rig, v: CrmAppointmentRow): Appointment[] =>
  r.mocks.store.list<Appointment>('appointment').filter((a) => a.date === v.date && a.start === v.start && a.provider_id === v.provider_id && a.status !== 'cancelled');
const listed = (r: Rig): string[] => r.mocks.store.list<WaitlistEntry>('waitlist').map((w) => w.patient_id);

describe('waitlist offer replies', () => {
  it('the first YES books the time after re-validating it and takes the patient off the waitlist', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    expect(offers(r)[0]).toMatchObject({ id: 1, patient_id: ps[0]!.id, state: 'sent' });
    r.calls.length = 0;

    const id = writes(r, ps[0]!.phone!, 'YES');
    const t = await turn(r, id);
    expect(t.outcome).toBe('replied');
    expect(t.steps.find((s) => s.kind === 'responder')?.detail).toMatchObject({ key: 'waitlist_offer' });
    // Read in code: the model is never asked.
    expect(r.model.requests).toEqual([]);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(say(r, 'BOOKED', v)));

    // The time was checked again against the rules and Dentrix before the write, and the write was confirmed.
    expect(r.calls.indexOf('get_availability')).toBeGreaterThanOrEqual(0);
    expect(r.calls.indexOf('get_availability')).toBeLessThan(r.calls.indexOf('book_appointment'));
    expect(r.calls.indexOf('book_appointment')).toBeLessThan(r.calls.indexOf('get_appointments'));
    const booked = visitsAt(r, v);
    expect(booked).toEqual([expect.objectContaining({ patient_id: ps[0]!.id, end: v.end, type: 'prophy', booked_by: 'assistant', status: 'scheduled' })]);
    expect(r.mocks.store.get('idempotency', 'waitlist_offer:1')).not.toBeNull();
    // Off the waitlist, with the offer's own key; the others stay on it.
    expect(r.mocks.store.get('idempotency', 'waitlist_remove:1')).not.toBeNull();
    expect(listed(r)).toEqual([ps[1]!.id, ps[2]!.id]);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'filled', reason: null, booked_appointment_id: booked[0]!.id, entry_removed: 1 })]);
    expect(offerStates(r)).toEqual(['accepted', 'taken', 'taken']);
    // The mirror has the visit now, not at the next sync.
    expect(r.db.prepare('SELECT patient_id FROM crm_appointments WHERE id = ?').pluck().get(booked[0]!.id)).toBe(ps[0]!.id);

    // The others hear it when they reply, and book nothing.
    const other = writes(r, ps[1]!.phone!, 'yes');
    await turn(r, other);
    expect(sentTo(r, ps[1]!.phone!).at(-1)).toBe(greeted(say(r, 'TAKEN', v)));
    expect(visitsAt(r, v)).toHaveLength(1);
  });

  it('a booked fill writes one visit_booked event, via cancellation_fill', async () => {
    const r = await rig();
    const [p] = freePatients(r, 1) as [CrmPatientRow];
    const v = await offering(r, [p]);
    const id = writes(r, p.phone!, 'Yes please');
    await turn(r, id);
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([p.id]);
    const booked = visitsAt(r, v)[0] as Appointment;
    const events = () => listEvents(r.db, id).filter((e) => e.type === 'visit_booked');
    expect(events().map((e) => [e.detail, e.actor_kind])).toEqual([[{ appointment_id: booked.id, rescheduled: false, via: 'cancellation_fill', workflow: 'waitlist_offer' }, 'workflow']]);
    // Another YES after the booking answer is the patient's own new message: the normal turn takes it, and nothing is booked twice.
    writes(r, p.phone!, 'yes');
    await turn(r, id);
    expect(classifyCalls(r.model)).toHaveLength(1);
    expect(events()).toHaveLength(1);
    expect(visitsAt(r, v)).toHaveLength(1);

    // A patient with a later cleaning has it moved here, not doubled: the event says so.
    const mover = r.db
      .prepare(
        `SELECT p.* FROM crm_patients p JOIN crm_appointments a ON a.patient_id = p.id
          WHERE p.status = 'active' AND p.preferred_language = 'en' AND a.type = 'prophy' AND a.status IN ('scheduled', 'confirmed') AND a.date > ?
            AND p.phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
            AND NOT EXISTS (SELECT 1 FROM crm_appointments b WHERE b.patient_id = p.id AND b.type = 'prophy' AND b.status != 'cancelled' AND b.date BETWEEN ? AND ?)
          ORDER BY a.date, p.id LIMIT 1`,
      )
      .get(TOMORROW, TODAY, TOMORROW) as CrmPatientRow | undefined;
    if (!mover) throw new Error('no patient with a later cleaning in the dataset');
    const later = r.db
      .prepare("SELECT id FROM crm_appointments WHERE patient_id = ? AND type = 'prophy' AND status IN ('scheduled', 'confirmed') AND date > ? ORDER BY date, start LIMIT 1")
      .pluck()
      .get(mover.id, TOMORROW) as string;
    const second = r.db
      .prepare("SELECT * FROM crm_appointments WHERE date = ? AND type = 'prophy' AND status IN ('scheduled', 'confirmed') AND id != ? ORDER BY start DESC LIMIT 1")
      .get(TOMORROW, booked.id) as CrmAppointmentRow;
    await offering(r, [mover], second);
    expect(offers(r).at(-1)).toMatchObject({ patient_id: mover.id, state: 'sent' });
    const thread = writes(r, mover.phone!, 'ok');
    await turn(r, thread);
    expect(sentTo(r, mover.phone!).at(-1)).toBe(greeted(say(r, 'BOOKED', second)));
    const moved = r.mocks.store.get<Appointment>('appointment', later) as Appointment;
    expect(moved).toMatchObject({ patient_id: mover.id, date: second.date, start: second.start, provider_id: second.provider_id, status: 'scheduled' });
    expect(r.mocks.store.list<Appointment>('appointment').filter((a) => a.patient_id === mover.id && a.type === 'prophy' && a.status !== 'cancelled' && a.date >= TODAY)).toHaveLength(1);
    expect(listEvents(r.db, thread).filter((e) => e.type === 'visit_booked').map((e) => e.detail)).toEqual([{ appointment_id: later, rescheduled: true, via: 'cancellation_fill', workflow: 'waitlist_offer' }]);
  });

  it('two YES at once book once', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const ids = [writes(r, ps[0]!.phone!, 'YES'), writes(r, ps[1]!.phone!, 'yes')];
    clockMs += 1_000;
    const turns = await Promise.all(ids.map((id) => r.engine.runTurn(id, { signal: new AbortController().signal })));
    expect(turns.map((t) => t.outcome)).toEqual(['replied', 'replied']);
    const answers = [sentTo(r, ps[0]!.phone!).at(-1), sentTo(r, ps[1]!.phone!).at(-1)].sort();
    expect(answers).toEqual([greeted(say(r, 'BOOKED', v)), greeted(say(r, 'TAKEN', v))].sort());
    expect(visitsAt(r, v)).toHaveLength(1);
    expect(offerStates(r).sort()).toEqual(['accepted', 'taken', 'taken']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'filled' })]);
  });

  it('two YES at once book once, from two connections', async () => {
    // The workers start first: their module loading overlaps the rig's setup. Each answers 'ready' to its setup.
    const workers = [0, 1].map(() => new Worker(new URL('./offers.race.worker.mjs', import.meta.url)));
    cleanups.push(async () => {
      await Promise.all(workers.map((w) => w.terminate()));
    });
    type Out = { reply?: string | null; error?: string };
    const answers = workers.map((w) => {
      const ready = new Promise<void>((resolve, reject) => {
        w.once('error', reject);
        w.on('message', (m: unknown) => m === 'ready' && resolve());
      });
      const done = new Promise<Out>((resolve, reject) => {
        w.once('error', reject);
        w.on('message', (m: unknown) => m !== 'ready' && resolve(m as Out));
      });
      // Both are awaited below: a worker that fails while the rig builds is reported there, not as an unhandled rejection.
      ready.catch(() => {});
      done.catch(() => {});
      return { ready, done };
    });
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const conversations = offers(r).slice(0, 2).map((o) => o.conversation_id);
    const gate = new Int32Array(new SharedArrayBuffer(4));
    workers.forEach((w, i) => w.postMessage({ file: r.file, conversationId: conversations[i], clockMs, env: { ...r.env }, start: gate.buffer }));
    const results = answers.map((a) => a.done);
    // A worker that fails to start fails the test here, not by a timeout.
    await Promise.all(answers.map((a) => a.ready));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    const out = await Promise.all(results);
    expect(out.map((o) => o.error)).toEqual([undefined, undefined]);
    expect(out.map((o) => o.reply).sort()).toEqual([say(r, 'BOOKED', v), say(r, 'TAKEN', v)].sort());
    expect(visitsAt(r, v)).toHaveLength(1);
    expect(offerStates(r).sort()).toEqual(['accepted', 'taken', 'taken']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'filled' })]);
  });

  it('a YES after the time was taken in Dentrix gets TAKEN and books nothing', async () => {
    const r = await rig();
    const ps = freePatients(r, 4);
    const v = await offering(r, ps.slice(0, 3));
    // Staff book the time in Dentrix for someone else before anyone answers.
    const slot = JSON.parse(offers(r)[0]!.slot) as { operatory_id: string };
    const staff = await r.pms.call('book_appointment', {
      patient_id: ps[3]!.id,
      provider_id: v.provider_id,
      operatory_id: slot.operatory_id,
      date: v.date,
      start: v.start,
      end: v.end,
      type: 'prophy',
      booked_by: 'staff',
      idempotency_key: 'test_staff_booking',
    });
    expect(staff.ok).toBe(true);
    r.calls.length = 0;
    const id = writes(r, ps[0]!.phone!, 'yes');
    await turn(r, id);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(say(r, 'TAKEN', v)));
    expect(r.calls).not.toContain('book_appointment');
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[3]!.id]);
    expect(offerStates(r)).toEqual(['taken', 'taken', 'taken']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'unfilled', reason: 'taken_elsewhere' })]);
    // Still on the list.
    expect(listed(r)).toEqual(ps.slice(0, 3).map((p) => p.id));
  });

  it('NO declines and keeps the patient on the list', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    r.calls.length = 0;
    const id = writes(r, ps[0]!.phone!, 'No thanks');
    const t = await turn(r, id);
    expect(t.outcome).toBe('replied');
    expect(r.model.requests).toEqual([]);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(say(r, 'DECLINED', v)));
    expect(offerStates(r)).toEqual(['declined', 'sent', 'sent']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'offering' })]);
    expect(listed(r)).toEqual(ps.map((p) => p.id));
    expect(r.calls).toEqual([]);
  });

  it('anything other than a yes or a no goes to the normal turn', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const id = writes(r, ps[0]!.phone!, 'Is it with Marisol?');
    const t = await turn(r, id);
    expect(classifyCalls(r.model)).toHaveLength(1);
    expect(t.steps.some((s) => s.kind === 'responder')).toBe(false);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(MODEL_REPLY));
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    // The offer is still open: a YES after the answer takes it.
    writes(r, ps[0]!.phone!, 'Yes');
    await turn(r, id);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(say(r, 'BOOKED', v));
    expect(visitsAt(r, v)).toHaveLength(1);
  });

  it('after the practice has spoken, only an explicit yes books: a bare ok goes to the normal turn', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const id = writes(r, ps[0]!.phone!, 'Is it with Marisol?');
    await turn(r, id);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(MODEL_REPLY));
    let asked = classifyCalls(r.model).length;
    expect(asked).toBe(1);

    // The practice has spoken since the offer: each of these is a yes to the old rule, and none now answers the offer.
    for (const bare of ['ok', 'OK!', 'okay', 'sure', 'yeah', 'y', 'claro']) {
      writes(r, ps[0]!.phone!, bare);
      const t = await turn(r, id);
      asked += 1;
      expect(t.steps.some((s) => s.kind === 'responder'), bare).toBe(false);
      expect(classifyCalls(r.model), bare).toHaveLength(asked);
      expect(offerStates(r), bare).toEqual(['sent', 'sent', 'sent']);
      expect(visitsAt(r, v), bare).toEqual([]);
    }

    // The dry run follows the same rule: the explicit yes reads as a booking, the bare one is left to the turn.
    const dry = (text: string) => r.engine.runDry({ ...loadSubject(r.db, id), input: [text] }, { signal: new AbortController().signal });
    for (const yes of ['yes', 'Yes please', 'take it', "I'll take it", 'Sí', 'si por favor']) {
      const d = await dry(yes);
      expect(d.steps.find((s) => s.kind === 'responder')?.detail, yes).toMatchObject({ key: 'waitlist_offer', detail: { result: 'booked', dry_run: true } });
    }
    for (const bare of ['ok', 'sure', 'claro']) expect((await dry(bare)).steps.some((s) => s.kind === 'responder'), bare).toBe(false);
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);

    // The explicit yes books.
    writes(r, ps[0]!.phone!, 'yes please');
    const t = await turn(r, id);
    expect(t.steps.find((s) => s.kind === 'responder')?.detail).toMatchObject({ key: 'waitlist_offer' });
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(say(r, 'BOOKED', v));
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[0]!.id]);
  });

  it("'Is it with …?' → the practice's answer → 'yes' still books", async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const id = writes(r, ps[0]!.phone!, 'Is it with Marisol?');
    await turn(r, id);
    // The assistant answered, and a person at the front desk wrote too: both come after the offer's own message.
    recordOutbound(r.db, id, { body: 'Hi, it is with our hygienist. Staff here.', author: { kind: 'assistant' }, delivery: 'sent' });
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    writes(r, ps[0]!.phone!, 'Yes');
    const t = await turn(r, id);
    expect(t.steps.find((s) => s.kind === 'responder')?.detail).toMatchObject({ key: 'waitlist_offer' });
    expect(classifyCalls(r.model)).toHaveLength(1);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(say(r, 'BOOKED', v));
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[0]!.id]);
    expect(offerStates(r)).toEqual(['accepted', 'taken', 'taken']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'filled' })]);
  });

  it('after the practice has spoken, a bare no leaves the offer open and no thanks declines it', async () => {
    const r = await rig();
    const [a] = freePatients(r, 1, 'es') as [CrmPatientRow];
    const [c] = freePatients(r, 1) as [CrmPatientRow];
    const v = await offering(r, [a, c]);
    const first = writes(r, c.phone!, 'Is it with Marisol?');
    await turn(r, first);
    // Which offer is whose follows the ranking, not the order they were listed in.
    const states = () => Object.fromEntries(offers(r).map((o) => [o.patient_id, o.state]));
    let asked = classifyCalls(r.model).length;
    for (const bare of ['no', 'No.', 'nope']) {
      writes(r, c.phone!, bare);
      const t = await turn(r, first);
      asked += 1;
      expect(t.steps.some((s) => s.kind === 'responder'), bare).toBe(false);
      expect(classifyCalls(r.model), bare).toHaveLength(asked);
      expect(states(), bare).toEqual({ [a.id]: 'sent', [c.id]: 'sent' });
    }
    // The dry run leaves the bare no to the turn, and reads no thanks as a decline.
    const dry = (text: string) => r.engine.runDry({ ...loadSubject(r.db, first), input: [text] }, { signal: new AbortController().signal });
    expect((await dry('no')).steps.some((s) => s.kind === 'responder')).toBe(false);
    expect((await dry('No thanks')).steps.find((s) => s.kind === 'responder')?.detail).toMatchObject({ detail: { result: 'declined', dry_run: true } });
    expect(states()).toEqual({ [a.id]: 'sent', [c.id]: 'sent' });

    writes(r, c.phone!, 'No thanks');
    await turn(r, first);
    expect(sentTo(r, c.phone!).at(-1)).toBe(say(r, 'DECLINED', v));
    expect(states()).toEqual({ [a.id]: 'sent', [c.id]: 'declined' });

    // The same in Spanish, after the practice has spoken to that patient too.
    const second = writes(r, a.phone!, '¿Es con Marisol?');
    await turn(r, second);
    writes(r, a.phone!, 'no');
    await turn(r, second);
    expect(states()).toEqual({ [a.id]: 'sent', [c.id]: 'declined' });
    writes(r, a.phone!, 'No gracias');
    await turn(r, second);
    expect(sentTo(r, a.phone!).at(-1)).toBe(say(r, 'DECLINED', v, 'es'));
    expect(states()).toEqual({ [a.id]: 'declined', [c.id]: 'declined' });
  });

  it('before the practice has spoken, ok still books; a message that was blocked or failed is not the practice speaking', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    // Nothing after the offer's own message but a blocked and a failed one: bare yeses still answer.
    const second = offers(r)[1]!.conversation_id;
    recordOutbound(r.db, second, { body: 'A message the gate stopped.', author: { kind: 'assistant' }, delivery: 'blocked' });
    recordOutbound(r.db, second, { body: 'A message the provider refused.', author: { kind: 'assistant' }, delivery: 'failed' });
    writes(r, ps[1]!.phone!, 'sure');
    const t = await turn(r, second);
    expect(t.steps.find((s) => s.kind === 'responder')?.detail).toMatchObject({ key: 'waitlist_offer' });
    expect(r.model.requests).toEqual([]);
    expect(sentTo(r, ps[1]!.phone!).at(-1)).toBe(greeted(say(r, 'BOOKED', v)));
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[1]!.id]);

    // The first match's offer was last to speak: the closed offer hears that it was taken, as before.
    writes(r, ps[0]!.phone!, 'ok');
    await turn(r, offers(r)[0]!.conversation_id);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(say(r, 'TAKEN', v)));
  });

  it('a yes beside anything else goes to the normal turn', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const id = writes(r, ps[0]!.phone!, 'yes');
    writes(r, ps[0]!.phone!, 'is it with Marisol?');
    await turn(r, id);
    expect(classifyCalls(r.model)).toHaveLength(1);
    expect(classifyCalls(r.model)[0]?.messages.at(-1)?.content).toContain('is it with Marisol?');
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    expect(visitsAt(r, v)).toEqual([]);

    // The other order too: a question, then a yes, is not read as the yes alone.
    const other = writes(r, ps[1]!.phone!, 'is it with Marisol?');
    writes(r, ps[1]!.phone!, 'yes');
    await turn(r, other);
    expect(classifyCalls(r.model)).toHaveLength(2);
    expect(classifyCalls(r.model)[1]?.messages.at(-1)?.content).toContain('is it with Marisol?');
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    expect(visitsAt(r, v)).toEqual([]);

    // Every message the same yes: that books.
    writes(r, ps[0]!.phone!, 'YES');
    writes(r, ps[0]!.phone!, 'yes!');
    await turn(r, id);
    expect(classifyCalls(r.model)).toHaveLength(2);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(say(r, 'BOOKED', v));
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[0]!.id]);
  });

  it('a YES to an expired offer gets EXPIRED', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    // An hour and a minute on: the offers have expired, though no sweep has said so yet.
    clockMs += 61 * MINUTE;
    const first = writes(r, ps[1]!.phone!, 'yes');
    await turn(r, first);
    expect(sentTo(r, ps[1]!.phone!).at(-1)).toBe(greeted(say(r, 'EXPIRED', v)));
    // After the sweep, too, and a NO to an expired offer reads the same.
    await runFillSweep(r.deps);
    const second = writes(r, ps[0]!.phone!, 'YES');
    await turn(r, second);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(say(r, 'EXPIRED', v)));
    const third = writes(r, ps[2]!.phone!, 'no');
    await turn(r, third);
    expect(sentTo(r, ps[2]!.phone!).at(-1)).toBe(greeted(say(r, 'EXPIRED', v)));
    expect(visitsAt(r, v)).toEqual([]);
    expect(offerStates(r)).toEqual(['expired', 'expired', 'expired']);
  });

  it('Dentrix down releases the claim and hands off', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const working = r.deps.connectors;
    r.deps.connectors = failing('unavailable');
    const id = writes(r, ps[0]!.phone!, 'YES');
    await turn(r, id);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(say(r, 'CONFIRMING', v)));
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'offering' })]);
    expect(listEvents(r.db, id).filter((e) => e.type === 'handoff').map((e) => e.detail)).toEqual([{ team: 'front_office', via: 'cancellation_fill', workflow: 'waitlist_offer' }]);
    const team = getConversation(r.db, id)?.team_id;
    expect(r.db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(team)).toBe('front_office');
    expect(listMessages(r.db, id).filter((m) => m.kind === 'note')).toHaveLength(1);
    expect(visitsAt(r, v)).toEqual([]);

    // The claim was released: once Dentrix answers again, a YES books it.
    r.deps.connectors = working;
    writes(r, ps[0]!.phone!, 'yes');
    await turn(r, id);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(say(r, 'BOOKED', v));
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[0]!.id]);
  });

  it('a claim is released when the turn ends mid-booking', async () => {
    const r = await rig({ turnTimeoutMs: 300 });
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    // Dentrix stops answering availability: the turn's limit passes during the booking.
    r.deps.connectors = recording(r.real, r.calls, 'get_availability');
    r.calls.length = 0;
    const id = writes(r, ps[0]!.phone!, 'YES');
    await turn(r, id);
    expect(r.calls).toContain('get_availability');
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'offering' })]);
    expect(r.calls).not.toContain('book_appointment');
    expect(visitsAt(r, v)).toEqual([]);
  });

  it('an offer left accepted by a crash is released when the sweep starts: open again before its expiry, expired after it; a re-YES books once', async () => {
    const releases = (r: Rig) => r.log.lines().filter((l) => l.msg === 'waitlist claim released');
    // Before its expiry: the booking reached Dentrix, and the process died before it wrote anything of its own.
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const first = offers(r)[0]!;
    const slot = JSON.parse(first.slot) as { provider_id: string; operatory_id: string; date: string; start: string; end: string; type: string };
    const wrote = await r.pms.call('book_appointment', {
      patient_id: first.patient_id,
      provider_id: slot.provider_id,
      operatory_id: slot.operatory_id,
      date: slot.date,
      start: slot.start,
      end: slot.end,
      type: slot.type as 'prophy',
      booked_by: 'assistant',
      idempotency_key: `waitlist_offer:${first.id}`,
    });
    expect(wrote.ok).toBe(true);
    r.db.prepare("UPDATE waitlist_offers SET state = 'accepted' WHERE id = ?").run(first.id);
    expect(offerStates(r)).toEqual(['accepted', 'sent', 'sent']);
    // A YES now finds the fill held, as the patient's second YES would have.
    const held = writes(r, ps[1]!.phone!, 'yes');
    await turn(r, held);
    expect(sentTo(r, ps[1]!.phone!).at(-1)).toBe(greeted(say(r, 'TAKEN', v)));

    // The sweep starts (on the process's restart): the claim is released at once, before its first interval.
    const sweep = startFillSweep(r.deps, { intervalMs: 3_600_000 });
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    expect(releases(r).map((l) => [l.offer_id, l.fill_id, l.state])).toEqual([[first.id, 1, 'sent']]);
    // Ids and states only.
    expect(Object.keys(releases(r)[0]!).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg'].includes(k)).sort()).toEqual(['fill_id', 'offer_id', 'state']);
    await sweep.stop();

    // The patient's YES, retried, finds its own visit and books once.
    const id = writes(r, ps[0]!.phone!, 'yes');
    await turn(r, id);
    expect(sentTo(r, ps[0]!.phone!).at(-1)).toBe(greeted(say(r, 'BOOKED', v)));
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[0]!.id]);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'filled' })]);

    // After its expiry: a claim left past the offer's time is expired, never reopened.
    const late = await rig();
    const qs = freePatients(late, 3);
    const gap = await offering(late, qs);
    late.db.prepare("UPDATE waitlist_offers SET state = 'accepted' WHERE id = 1").run();
    clockMs += 61 * MINUTE;
    const again = startFillSweep(late.deps, { intervalMs: 3_600_000 });
    expect(offerStates(late)).toEqual(['expired', 'sent', 'sent']);
    expect(releases(late).map((l) => [l.offer_id, l.fill_id, l.state])).toEqual([[1, 1, 'expired']]);
    await again.stop();
    const gone = writes(late, qs[0]!.phone!, 'yes');
    await turn(late, gone);
    expect(sentTo(late, qs[0]!.phone!).at(-1)).toBe(greeted(say(late, 'EXPIRED', gap)));
    expect(visitsAt(late, gap)).toEqual([]);
  });

  it("a failing mark does not stop the release: the sweep's start steps run apart, and the log carries the error class only", async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    await offering(r, ps);
    r.db.prepare("UPDATE waitlist_offers SET state = 'accepted' WHERE id = 1").run();
    // The mark's write fails in this database. The offering round has already set the mark, so it is cleared first.
    r.db.prepare("DELETE FROM settings WHERE key = 'waitlist_fill_since'").run();
    r.db.exec("CREATE TRIGGER fail_mark BEFORE INSERT ON settings WHEN NEW.key = 'waitlist_fill_since' BEGIN SELECT RAISE(ABORT, 'mark refused'); END");

    const sweep = startFillSweep(r.deps, { intervalMs: 3_600_000 });
    cleanups.push(() => sweep.stop());
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    expect(r.log.lines().filter((l) => l.msg === 'waitlist claim released').map((l) => [l.offer_id, l.fill_id, l.state])).toEqual([[1, 1, 'sent']]);
    const failed = r.log.lines().filter((l) => l.msg === 'waitlist sweep start failed');
    expect(failed).toHaveLength(1);
    expect(Object.keys(failed[0]!).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg'].includes(k))).toEqual(['err_class']);
    expect(JSON.stringify(failed[0])).not.toContain('mark refused');
  });

  it('a claim made while the sweep runs is never released by a later interval', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    await offering(r, ps);
    const sweep = startFillSweep(r.deps, { intervalMs: 20 });
    cleanups.push(() => sweep.stop());
    // A booking is in flight: its claim was made after the sweep started. The offers are due; the interval that expires
    // the two open ones is the proof that intervals ran.
    r.db.prepare("UPDATE waitlist_offers SET state = 'accepted' WHERE id = 1").run();
    clockMs += 61 * MINUTE;
    const deadline = Date.now() + 10_000;
    while (offerStates(r).join() !== 'accepted,expired,expired' && Date.now() < deadline) await new Promise((res) => setTimeout(res, 20));
    expect(offerStates(r)).toEqual(['accepted', 'expired', 'expired']);
    // More intervals pass: the claim stays.
    await new Promise((res) => setTimeout(res, 200));
    expect(offerStates(r)).toEqual(['accepted', 'expired', 'expired']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'offering' })]);
    expect(r.log.lines().filter((l) => l.msg === 'waitlist claim released')).toEqual([]);
  });

  it('a restart leaves the offer that booked accepted: the removal is retried and a stray yes is not told TAKEN', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const id = writes(r, ps[0]!.phone!, 'YES');
    await turn(r, id);
    expect(visitsAt(r, v).map((a) => a.patient_id)).toEqual([ps[0]!.id]);
    expect(offerStates(r)).toEqual(['accepted', 'taken', 'taken']);
    // The process died after the booking was written and before the entry came off the waitlist.
    r.db.prepare('UPDATE waitlist_fills SET entry_removed = 0 WHERE id = 1').run();

    const sweep = startFillSweep(r.deps, { intervalMs: 3_600_000 });
    cleanups.push(() => sweep.stop());
    // The winner's claim is settled (its fill is filled), so nothing is released.
    expect(offerStates(r)).toEqual(['accepted', 'taken', 'taken']);
    expect(r.log.lines().filter((l) => l.msg === 'waitlist claim released')).toEqual([]);
    // The sweep still retries the removal, which needs the accepted offer.
    await runFillSweep(r.deps);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'filled', entry_removed: 1 })]);
    // The patient's own later yes is a new message for the normal turn, as before the restart.
    writes(r, ps[0]!.phone!, 'yes');
    const t = await turn(r, id);
    expect(t.steps.some((s) => s.kind === 'responder')).toBe(false);
    expect(visitsAt(r, v)).toHaveLength(1);
  });

  it("offers and replies follow the patient's language and pass detectOutbound", async () => {
    const r = await rig();
    const [a, b] = freePatients(r, 2, 'es') as [CrmPatientRow, CrmPatientRow];
    const [c] = freePatients(r, 1) as [CrmPatientRow];
    const v = await offering(r, [a, b, c]);
    expect(sentTo(r, a.phone!)).toEqual([say(r, 'OFFER', v, 'es')]);
    expect(sentTo(r, b.phone!)).toEqual([say(r, 'OFFER', v, 'es')]);
    expect(sentTo(r, c.phone!)).toEqual([say(r, 'OFFER', v)]);
    expect(say(r, 'OFFER', v, 'es')).toMatch(/^Se abrió un horario más pronto: .+\. Responda SÍ para tomarlo\.$/);

    await turn(r, writes(r, a.phone!, 'no gracias'));
    await turn(r, writes(r, b.phone!, 'Sí 👍'));
    await turn(r, writes(r, c.phone!, 'yes'));
    expect(sentTo(r, a.phone!).at(-1)).toBe(greeted(say(r, 'DECLINED', v, 'es')));
    expect(sentTo(r, b.phone!).at(-1)).toBe(greeted(say(r, 'BOOKED', v, 'es')));
    expect(sentTo(r, c.phone!).at(-1)).toBe(greeted(say(r, 'TAKEN', v)));
    for (const s of r.sent) expect(detectOutbound(s.body, { humanName: DEFAULT_ASSISTANT_SETTINGS.human_name }), s.body).toEqual([]);
  });

  it('an offer never follows a 911: the patient the assistant paused on is passed over', async () => {
    const r = await rig();
    const ps = freePatients(r, 4);
    const v = visitToCancel(r);
    for (const p of ps) onList(r, p);
    await runFillSweep(r.deps);
    // The best match writes an emergency: the code card sends the 911 message and pauses the assistant.
    const id = writes(r, ps[0]!.phone!, 'My face is swelling up and I have a fever of 102');
    const t = await turn(r, id);
    expect(t.outcome).toBe('handed_off');
    expect(getConversation(r.db, id)?.assistant).toBe('paused');
    const after911 = sentTo(r, ps[0]!.phone!);
    expect(after911).toHaveLength(1);

    // The time opens a minute later: the next sweep offers that mobile nothing, and the next candidate takes the place.
    clockMs += MINUTE;
    expect((await r.pms.call('cancel_appointment', { appointment_id: v.id, reason: 'patient', idempotency_key: `test_cancel:${v.id}` })).ok).toBe(true);
    expect((await runIncrementalSync(r.deps)).ok).toBe(true);
    await runFillSweep(r.deps);
    expect(sentTo(r, ps[0]!.phone!)).toEqual(after911);
    expect(offers(r).map((o) => [o.patient_id, o.state])).toEqual(ps.slice(1).map((p) => [p.id, 'sent']));
    expect(sentTo(r, ps[1]!.phone!)).toEqual([say(r, 'OFFER', v)]);
  });

  it('a dry-run reply claims, books and sends nothing', async () => {
    const r = await rig();
    const ps = freePatients(r, 3);
    const v = await offering(r, ps);
    const id = writes(r, ps[0]!.phone!, 'YES');
    const before = r.sent.length;
    r.calls.length = 0;
    const dry = await r.engine.runDry(loadSubject(r.db, id), { signal: new AbortController().signal });
    expect(dry.reply).toBe(greeted(say(r, 'BOOKED', v)));
    expect(dry.steps.find((s) => s.kind === 'responder')?.detail).toMatchObject({ key: 'waitlist_offer', detail: { dry_run: true } });
    expect(r.sent).toHaveLength(before);
    expect(r.calls.filter((c) => c === 'book_appointment' || c === 'reschedule_appointment' || c === 'remove_from_waitlist')).toEqual([]);
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
    expect(fills(r)).toEqual([expect.objectContaining({ state: 'offering' })]);
    expect(visitsAt(r, v)).toEqual([]);
    // A NO is read the same way, and declines nothing.
    const no = await r.engine.runDry({ ...loadSubject(r.db, id), input: ['no'] }, { signal: new AbortController().signal });
    expect(no.reply).toBe(greeted(say(r, 'DECLINED', v)));
    expect(offerStates(r)).toEqual(['sent', 'sent', 'sent']);
  });
});
