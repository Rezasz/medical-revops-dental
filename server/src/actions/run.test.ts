import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { captureLogger, makeDeps, repointMockConnectors, seedAgent, testEnv, tmpDbFrom, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import type { ConnectorErrorCode, ConnectorResult, RoleClient } from '../connectors/client.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import type { ConnectorRole, ToolInput, ToolName, ToolOutput } from '../connectors/roles.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ActionErrorCode, ActionResult, Channel, ConversationRow, CrmPatientRow } from '../contracts.js';
import { getConversation, listEvents, listMessages, openOperationsItem, recordInbound } from '../conversations/core.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { listCrmAppointments } from '../crm/read.js';
import { refreshPatient, runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, Balance, Patient, PatientDocument, RecordsRequest, TreatmentPlan } from '../integrations/contracts/pms.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { addDays } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { ACTIONS, actionsFor } from './catalog.js';
import { identify, verifyIdentity } from './identity.js';
import { runAction } from './run.js';
import { signSlot, slotKey, slotLabel, verifySlot, type SignedSlot } from './slots.js';
import { HINTS, NOT_BOOKABLE, NOT_OFFERED } from './texts.js';

const TODAY = '2026-11-10'; // a Tuesday
const TUESDAY_10 = Date.parse(`${TODAY}T10:00:00-07:00`);
const MINUTE = 60_000;
const DAY = 86_400_000;
const ON_FILE_SAY = "If that number is in our records, we've just texted it — reply there.";
const ASSISTANT = { kind: 'assistant' } as const;
let clockMs = TUESDAY_10;

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  mocks: RunningMocks;
  deps: TestDeps;
  db: Db;
  /** every pms tool the app called, in order */
  calls: string[];
  /** the test's own Dentrix client: its calls are not recorded */
  writer: RoleClient<'pms'>;
  /** what the fake SMS provider was asked to send */
  sms: { to: string; body: string }[];
  key: Buffer;
  real: ConnectorRegistry;
}

function recording(real: ConnectorRegistry, calls: string[]): ConnectorRegistry {
  return {
    forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
      const client = real.forRole(role);
      if (!client) return null;
      return {
        call(tool, args, signal) {
          calls.push(tool);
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

/** The gate's registry with a fake SMS provider in it (FD-16's gate stays the one that asks for it). */
function withSms(inner: ChannelRegistry, sent: { to: string; body: string }[]): ChannelRegistry {
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  return { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

/**
 * The database after one full sync of the Atlantic dataset at the rig's frozen clock, built once per file (the sync is
 * the slow part of a rig: 400 patients) and copied for every rig, so no test sees another's writes. The mock Dentrix it
 * synced from is closed once built: each rig runs its own, seeded the same, and its connector row is pointed at it.
 */
let synced: Promise<{ db: TmpDb; lines: Record<string, unknown>[] }> | null = null;
async function syncedOnce(): Promise<{ db: TmpDb; lines: Record<string, unknown>[] }> {
  synced ??= (async () => {
    const mocks = await startMocks({ modules: [dentrixModule] });
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
    const logs = captureLogger();
    const { deps, tmp } = makeDeps({ env, log: logs.log });
    try {
      seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
      expect((await runFullSync(deps)).ok).toBe(true);
    } finally {
      await deps.connectors.close();
      await mocks.close();
    }
    return { db: tmp, lines: logs.lines() };
  })();
  return synced;
}
// Not a beforeAll: a hook's 10 s default is tighter than a test's 15 s, and the first rig to ask pays for the sync.
afterAll(async () => {
  if (synced) (await synced).db.cleanup();
});

const LEVELS: Record<number, 'info' | 'warn' | 'error'> = { 30: 'info', 40: 'warn', 50: 'error' };

async function rig(o: { log?: CapturedLog } = {}): Promise<Rig> {
  clockMs = TUESDAY_10;
  setClockForTests(() => clockMs);
  const base = await syncedOnce();
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const { deps, tmp } = makeDeps({ env, ...(o.log ? { log: o.log.log } : {}) }, tmpDbFrom(base.db));
  const real = deps.connectors;
  cleanups.push(async () => {
    await real.close();
    tmp.cleanup();
  });
  repointMockConnectors(tmp.db, env);
  // What the sync logged still reaches a test's captured log, so its "no patient details in the log" checks cover it.
  if (o.log) {
    for (const { level, time: _t, pid: _p, hostname: _h, msg, ...rest } of base.lines) o.log.log[LEVELS[level as number] ?? 'info'](rest, String(msg));
  }
  const calls: string[] = [];
  deps.connectors = recording(real, calls);
  const sms: { to: string; body: string }[] = [];
  deps.channels = withSms(deps.channels, sms);
  createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
  createTeam(tmp.db, { key: 'billing', name: 'Billing' });
  createLabel(tmp.db, { key: 'vip', name: 'VIP', color: '#aa3300' });
  return { mocks, deps, db: tmp.db, calls, writer: real.forRole('pms')!, sms, key: slotKey(parseSettingsKey(env.SETTINGS_KEY)), real };
}

type Opts = Partial<Parameters<typeof runAction>[4]>;
const run = (r: Rig, id: number, name: string, input: unknown, o: Opts = {}) => runAction(r.deps, id, name, input, { actor: ASSISTANT, dryRun: false, ...o });
const codeOf = (res: ActionResult): string => (res.ok ? 'ok' : res.error);
/** The answer without its trace: what two calls are compared by. */
const answer = (res: ActionResult & { trace: unknown }): ActionResult => {
  const { trace: _trace, ...rest } = res;
  return rest as ActionResult;
};
/** The value of an answer that must be ok: asserted, so a refusal fails the test on an assertion. */
function valueOf<T>(res: ActionResult): T {
  expect(codeOf(res)).toBe('ok');
  return (res as Extract<ActionResult, { ok: true }>).value as T;
}

async function must<N extends ToolName<'pms'>>(pms: RoleClient<'pms'>, tool: N, args: ToolInput<'pms', N>): Promise<ToolOutput<'pms', N>> {
  const result: ConnectorResult<ToolOutput<'pms', N>> = await pms.call(tool, args);
  if (!result.ok) throw new Error(`${tool} failed: ${result.code}`);
  return result.value;
}
const head = async (r: Rig): Promise<number> => (await must(r.writer, 'list_changes', { since: 0, limit: 1 })).last_seq;

const inbound = (db: Db, channel: Channel, address: string): number => recordInbound(db, { channel, address, body: 'Hello' }).conversation.id;
const row = (db: Db, id: number): ConversationRow => getConversation(db, id)!;

function singles(db: Db): CrmPatientRow[] {
  return db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`,
    )
    .all() as CrmPatientRow[];
}

const appointmentsOf = (r: Rig, patientId: string): Appointment[] => r.mocks.store.list<Appointment>('appointment').filter((a) => a.patient_id === patientId);
const isUpcoming = (a: Appointment): boolean => a.status === 'scheduled' && a.date > addDays(TODAY, 1) && a.date <= addDays(TODAY, 20);

/** A patient with a number of their own (verified by it) and, when asked, a visit ahead; the thread is identified. */
/** A patient on file for one number; withVisit: with an upcoming cleaning, the type `offers` finds by default. */
function verified(r: Rig, o: { withVisit?: boolean; skip?: number; where?: (p: CrmPatientRow) => boolean } = {}): { p: CrmPatientRow; id: number; visit: Appointment | null } {
  // The visits are read once and grouped: reading them per candidate parses every visit of the practice 400 times over.
  const ahead = new Map<string, Appointment[]>();
  if (o.withVisit) for (const a of r.mocks.store.list<Appointment>('appointment')) if (isUpcoming(a)) ahead.set(a.patient_id, [...(ahead.get(a.patient_id) ?? []), a]);
  const found = singles(r.db).filter((p) => (o.where ? o.where(p) : true) && (!o.withVisit || (ahead.get(p.id) ?? []).some((a) => a.type === 'prophy')));
  const p = found[o.skip ?? 0];
  if (!p) throw new Error('no such patient in the dataset');
  const id = inbound(r.db, 'sms', p.phone!);
  expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'verified' });
  const visit = o.withVisit ? (ahead.get(p.id) ?? []).find((a) => a.type === 'prophy')! : null;
  return { p, id, visit };
}

function householdThread(r: Rig): { members: CrmPatientRow[]; id: number } {
  const phone = r.db.prepare('SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) >= 2 ORDER BY phone LIMIT 1').pluck().get() as string;
  const members = r.db.prepare('SELECT * FROM crm_patients WHERE phone = ? ORDER BY id').all(phone) as CrmPatientRow[];
  const id = inbound(r.db, 'sms', phone);
  expect(identify(r.deps, id).identity).toBe('unverified');
  return { members, id };
}

async function providerNames(r: Rig): Promise<Record<string, string>> {
  return Object.fromEntries((await must(r.writer, 'list_providers', {})).providers.map((p) => [p.id, p.name]));
}

interface Offer {
  slot_id: string;
  label: string;
}
async function offers(r: Rig, id: number, type = 'prophy', extra: Record<string, unknown> = {}): Promise<Offer[]> {
  return valueOf<{ options: Offer[] }>(await run(r, id, 'find_slots', { type, ...extra })).options;
}
const slotOf = (r: Rig, id: number, slotId: string): SignedSlot => {
  const s = verifySlot(r.key, slotId, id, realNowMs());
  expect(s, 'the offered id verifies').not.toBeNull();
  return s as SignedSlot;
};
const liveAt = (r: Rig, patientId: string, s: Pick<SignedSlot, 'date' | 'start'>): Appointment[] =>
  appointmentsOf(r, patientId).filter((a) => a.date === s.date && a.start === s.start && a.status !== 'cancelled');

const REFUSALS: readonly string[] = ['not_allowed', 'identity_required', 'needs_dob'];

describe('the action catalog', () => {
  it('every action refuses a tier or channel it does not allow, before any connector call', async () => {
    const r = await rig();
    const p = singles(r.db)[0]!;
    const contexts = {
      unknown: inbound(r.db, 'sms', '+16025550181'),
      unverified_phone: householdThread(r).id,
      verified_phone: inbound(r.db, 'sms', p.phone!),
      other: inbound(r.db, 'email', 'visitor.one@example.com'),
      operations: openOperationsItem(r.db, { ops_type: 'exception', ops_ref: 'exc:fd29', title: 'Claim held', payload: {} }, { kind: 'system' }).conversation.id,
    } as const;
    type Ctx = keyof typeof contexts;
    for (const id of Object.values(contexts)) identify(r.deps, id);
    expect(row(r.db, contexts.unknown).identity).toBe('unknown');
    expect(row(r.db, contexts.verified_phone).identity).toBe('verified');
    expect(row(r.db, contexts.other).identity).toBe('unverified');

    const PATIENT: Ctx[] = ['unknown', 'unverified_phone', 'verified_phone', 'other'];
    // The contract's table, written out here so the catalog is checked against it rather than against itself.
    const table: Record<string, { input: unknown; may: Ctx[] }> = {
      add_note: { input: { body: 'Called back about parking' }, may: PATIENT },
      add_label: { input: { label: 'vip' }, may: PATIENT },
      set_priority: { input: { priority: 'high' }, may: PATIENT },
      hand_off: { input: { team: 'front_office', summary: 'Wants a call back' }, may: PATIENT },
      check_insurance_participation: { input: { carrier: 'Delta Dental' }, may: PATIENT },
      find_slots: { input: { type: 'prophy' }, may: PATIENT },
      register_new_patient: { input: { first_name: 'Corvin', last_name: 'Hale', date_of_birth: '1990-04-02' }, may: ['unknown'] },
      verify_identity: { input: { first_name: 'Corvin', date_of_birth: '1990-04-02' }, may: ['unverified_phone', 'verified_phone'] },
      text_number_on_file: { input: { phone: '6025550142' }, may: ['other'] },
      get_patient_overview: { input: {}, may: ['verified_phone'] },
      book_slot: { input: { slot_id: 'bm90.YXNsb3Q' }, may: ['verified_phone'] },
      reschedule_visit: { input: { appointment_id: 'appt_1', slot_id: 'bm90.YXNsb3Q' }, may: ['verified_phone'] },
      cancel_visit: { input: { appointment_id: 'appt_1' }, may: ['verified_phone'] },
      confirm_visit: { input: { appointment_id: 'appt_1' }, may: ['verified_phone'] },
      add_to_waitlist: { input: { type: 'prophy' }, may: ['verified_phone'] },
      create_records_request: { input: { what: 'xrays' }, may: ['verified_phone'] },
      knowledge_lookup: { input: { query: 'parking' }, may: PATIENT },
      record_treatment_reason: { input: { reason: 'cost' }, may: ['verified_phone'] },
      hold_slot: { input: { slot_id: 'bm90.YXNsb3Q', first_name: 'Corvin', last_name: 'Hale', date_of_birth: '1990-04-02', phone: '6025550142' }, may: ['other'] },
    };
    expect(Object.keys(ACTIONS).sort()).toEqual(Object.keys(table).sort());

    // What the model is offered in each context.
    for (const ctx of Object.keys(contexts) as Ctx[]) {
      const offered = actionsFor(row(r.db, contexts[ctx])).map((a) => a.name).sort();
      const expected = Object.entries(table).filter(([, t]) => t.may.includes(ctx)).map(([name]) => name).sort();
      expect(offered, ctx).toEqual(expected);
    }

    // Every refusal, real or dry, is a refusal code and reaches no connector.
    const wanted = (ctx: Ctx, name: string): ActionErrorCode => {
      if (ctx === 'operations') return 'not_allowed';
      const verifiedOnly = table[name]!.may.length === 1 && table[name]!.may[0] === 'verified_phone';
      if (!verifiedOnly) return 'not_allowed';
      if (ctx === 'unverified_phone') return 'needs_dob';
      return 'identity_required';
    };
    const seen: Record<string, string> = {};
    const expected: Record<string, string> = {};
    for (const [name, t] of Object.entries(table)) {
      for (const ctx of Object.keys(contexts) as Ctx[]) {
        if (t.may.includes(ctx)) continue;
        for (const dryRun of [false, true]) {
          const before = r.calls.length;
          const res = await run(r, contexts[ctx], name, t.input, { dryRun });
          seen[`${name} ${ctx} ${dryRun}`] = `${codeOf(res)} calls:${r.calls.length - before}`;
          expected[`${name} ${ctx} ${dryRun}`] = `${wanted(ctx, name)} calls:0`;
          if (!res.ok) expect(REFUSALS).toContain(res.error);
        }
      }
    }
    // A verified thread with no recent last name and date of birth: the records request asks for them first.
    for (const dryRun of [false, true]) {
      const before = r.calls.length;
      const res = await run(r, contexts.verified_phone, 'create_records_request', { what: 'xrays' }, { dryRun });
      seen[`create_records_request verified_phone ${dryRun}`] = `${codeOf(res)} calls:${r.calls.length - before}`;
      expected[`create_records_request verified_phone ${dryRun}`] = 'needs_dob calls:0';
    }
    expect(seen).toEqual(expected);
  });

  it('find_slots offers at most three signed options with labels and nothing else', async () => {
    const r = await rig();
    const { p, id } = verified(r);
    const names = await providerNames(r);
    const lang = p.preferred_language === 'es' ? 'es' : 'en';

    const res = await run(r, id, 'find_slots', { type: 'prophy' });
    expect(res.ok).toBe(true);
    const value = valueOf<Record<string, unknown>>(res);
    expect(Object.keys(value)).toEqual(['options']);
    const options = value.options as Offer[];
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(3);
    for (const o of options) {
      expect(Object.keys(o).sort()).toEqual(['label', 'slot_id']);
      const s = slotOf(r, id, o.slot_id);
      expect(s).toMatchObject({ v: 1, conversation_id: id, type: 'prophy' });
      expect(s.date >= TODAY && s.date <= addDays(TODAY, 14)).toBe(true);
      // valid for 30 minutes of real time
      expect(s.expires_ms).toBe(realNowMs() + 30 * MINUTE);
      expect(o.label).toBe(slotLabel(s, names[s.provider_id]!, lang));
      for (const hidden of [s.provider_id, s.operatory_id, s.block_id]) expect(o.label).not.toContain(hidden);
      // Bound to this conversation.
      expect(verifySlot(r.key, o.slot_id, id + 1, realNowMs())).toBeNull();
    }
    // The trace keeps what the model saw: the same answer.
    expect(res.trace.result).toEqual(answer(res));

    // Declined ids are passed on as declined times: none of them comes back.
    const again = await offers(r, id, 'prophy', { exclude_slot_ids: options.map((o) => o.slot_id) });
    const when = (o: Offer) => {
      const s = slotOf(r, id, o.slot_id);
      return `${s.date} ${s.start}`;
    };
    expect(again.length).toBeGreaterThan(0);
    for (const o of again) expect(options.map(when)).not.toContain(when(o));
    // An id that does not verify is ignored, not an error.
    expect(codeOf(await run(r, id, 'find_slots', { type: 'prophy', exclude_slot_ids: ['bm90.YXNsb3Q'] }))).toBe('ok');

    // A range wider than 14 days, or a type that is not one, is invalid input.
    expect(codeOf(await run(r, id, 'find_slots', { type: 'prophy', from: TODAY, to: addDays(TODAY, 15) }))).toBe('invalid');
    expect(codeOf(await run(r, id, 'find_slots', { type: 'whitening' }))).toBe('invalid');
    // FD-159: the range refusal names the rule, so the model narrows the range instead of guessing a wider one.
    const RANGE_HINT = 'The input was not valid. Correct the named fields and try once more. Fields: from, to. Pass to on or after from, at most 14 days apart; search the next 14 days in another call.';
    for (const range of [
      { from: TODAY, to: addDays(TODAY, 24) },
      { from: addDays(TODAY, 3), to: TODAY },
    ]) {
      const wide = await run(r, id, 'find_slots', { type: 'prophy', ...range });
      expect(wide.ok ? 'ok' : { error: wide.error, hint: wide.hint }).toEqual({ error: 'invalid', hint: RANGE_HINT });
    }
    // Exactly 14 days apart is the widest range taken.
    expect(codeOf(await run(r, id, 'find_slots', { type: 'prophy', from: TODAY, to: addDays(TODAY, 14) }))).toBe('ok');
    // Any tier may ask, even an unknown number.
    const stranger = inbound(r.db, 'sms', '+16025550176');
    expect(codeOf(await run(r, stranger, 'find_slots', { type: 'prophy' }))).toBe('ok');
  });

  it('a free time Dentrix refuses for the patient answers not_allowed, never conflict, and books nothing', async () => {
    const r = await rig();
    const { p, id, visit } = verified(r, { withVisit: true });
    const [a, b] = await offers(r, id);
    if (!a || !b || !visit) throw new Error('fewer than two offers');
    const sa = slotOf(r, id, a.slot_id);
    const sb = slotOf(r, id, b.slot_id);
    // Dentrix's record turns inactive after the offer (the mirror still reads active): its writes now answer conflict.
    const record = r.mocks.store.get<Patient>('patient', p.id) as Patient;
    r.mocks.store.put('patient', p.id, { ...record, status: 'inactive' });

    const booked = await run(r, id, 'book_slot', { slot_id: a.slot_id });
    expect(booked.ok ? 'ok' : { error: booked.error, hint: booked.hint }).toEqual({ error: 'not_allowed', hint: NOT_BOOKABLE });
    expect(liveAt(r, p.id, sa)).toEqual([]);
    const moved = await run(r, id, 'reschedule_visit', { appointment_id: visit.id, slot_id: b.slot_id });
    expect(moved.ok ? 'ok' : { error: moved.error, hint: moved.hint }).toEqual({ error: 'not_allowed', hint: NOT_BOOKABLE });
    expect(liveAt(r, p.id, sb)).toEqual([]);
    expect(r.mocks.store.get<Appointment>('appointment', visit.id)).toMatchObject({ date: visit.date, start: visit.start });
    expect(listEvents(r.db, id).filter((e) => e.type === 'visit_booked')).toEqual([]);
    // The times are still free: the refusal was about the patient, never the time.
    const again = await offers(r, id);
    expect(again.map((o) => o.label)).toEqual(expect.arrayContaining([a.label, b.label]));
  });

  it('find_slots offers no times to a verified patient Dentrix will not book', async () => {
    const r = await rig();
    const { p, id } = verified(r);
    // An active verified patient gets times.
    expect((await offers(r, id)).length).toBeGreaterThan(0);
    // The mirror now reads the record inactive, as the CRM sync writes it (PM consult 48, D2).
    r.db.prepare("UPDATE crm_patients SET status = 'inactive' WHERE id = ?").run(p.id);
    r.calls.length = 0;
    const refused = await run(r, id, 'find_slots', { type: 'prophy' });
    expect(refused.ok ? 'ok' : { error: refused.error, hint: refused.hint }).toEqual({
      error: 'not_allowed',
      hint: "The practice system would not book this for this patient. Do not offer or book other times, do not say why, and never say a time was taken. Say a team member will follow up to help them book. The front office is told automatically, so do not hand off.",
    });
    expect(r.calls).toEqual([]);
    // Any other tier is unchanged: an unverified texter may be a new patient.
    const stranger = inbound(r.db, 'sms', '+16025550179');
    expect(row(r.db, stranger).identity).not.toBe('verified');
    expect((await offers(r, stranger)).length).toBeGreaterThan(0);
  });

  it('booking re-validates against the rules and Dentrix, and a slot id books once', async () => {
    const r = await rig();
    const { p, id } = verified(r);
    const other = singles(r.db)[5]!;
    const [a, b] = await offers(r, id);
    if (!a || !b) throw new Error('fewer than two offers');
    const sa = slotOf(r, id, a.slot_id);
    const sb = slotOf(r, id, b.slot_id);

    // A time taken since the offer: Dentrix no longer has it free, so the slot is refused as just taken.
    await must(r.writer, 'book_appointment', {
      patient_id: other.id,
      provider_id: sb.provider_id,
      operatory_id: sb.operatory_id,
      date: sb.date,
      start: sb.start,
      end: sb.end,
      type: 'prophy',
      booked_by: 'staff',
      idempotency_key: 'fd29-test-taken-0001',
    });
    const taken = await run(r, id, 'book_slot', { slot_id: b.slot_id });
    expect(codeOf(taken)).toBe('conflict');
    expect(taken.ok ? '' : taken.hint).toBe(HINTS.conflict);
    expect(liveAt(r, p.id, sb)).toEqual([]);

    // A properly signed slot the rules would never offer (a crown preparation in hygiene time) is refused too.
    const forged = signSlot(r.key, { ...sa, type: 'crown_prep', end: `${String(Number(sa.start.slice(0, 2)) + 1).padStart(2, '0')}:${sa.start.slice(3)}` });
    expect(codeOf(await run(r, id, 'book_slot', { slot_id: forged }))).toBe('conflict');
    expect(liveAt(r, p.id, sa)).toEqual([]);

    // The same call twice at once books one visit, and both answers name it.
    const [one, two] = await Promise.all([run(r, id, 'book_slot', { slot_id: a.slot_id }), run(r, id, 'book_slot', { slot_id: a.slot_id })]);
    const booked = valueOf<{ booked: { appointment_id: string; label: string } }>(one!).booked;
    expect(booked.label).toBe(a.label);
    expect(valueOf<{ booked: { appointment_id: string } }>(two!).booked.appointment_id).toBe(booked.appointment_id);
    expect(liveAt(r, p.id, sa).map((x) => x.id)).toEqual([booked.appointment_id]);
    // A retried turn later still books once.
    const three = await run(r, id, 'book_slot', { slot_id: a.slot_id });
    expect(valueOf<{ booked: { appointment_id: string } }>(three).booked.appointment_id).toBe(booked.appointment_id);
    expect(liveAt(r, p.id, sa).map((x) => x.id)).toEqual([booked.appointment_id]);
    expect(r.mocks.store.get<Appointment>('appointment', booked.appointment_id)).toMatchObject({
      patient_id: p.id,
      provider_id: sa.provider_id,
      operatory_id: sa.operatory_id,
      date: sa.date,
      start: sa.start,
      end: sa.end,
      type: 'prophy',
      booked_by: 'assistant',
    });

    // An id offered to another conversation is not this conversation's token: invalid. This one's, past its time: expired.
    const elsewhere = verified(r, { skip: 3 });
    expect(codeOf(await run(r, elsewhere.id, 'book_slot', { slot_id: a.slot_id }))).toBe('invalid');
    const [later] = await offers(r, id);
    clockMs += 31 * MINUTE;
    const stale = await run(r, id, 'book_slot', { slot_id: later!.slot_id });
    expect(codeOf(stale)).toBe('expired');
    expect(stale.ok ? '' : stale.hint).toBe(HINTS.expired);
  });

  it("a turn's language labels the slots whatever the patient prefers; a staff run keeps the preference", async () => {
    const r = await rig();
    const { p, id } = verified(r, { where: (x) => x.preferred_language === 'es' });
    expect(p.preferred_language).toBe('es');
    const names = await providerNames(r);
    const labelsOf = (res: ActionResult, lang: 'en' | 'es') =>
      valueOf<{ options: Offer[] }>(res).options.map((o) => {
        const s = slotOf(r, id, o.slot_id);
        return { got: o.label, want: slotLabel(s, names[s.provider_id]!, lang) };
      });
    // The turn is in English: the labels are English, though the patient prefers Spanish.
    const english = labelsOf(await run(r, id, 'find_slots', { type: 'prophy' }, { lang: 'en' }), 'en');
    expect(english.length).toBeGreaterThan(0);
    for (const l of english) expect(l.got).toBe(l.want);
    // No turn language: the patient's preference, for the assistant and for a staff run alike.
    const member = seedAgent(r.db, { first_name: 'Odile', last_name: 'Marsh', email: 'odile.marsh@example.com' });
    for (const actor of [ASSISTANT, { kind: 'staff' as const, id: member.id }]) {
      const spanish = labelsOf(await run(r, id, 'find_slots', { type: 'prophy' }, { actor }), 'es');
      expect(spanish.length, actor.kind).toBeGreaterThan(0);
      for (const l of spanish) expect(l.got, actor.kind).toBe(l.want);
      // The two languages read differently, so the checks above can tell them apart.
      expect(spanish[0]!.got, actor.kind).not.toBe(english[0]!.got);
    }
    // Booking reads its label out in the turn's language too.
    const [a] = valueOf<{ options: Offer[] }>(await run(r, id, 'find_slots', { type: 'prophy' }, { lang: 'en' })).options;
    const sa = slotOf(r, id, a!.slot_id);
    const booked = valueOf<{ booked: { label: string } }>(await run(r, id, 'book_slot', { slot_id: a!.slot_id }, { lang: 'en' })).booked;
    expect(booked.label).toBe(slotLabel(sa, names[sa.provider_id]!, 'en'));
  });

  it('a slot_id that is not a token is invalid with the find_slots hint; a real token past its time is expired', async () => {
    const r = await rig();
    const { p, id, visit } = verified(r, { withVisit: true });
    const [a] = await offers(r, id);
    const SLOT_HINT = 'Pass slot_id exactly as find_slots returned it.';
    const payload = a!.slot_id.split('.')[0]!;
    // A label read back as an id, garbage, a forged signature, a tampered payload: invalid, naming find_slots.
    for (const slot_id of ['Tue, Nov 17 at 9:00 AM', 'slot 2', 'bm90.YXNsb3Q', `${payload}.AAAA`, `${payload.slice(0, -2)}xx.${a!.slot_id.split('.')[1]}`]) {
      for (const [name, input] of [
        ['book_slot', { slot_id }],
        ['reschedule_visit', { appointment_id: visit!.id, slot_id }],
      ] as const) {
        const res = await run(r, id, name, input);
        expect(codeOf(res), `${name} ${slot_id}`).toBe('invalid');
        const hint = res.ok ? '' : res.hint;
        expect(hint.startsWith(HINTS.invalid), name).toBe(true);
        expect(hint, name).toContain('slot_id');
        expect(hint, name).toContain(SLOT_HINT);
        // It quotes no part of the id, and names no check.
        for (const piece of [slot_id, payload.slice(0, 12), 'Nov 17', 'signature', 'conversation']) expect(hint, `${name} ${piece}`).not.toContain(piece);
      }
    }
    // Another conversation's token is not this conversation's: invalid too.
    const elsewhere = verified(r, { where: (x) => x.id !== p.id });
    expect(elsewhere.id).not.toBe(id);
    expect(codeOf(await run(r, elsewhere.id, 'book_slot', { slot_id: a!.slot_id }))).toBe('invalid');
    // This conversation's real token past its time: expired, with the expired hint.
    clockMs += 31 * MINUTE;
    for (const [name, input] of [
      ['book_slot', { slot_id: a!.slot_id }],
      ['reschedule_visit', { appointment_id: visit!.id, slot_id: a!.slot_id }],
    ] as const) {
      const stale = await run(r, id, name, input);
      expect(codeOf(stale), name).toBe('expired');
      expect(stale.ok ? '' : stale.hint, name).toBe(HINTS.expired);
    }
  });

  // FD-162 (LIVE-SIM's D2): an assistant turn passes the open offer the patient read; no other slot books or moves.
  it('on an assistant turn only a slot in the open offer books or moves a visit, real or dry; any other is refused and writes nothing', async () => {
    const r = await rig();
    const { p, id, visit } = verified(r, { withVisit: true });
    const [a, b] = await offers(r, id, visit!.type);
    if (!a || !b) throw new Error('fewer than two offers');
    const sa = slotOf(r, id, a.slot_id);
    const sb = slotOf(r, id, b.slot_id);
    const before = r.mocks.store.get<Appointment>('appointment', visit!.id);
    const refused = { ok: false, error: 'expired', hint: NOT_OFFERED };
    for (const dryRun of [true, false]) {
      // b is this conversation's own token, live and free, but the patient read only a.
      expect(answer(await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: b.slot_id }, { offered: [a.slot_id], dryRun })), `dry ${dryRun}`).toEqual(refused);
      expect(answer(await run(r, id, 'book_slot', { slot_id: b.slot_id }, { offered: [a.slot_id], dryRun })), `dry ${dryRun}`).toEqual(refused);
      // No open offer (none read, or a booking already failed in the turn): not even a.
      expect(answer(await run(r, id, 'book_slot', { slot_id: a.slot_id }, { offered: [], dryRun })), `dry ${dryRun}`).toEqual(refused);
    }
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)).toEqual(before);
    expect(liveAt(r, p.id, sa)).toEqual([]);
    expect(liveAt(r, p.id, sb)).toEqual([]);
    // The time the patient read moves the visit.
    expect(codeOf(await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: a.slot_id }, { offered: [a.slot_id] }))).toBe('ok');
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)).toMatchObject({ date: sa.date, start: sa.start, status: 'scheduled' });
  });

  it("reschedule, cancel and confirm touch only the linked patient's visits", async () => {
    const r = await rig();
    const { p, id, visit } = verified(r, { withVisit: true });
    const someoneElse = verified(r, { withVisit: true, skip: 1 });
    const theirs = someoneElse.visit!;
    expect(someoneElse.p.id).not.toBe(p.id);
    const [slot] = await offers(r, id, theirs.type);

    const before = r.mocks.store.get<Appointment>('appointment', theirs.id);
    const answers: Record<string, ActionResult[]> = {};
    for (const [name, extra] of [
      ['cancel_visit', {}],
      ['confirm_visit', {}],
      ['reschedule_visit', { slot_id: slot!.slot_id }],
    ] as const) {
      const foreign = answer(await run(r, id, name, { appointment_id: theirs.id, ...extra }));
      const unknown = answer(await run(r, id, name, { appointment_id: 'appt_nobody', ...extra }));
      answers[name] = [foreign, unknown];
      // Another patient's visit and a visit that does not exist get the same answer.
      expect(foreign, name).toEqual(unknown);
      expect(codeOf(foreign), name).toBe('not_found');
    }
    expect(r.mocks.store.get<Appointment>('appointment', theirs.id)).toEqual(before);

    // The linked patient's own visit: confirmed, then moved.
    const names = await providerNames(r);
    const confirmed = await run(r, id, 'confirm_visit', { appointment_id: visit!.id });
    expect(valueOf<{ confirmed: { appointment_id: string } }>(confirmed).confirmed.appointment_id).toBe(visit!.id);
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)?.status).toBe('confirmed');
    // A time found for another visit type does not move this one: its length and rules are the cleaning's.
    const [consult] = await offers(r, id, 'consult');
    expect(codeOf(await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: consult!.slot_id }))).toBe('invalid');
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)?.status).toBe('confirmed');
    const [move] = await offers(r, id, visit!.type);
    const target = slotOf(r, id, move!.slot_id);
    const moved = await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: move!.slot_id });
    expect(valueOf<{ booked: { appointment_id: string; label: string } }>(moved).booked).toEqual({
      appointment_id: visit!.id,
      label: slotLabel(target, names[target.provider_id]!, p.preferred_language === 'es' ? 'es' : 'en'),
    });
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)).toMatchObject({ date: target.date, start: target.start, status: 'scheduled' });
  });

  it('a confirm after a reschedule confirms the new time', async () => {
    const r = await rig();
    const { id, visit } = verified(r, { withVisit: true });
    const inDentrix = () => r.mocks.store.get<Appointment>('appointment', visit!.id);
    expect(codeOf(await run(r, id, 'confirm_visit', { appointment_id: visit!.id }))).toBe('ok');
    expect(inDentrix()?.status).toBe('confirmed');
    const [move] = await offers(r, id, visit!.type);
    const target = slotOf(r, id, move!.slot_id);
    expect(codeOf(await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: move!.slot_id }))).toBe('ok');
    // Dentrix puts a moved visit back to scheduled, so the reminder for the new time asks for a confirm again.
    expect(inDentrix()).toMatchObject({ date: target.date, start: target.start, status: 'scheduled' });
    const again = await run(r, id, 'confirm_visit', { appointment_id: visit!.id });
    expect(inDentrix()).toMatchObject({ date: target.date, start: target.start, status: 'confirmed' });
    expect(codeOf(again)).toBe('ok');
  });

  it('a confirm after a move to another time on the same date confirms the new time', async () => {
    const r = await rig();
    const { id, visit } = verified(r, { withVisit: true });
    const inDentrix = () => r.mocks.store.get<Appointment>('appointment', visit!.id);
    expect(codeOf(await run(r, id, 'confirm_visit', { appointment_id: visit!.id }))).toBe('ok');
    expect(inDentrix()?.status).toBe('confirmed');
    // A time on the visit's own date: the confirm key must change with the start time, not only the date.
    const sameDay = (await offers(r, id, visit!.type, { from: visit!.date, to: visit!.date }))
      .map((o) => ({ o, s: slotOf(r, id, o.slot_id) }))
      .find(({ s }) => s.date === visit!.date && s.start !== visit!.start);
    expect(sameDay, 'an open time on the same date').toBeDefined();
    const target = sameDay!.s;
    expect(codeOf(await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: sameDay!.o.slot_id }))).toBe('ok');
    expect(inDentrix()).toMatchObject({ date: visit!.date, start: target.start, status: 'scheduled' });
    const again = await run(r, id, 'confirm_visit', { appointment_id: visit!.id });
    expect(inDentrix()).toMatchObject({ date: visit!.date, start: target.start, status: 'confirmed' });
    expect(codeOf(again)).toBe('ok');
  });

  it('a confirm is reported only when Dentrix reads the visit confirmed', async () => {
    const r = await rig();
    const { id, visit } = verified(r, { withVisit: true });
    expect(codeOf(await run(r, id, 'confirm_visit', { appointment_id: visit!.id }))).toBe('ok');
    // The front desk cancels the visit in Dentrix; the patient then answers the old reminder. The same visit at the
    // same time gives the same key, so Dentrix replays its first answer: the re-read is what tells.
    await must(r.writer, 'cancel_appointment', { appointment_id: visit!.id, reason: 'practice', idempotency_key: 'fd29-test-cancel-0001' });
    const again = await run(r, id, 'confirm_visit', { appointment_id: visit!.id });
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)?.status).toBe('cancelled');
    expect(codeOf(again)).toBe('expired');
  });

  it('a time freed by a cancel can take a moved visit', async () => {
    const r = await rig();
    const { p, id, visit } = verified(r, { withVisit: true });
    const [x] = await offers(r, id, visit!.type);
    const sx = slotOf(r, id, x!.slot_id);
    const first = valueOf<{ booked: { appointment_id: string } }>(await run(r, id, 'book_slot', { slot_id: x!.slot_id })).booked.appointment_id;
    expect(first).not.toBe(visit!.id);
    expect(codeOf(await run(r, id, 'cancel_visit', { appointment_id: first }))).toBe('ok');
    expect(liveAt(r, p.id, sx)).toEqual([]);
    // Another visit moved into the time the cancel freed, by the same offered id: a move, not a replay of the booking.
    const moved = await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: x!.slot_id });
    expect(codeOf(moved)).toBe('ok');
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)).toMatchObject({ date: sx.date, start: sx.start, status: 'scheduled' });
  });

  it('a slot booked, cancelled and booked again under the same id is not reported as booked', async () => {
    const r = await rig();
    const { p, id } = verified(r);
    const [a] = await offers(r, id);
    const s = slotOf(r, id, a!.slot_id);
    const first = valueOf<{ booked: { appointment_id: string } }>(await run(r, id, 'book_slot', { slot_id: a!.slot_id })).booked.appointment_id;
    expect(codeOf(await run(r, id, 'cancel_visit', { appointment_id: first }))).toBe('ok');
    // Dentrix replays its first answer for the key; the visit it names is cancelled, so this is not a booking.
    const again = await run(r, id, 'book_slot', { slot_id: a!.slot_id });
    expect(codeOf(again)).toBe('expired');
    expect(r.mocks.store.get<Appointment>('appointment', first)?.status).toBe('cancelled');
    expect(liveAt(r, p.id, s)).toEqual([]);
  });

  it("a cancel keeps the visit's booking note and the patient's reason reaches staff", async () => {
    const r = await rig();
    const { id, visit } = verified(r, { withVisit: true });
    r.mocks.store.put<Appointment>('appointment', visit!.id, { ...visit!, note: 'Bring the night guard' });
    const res = await run(r, id, 'cancel_visit', { appointment_id: visit!.id, reason: 'My car broke down' });
    expect(codeOf(res)).toBe('ok');
    expect(r.mocks.store.get<Appointment>('appointment', visit!.id)).toMatchObject({ status: 'cancelled', note: 'Bring the night guard' });
    const notes = listMessages(r.db, id).filter((m) => m.kind === 'note');
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain('My car broke down');
    expect(notes[0]!.direction).toBe('internal');
    // No reason, no note.
    const { id: id2, visit: visit2 } = verified(r, { withVisit: true, skip: 1 });
    expect(codeOf(await run(r, id2, 'cancel_visit', { appointment_id: visit2!.id }))).toBe('ok');
    expect(listMessages(r.db, id2).filter((m) => m.kind === 'note')).toEqual([]);
  });

  it('a records request maps what to documents and names the recipient', async () => {
    const r = await rig();
    const docs = r.mocks.store.list<PatientDocument>('document');
    const kindsOf = (patientId: string) => new Set(docs.filter((d) => d.patient_id === patientId).map((d) => d.kind));
    const { p, id } = verified(r, { where: (x) => kindsOf(x.id).has('xray') && [...kindsOf(x.id)].some((k) => k !== 'xray') });
    expect(verifyIdentity(r.deps, id, { last_name: p.last_name, date_of_birth: p.date_of_birth }).ok).toBe(true);
    const requests = () => r.mocks.store.list<RecordsRequest>('records_request').filter((q) => q.patient_id === p.id);
    const mine = docs.filter((d) => d.patient_id === p.id);

    expect(codeOf(await run(r, id, 'create_records_request', { what: 'xrays' }))).toBe('ok');
    expect(codeOf(await run(r, id, 'create_records_request', { what: 'records', send_to: 'Penhallow Family Dental' }))).toBe('ok');
    expect(codeOf(await run(r, id, 'create_records_request', { what: 'both' }))).toBe('ok');
    const sorted = (ids: string[] | 'all') => (ids === 'all' ? ids : [...ids].sort());
    expect(requests().map((q) => [q.recipient, sorted(q.document_ids)])).toEqual([
      [{ kind: 'patient', name: p.first_name }, mine.filter((d) => d.kind === 'xray').map((d) => d.id).sort()],
      [{ kind: 'other', name: 'Penhallow Family Dental' }, mine.filter((d) => d.kind !== 'xray').map((d) => d.id).sort()],
      [{ kind: 'patient', name: p.first_name }, 'all'],
    ]);
    const events = listEvents(r.db, id).filter((e) => e.type === 'records_request');
    expect(events.map((e) => [e.detail.what, e.detail.to])).toEqual([
      ['xrays', 'patient'],
      ['records', 'office'],
      ['both', 'patient'],
    ]);
    expect(events.map((e) => e.detail.request_id)).toEqual(requests().map((q) => q.id));
    expect(JSON.stringify(events)).not.toContain('Penhallow');

    // None of that kind on the chart: not found, nothing asked of the front desk.
    const bare = verified(r, { where: (x) => !kindsOf(x.id).has('xray') });
    expect(verifyIdentity(r.deps, bare.id, { last_name: bare.p.last_name, date_of_birth: bare.p.date_of_birth }).ok).toBe(true);
    const none = await run(r, bare.id, 'create_records_request', { what: 'xrays' });
    expect(codeOf(none)).toBe('not_found');
    expect(none.ok ? '' : none.hint).toBe(HINTS.not_found);
    expect(r.mocks.store.list<RecordsRequest>('records_request').filter((q) => q.patient_id === bare.p.id)).toEqual([]);
  });

  it('a staff approval stands in for the records confirmation window', async () => {
    const r = await rig();
    const docs = r.mocks.store.list<PatientDocument>('document');
    const { p, id } = verified(r, { where: (x) => docs.some((d) => d.patient_id === x.id && d.kind === 'xray') });
    const member = seedAgent(r.db, { first_name: 'Tamsin', last_name: 'Orrow', email: 'tamsin.orrow@example.com' });
    const staff = { kind: 'staff' as const, id: member.id };
    expect(codeOf(await run(r, id, 'create_records_request', { what: 'xrays' }))).toBe('needs_dob');
    // Someone who is not a staff member approves nothing.
    expect(codeOf(await run(r, id, 'create_records_request', { what: 'xrays' }, { actor: staff, approvedBy: member.id + 1000 }))).toBe('needs_dob');
    const approved = await run(r, id, 'create_records_request', { what: 'xrays' }, { actor: staff, approvedBy: member.id });
    expect(codeOf(approved)).toBe('ok');
    expect(r.mocks.store.list<RecordsRequest>('records_request').filter((q) => q.patient_id === p.id)).toHaveLength(1);
    expect(listEvents(r.db, id).filter((e) => e.type === 'records_request').map((e) => [e.actor_kind, e.actor_id])).toEqual([['staff', member.id]]);
  });

  it("a write refreshes the patient's mirror", async () => {
    const r = await rig();
    const { p, id } = verified(r);
    const [a] = await offers(r, id);
    const booked = valueOf<{ booked: { appointment_id: string } }>(await run(r, id, 'book_slot', { slot_id: a!.slot_id })).booked.appointment_id;
    // In the mirror at once, without waiting for the next sync.
    expect(listCrmAppointments(r.db, p.id).find((x) => x.id === booked)?.status).toBe('scheduled');
    expect(codeOf(await run(r, id, 'confirm_visit', { appointment_id: booked }))).toBe('ok');
    // A second write within the minute still refreshes (forced past the once-a-minute limit).
    expect(listCrmAppointments(r.db, p.id).find((x) => x.id === booked)?.status).toBe('confirmed');
    // A cancel too: Dentrix's overview leaves a cancelled visit out, so the refresh re-reads it by id.
    expect(codeOf(await run(r, id, 'cancel_visit', { appointment_id: booked }))).toBe('ok');
    expect(listCrmAppointments(r.db, p.id).find((x) => x.id === booked)?.status).toBe('cancelled');
  });

  it('the overview the model sees carries no amount, note text, medical-alert detail or contact detail', async () => {
    const r = await rig();
    const providers = (await must(r.writer, 'list_providers', {})).providers;
    const hygienist = providers.find((x) => x.kind === 'hygienist')!;
    // An invented patient, written into the mock Dentrix with every kind of detail the model must not see.
    const at = new Date(TUESDAY_10).toISOString();
    const patient: Patient = {
      id: 'pat_fd29_redact',
      first_name: 'Odalys',
      last_name: 'Fennimore',
      date_of_birth: '1979-06-14',
      phone: '+16025550188',
      email: 'odalys.fennimore@example.com',
      household_id: null,
      preferred_channel: 'sms',
      preferred_language: 'es',
      contact_prefs: { sms: true, email: true, phone: true },
      insurance: { carrier: 'Harborline Dental', plan_type: 'ppo', member_id_last4: '4417' },
      recall_type: 'prophy',
      recall_due: '2027-01-12',
      last_visit: '2026-07-12',
      medical_alert: true,
      status: 'active',
      created_at: at,
      updated_at: at,
    };
    const visitDate = addDays(TODAY, 8);
    const visit: Appointment = {
      id: 'appt_fd29_redact',
      patient_id: patient.id,
      provider_id: hygienist.id,
      operatory_id: 'op_hyg',
      date: visitDate,
      start: '08:00',
      end: '09:00',
      type: 'prophy',
      procedures: ['D1110'],
      status: 'scheduled',
      booked_by: 'staff',
      note: 'Latex allergy, use nitrile gloves',
      created_at: at,
      updated_at: at,
    };
    const plan: TreatmentPlan = {
      id: 'tp_fd29_redact',
      patient_id: patient.id,
      created_on: '2026-07-12',
      status: 'open',
      items: [{ id: 'ti_fd29_1', cdt_code: 'D2740', description: 'Crown on the upper left molar', tooth: '14', priority: 'A', fee_cents: 125_000, status: 'proposed' }],
    };
    const balance: Balance = { patient_id: patient.id, as_of: TODAY, total_cents: 48_250, aging: { d0_30: 48_250, d31_60: 0, d61_90: 0, d90_plus: 0 } };
    r.mocks.store.put('patient', patient.id, patient);
    r.mocks.store.put('appointment', visit.id, visit);
    r.mocks.store.put('treatment_plan', plan.id, plan);
    r.mocks.store.put('balance', patient.id, balance);
    expect((await refreshPatient(r.deps, patient.id, undefined, { force: true })).ok).toBe(true);
    const id = inbound(r.db, 'sms', patient.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: patient.id, identity: 'verified' });

    const res = await run(r, id, 'get_patient_overview', {});
    const seen = valueOf<Record<string, unknown>>(res);
    expect(Object.keys(seen).sort()).toEqual(
      ['first_name', 'upcoming', 'last_visit', 'recall', 'open_treatment', 'insurance', 'preferred_channel', 'preferred_language', 'has_balance', 'has_medical_alert'].sort(),
    );
    expect(seen).toMatchObject({
      first_name: 'Odalys',
      last_visit: '2026-07-12',
      open_treatment: ['Crown on the upper left molar'],
      insurance: { carrier: 'Harborline Dental', plan_type: 'ppo' },
      preferred_channel: 'sms',
      preferred_language: 'es',
      has_balance: true,
      has_medical_alert: true,
    });
    expect(seen.upcoming).toEqual([{ appointment_id: visit.id, label: slotLabel(visit, hygienist.name, 'es'), type: 'Cleaning', status: 'scheduled' }]);
    expect((seen.recall as { due: string }).due).toBe('2027-01-12');
    const text = JSON.stringify(answer(res));
    for (const hidden of ['48250', '482.5', '125000', '1250', 'Latex', 'nitrile', '4417', '1979-06-14', '6025550188', 'odalys.fennimore', 'Fennimore', 'cents', 'fee', 'note', 'member', 'D2740']) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it('registering links only a record Dentrix created', async () => {
    const r = await rig();
    const address = '+16025550187';
    expect(r.db.prepare('SELECT COUNT(*) FROM crm_patients WHERE phone = ?').pluck().get(address)).toBe(0);
    const id = inbound(r.db, 'sms', address);
    expect(identify(r.deps, id).identity).toBe('unknown');
    const existing = r.mocks.store.list<Patient>('patient')[7]!;
    const patientsBefore = r.mocks.store.list<Patient>('patient').length;
    const headBefore = await head(r);
    const rowBefore = row(r.db, id);
    const eventsBefore = listEvents(r.db, id).length;

    // A record with that name and date of birth exists: nothing linked, nothing written, and no "you are a patient".
    const same = await run(r, id, 'register_new_patient', {
      first_name: existing.first_name.toUpperCase(),
      last_name: existing.last_name,
      date_of_birth: existing.date_of_birth,
    });
    expect(codeOf(same)).toBe('existing_record');
    expect(same.ok ? '' : same.hint).toBe(HINTS.existing_record);
    expect(row(r.db, id)).toEqual(rowBefore);
    // The one event is the day's registration check, of no name or date of birth.
    expect(listEvents(r.db, id).slice(eventsBefore).map((e) => [e.type, e.actor_kind, e.detail])).toEqual([['registration_check', 'assistant', {}]]);
    expect(r.mocks.store.list<Patient>('patient')).toHaveLength(patientsBefore);
    expect(await head(r)).toBe(headBefore);

    // A new person, from another number (this one has had its registration for the day; 555-02xx is outside the mock's
    // 555-01xx pool): Dentrix creates the record with the thread's number, and the thread is linked and verified.
    const newcomerAddress = '+16025550290';
    expect(r.db.prepare('SELECT COUNT(*) FROM crm_patients WHERE phone = ?').pluck().get(newcomerAddress)).toBe(0);
    const newcomer = inbound(r.db, 'sms', newcomerAddress);
    expect(identify(r.deps, newcomer).identity).toBe('unknown');
    const created = await run(r, newcomer, 'register_new_patient', { first_name: 'Corvin', last_name: 'Hale', date_of_birth: '1990-04-02', email: 'corvin.hale@example.com' });
    expect(codeOf(created)).toBe('ok');
    const made = r.mocks.store.list<Patient>('patient').find((x) => x.first_name === 'Corvin' && x.last_name === 'Hale')!;
    expect(made).toMatchObject({ phone: newcomerAddress, email: 'corvin.hale@example.com', date_of_birth: '1990-04-02' });
    expect(row(r.db, newcomer)).toMatchObject({ patient_id: made.id, identity: 'verified' });
    // The mirror has the new record, so the next turn's identify keeps the link.
    expect(identify(r.deps, newcomer)).toMatchObject({ patient_id: made.id, identity: 'verified' });
  });

  it('register_new_patient runs once per number per practice day: a second call on any phone channel answers not_allowed before Dentrix, and two at once reach Dentrix once', async () => {
    const r = await rig();
    const existing = r.mocks.store.list<Patient>('patient')[7]!;
    const probe = { first_name: existing.first_name, last_name: existing.last_name, date_of_birth: existing.date_of_birth };
    const newcomer = { first_name: 'Corvin', last_name: 'Hale', date_of_birth: '1990-04-02' };
    /** The number's SMS, WhatsApp and voice threads, each unknown. */
    const fresh = (address: string): number[] => {
      expect(r.db.prepare('SELECT COUNT(*) FROM crm_patients WHERE phone = ?').pluck().get(address)).toBe(0);
      return (['sms', 'whatsapp', 'voice'] as const).map((channel) => {
        const id = inbound(r.db, channel, address);
        expect(identify(r.deps, id).identity).toBe('unknown');
        return id;
      });
    };
    const registrations = (ids: number[]) => ids.flatMap((id) => listEvents(r.db, id)).filter((e) => e.type === 'registration_check');
    const attempt = async (id: number, input: unknown, o: Opts = {}): Promise<string> => {
      const before = r.calls.length;
      const res = await run(r, id, 'register_new_patient', input, o);
      return `${codeOf(res)} calls:${r.calls.length - before}`;
    };

    const first = fresh('+16025550291');
    const [sms, whatsapp, voice] = first as [number, number, number];
    // The first call reaches Dentrix and is counted.
    expect(codeOf(await run(r, sms, 'register_new_patient', probe))).toBe('existing_record');
    // Every later call that day, on any phone channel of the number, real or dry, is refused before Dentrix.
    for (const id of [sms, whatsapp, voice]) expect(await attempt(id, newcomer), String(id)).toBe('not_allowed calls:0');
    expect(await attempt(whatsapp, newcomer, { dryRun: true })).toBe('not_allowed calls:0');
    expect(registrations(first).map((e) => [e.conversation_id, e.actor_kind, e.detail])).toEqual([[sms, 'assistant', {}]]);

    // Another number: input that fails its schema and a dry run are never counted.
    const second = fresh('+16025550292');
    const [sms2, whatsapp2] = second as [number, number, number];
    expect(codeOf(await run(r, sms2, 'register_new_patient', { ...newcomer, date_of_birth: 'April 2' }))).toBe('invalid');
    expect(codeOf(await run(r, sms2, 'register_new_patient', newcomer, { dryRun: true }))).toBe('ok');
    expect(registrations(second)).toEqual([]);
    // Two at once on two channels of it: Dentrix is asked once.
    const before = r.calls.length;
    const both = await Promise.all([run(r, sms2, 'register_new_patient', newcomer), run(r, whatsapp2, 'register_new_patient', newcomer)]);
    expect(both.map(codeOf).sort()).toEqual(['not_allowed', 'ok']);
    const reached = r.calls.slice(before);
    expect(reached.filter((t) => t === 'find_patient')).toHaveLength(1);
    expect(reached.filter((t) => t === 'register_new_patient')).toHaveLength(1);
    expect(r.mocks.store.list<Patient>('patient').filter((x) => x.first_name === 'Corvin' && x.last_name === 'Hale')).toHaveLength(1);
    expect(registrations(second)).toHaveLength(1);

    // The next practice day the first number may ask once more.
    clockMs += DAY;
    expect(codeOf(await run(r, whatsapp, 'register_new_patient', probe))).toBe('existing_record');
  });

  it('texting the number on file says the same sentence either way and sends at most once a day', async () => {
    const r = await rig();
    const p = singles(r.db)[2]!;
    const id = inbound(r.db, 'email', 'visitor.two@example.com');
    identify(r.deps, id);
    const tenDigits = p.phone!.slice(2);
    const expected = { ok: true, value: {}, say: ON_FILE_SAY };

    const first = await run(r, id, 'text_number_on_file', { phone: tenDigits });
    expect(answer(first)).toEqual(expected);
    expect(r.sms).toEqual([{ to: p.phone, body: "This is Atlantic Dental's virtual assistant. You asked about your visit — reply to this text and we'll help." }]);
    // Asked again, in either form, and for a number on file for nobody: the same answer, nothing more sent.
    expect(answer(await run(r, id, 'text_number_on_file', { phone: tenDigits }))).toEqual(expected);
    expect(answer(await run(r, id, 'text_number_on_file', { phone: p.phone }))).toEqual(expected);
    expect(answer(await run(r, id, 'text_number_on_file', { phone: '6025550175' }))).toEqual(expected);
    expect(r.sms).toHaveLength(1);
    // The text went out on the number's own SMS thread, through the gate, as the assistant.
    const smsThread = r.db.prepare("SELECT id FROM conversations WHERE channel = 'sms' AND address = ?").pluck().get(p.phone) as number;
    expect(listMessages(r.db, smsThread).filter((m) => m.direction === 'out').map((m) => [m.author_kind, m.delivery])).toEqual([['assistant', 'sent']]);
    expect(r.db.prepare("SELECT COUNT(*) FROM conversations WHERE address = '+16025550175'").pluck().get()).toBe(0);
    // The next practice day it may go once more.
    clockMs += DAY;
    expect(answer(await run(r, id, 'text_number_on_file', { phone: tenDigits }))).toEqual(expected);
    expect(answer(await run(r, id, 'text_number_on_file', { phone: tenDigits }))).toEqual(expected);
    expect(r.sms).toHaveLength(2);
  });

  it('dry-run checks everything and writes nothing', async () => {
    const r = await rig();
    const docs = r.mocks.store.list<PatientDocument>('document');
    const { p, id, visit } = verified(r, { withVisit: true, where: (x) => docs.some((d) => d.patient_id === x.id) });
    expect(verifyIdentity(r.deps, id, { last_name: p.last_name, date_of_birth: p.date_of_birth }).ok).toBe(true);
    const [a, b] = await offers(r, id);
    const sb = slotOf(r, id, b!.slot_id);
    await must(r.writer, 'book_appointment', {
      patient_id: singles(r.db)[9]!.id,
      provider_id: sb.provider_id,
      operatory_id: sb.operatory_id,
      date: sb.date,
      start: sb.start,
      end: sb.end,
      type: 'prophy',
      booked_by: 'staff',
      idempotency_key: 'fd29-test-taken-0002',
    });
    const unknown = inbound(r.db, 'sms', '+16025550187');
    const email = inbound(r.db, 'email', 'visitor.three@example.com');
    const house = householdThread(r);
    const m = house.members[0]!;
    for (const conv of [unknown, email]) identify(r.deps, conv);

    const snapshot = async () => ({
      head: await head(r),
      conversations: r.db.prepare('SELECT * FROM conversations ORDER BY id').all(),
      messages: r.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get(),
      events: r.db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get(),
      sendLog: r.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get(),
      labels: r.db.prepare('SELECT COUNT(*) FROM conversation_labels').pluck().get(),
      sms: r.sms.length,
    });
    const before = await snapshot();
    const dry = (conv: number, name: string, input: unknown) => run(r, conv, name, input, { dryRun: true });

    const results: Record<string, unknown> = {
      book: answer(await dry(id, 'book_slot', { slot_id: a!.slot_id })),
      reschedule: answer(await dry(id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: a!.slot_id })),
      cancel: codeOf(await dry(id, 'cancel_visit', { appointment_id: visit!.id, reason: 'Out of town' })),
      confirm: codeOf(await dry(id, 'confirm_visit', { appointment_id: visit!.id })),
      waitlist: codeOf(await dry(id, 'add_to_waitlist', { type: 'prophy', prefer: { days: ['mon'] } })),
      records: codeOf(await dry(id, 'create_records_request', { what: 'both', send_to: 'Penhallow Family Dental' })),
      note: codeOf(await dry(id, 'add_note', { body: 'Prefers mornings' })),
      label: codeOf(await dry(id, 'add_label', { label: 'vip' })),
      priority: codeOf(await dry(id, 'set_priority', { priority: 'urgent' })),
      handoff: codeOf(await dry(id, 'hand_off', { team: 'front_office', summary: 'Wants a call', priority: 'high' })),
      register: codeOf(await dry(unknown, 'register_new_patient', { first_name: 'Corvin', last_name: 'Hale', date_of_birth: '1990-04-02' })),
      text: answer(await dry(email, 'text_number_on_file', { phone: p.phone })),
      verify: codeOf(await dry(house.id, 'verify_identity', { first_name: m.first_name, date_of_birth: m.date_of_birth })),
      // every check still runs
      taken: codeOf(await dry(id, 'book_slot', { slot_id: b!.slot_id })),
      forged: codeOf(await dry(id, 'book_slot', { slot_id: `${a!.slot_id.split('.')[0]}.AAAA` })),
      foreign: codeOf(await dry(id, 'cancel_visit', { appointment_id: 'appt_nobody' })),
      tier: codeOf(await dry(email, 'book_slot', { slot_id: a!.slot_id })),
      input: codeOf(await dry(id, 'add_note', { body: '' })),
      team: codeOf(await dry(id, 'hand_off', { team: 'no_such_team', summary: 'x' })),
    };
    const s = slotOf(r, id, a!.slot_id);
    const names = await providerNames(r);
    expect(results).toEqual({
      book: { ok: true, value: { booked: { appointment_id: null, label: slotLabel(s, names[s.provider_id]!, p.preferred_language === 'es' ? 'es' : 'en') }, dry_run: true } },
      reschedule: { ok: true, value: { booked: { appointment_id: visit!.id, label: slotLabel(s, names[s.provider_id]!, p.preferred_language === 'es' ? 'es' : 'en') }, dry_run: true } },
      cancel: 'ok',
      confirm: 'ok',
      waitlist: 'ok',
      records: 'ok',
      note: 'ok',
      label: 'ok',
      priority: 'ok',
      handoff: 'ok',
      register: 'ok',
      text: { ok: true, value: {}, say: ON_FILE_SAY },
      verify: 'ok',
      taken: 'conflict',
      forged: 'invalid',
      foreign: 'not_found',
      tier: 'identity_required',
      input: 'invalid',
      team: 'invalid',
    });
    // Nothing in Dentrix, no message, event, send, label or conversation change.
    expect(await snapshot()).toEqual(before);
    expect(row(r.db, house.id)).toMatchObject({ patient_id: null, identity: 'unverified' });
  });

  it("a dry run's own row is read only in a dry run; with dryRun false it is refused and nothing runs", async () => {
    const cap = captureLogger();
    const r = await rig({ log: cap });
    const { p, id } = verified(r);
    const held = row(r.db, id);
    const snapshot = async () => ({
      head: await head(r),
      conversations: r.db.prepare('SELECT * FROM conversations ORDER BY id').all(),
      messages: r.db.prepare('SELECT * FROM conversation_messages ORDER BY id').all(),
      events: r.db.prepare('SELECT * FROM conversation_events ORDER BY id').all(),
      labels: r.db.prepare('SELECT * FROM conversation_labels').all(),
      sendLog: r.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get(),
      sms: r.sms.length,
    });
    const before = await snapshot();
    const callsBefore = r.calls.length;
    const linesBefore = cap.lines().length;

    // A real run acts on the stored row only: a row from the caller is refused before the tier, the input or Dentrix.
    const real = (name: string, input: unknown) => run(r, id, name, input, { dryRun: false, conversation: held });
    expect(codeOf(await real('find_slots', { type: 'prophy' }))).toBe('invalid');
    expect(codeOf(await real('add_note', { body: 'Prefers mornings' }))).toBe('invalid');
    expect(r.calls.slice(callsBefore)).toEqual([]);
    expect(cap.lines().slice(linesBefore).map((l) => [l.msg, l.action, l.outcome])).toEqual([
      ['action', 'find_slots', 'invalid'],
      ['action', 'add_note', 'invalid'],
    ]);
    expect(await snapshot()).toEqual(before);

    // A dry run on a row nobody saved (FD-34's Playground: the negative session id) answers as on the saved row.
    const twin: ConversationRow = { ...held, id: -1 };
    const dry = (conversation: ConversationRow | null, name: string, input: unknown) =>
      run(r, conversation?.id ?? id, name, input, { dryRun: true, ...(conversation ? { conversation } : {}) });
    const savedOffers = valueOf<{ options: Offer[] }>(await dry(null, 'find_slots', { type: 'prophy' })).options;
    const twinOffers = valueOf<{ options: Offer[] }>(await dry(twin, 'find_slots', { type: 'prophy' })).options;
    expect(savedOffers.length).toBeGreaterThan(0);
    expect(twinOffers.map((o) => o.label)).toEqual(savedOffers.map((o) => o.label));
    const savedBook = answer(await dry(null, 'book_slot', { slot_id: savedOffers[0]!.slot_id }));
    expect(codeOf(savedBook)).toBe('ok');
    expect(answer(await dry(twin, 'book_slot', { slot_id: twinOffers[0]!.slot_id }))).toEqual(savedBook);
    const claim = { first_name: p.first_name, date_of_birth: p.date_of_birth };
    const savedCheck = answer(await dry(null, 'verify_identity', claim));
    expect(savedCheck).toEqual({ ok: true, value: { verified: true } });
    expect(answer(await dry(twin, 'verify_identity', claim))).toEqual(savedCheck);
    expect(await snapshot()).toEqual(before);
  });

  it('errors reach the model as fixed codes and hints, and logs carry no arguments', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    const { id } = verified(r);
    const house = householdThread(r);
    const email = inbound(r.db, 'email', 'visitor.four@example.com');
    identify(r.deps, email);

    const results: ActionResult[] = [];
    const go = async (conv: number, name: string, input: unknown) => {
      const res = await run(r, conv, name, input);
      results.push(answer(res));
      return res;
    };
    // Input that fails its schema: invalid, naming the fields and never echoing them.
    const bad = await go(house.id, 'verify_identity', { first_name: 'Marisol', date_of_birth: '1990-13-45' });
    expect(codeOf(bad)).toBe('invalid');
    expect(bad.ok ? '' : bad.hint).toContain('date_of_birth');
    expect(bad.ok ? '' : bad.hint).not.toContain('Marisol');
    expect(bad.ok ? '' : bad.hint).not.toContain('1990');
    // The model never passes a patient: an extra field is refused, and its name is not repeated back.
    const smuggled = await go(id, 'get_patient_overview', { patient_id: 'pat_0001' });
    expect(codeOf(smuggled)).toBe('invalid');
    expect(smuggled.ok ? '' : smuggled.hint).not.toContain('pat_0001');
    expect(codeOf(await go(id, 'drop_tables', {}))).toBe('invalid');
    expect(codeOf(await go(id, 'toString', {}))).toBe('invalid');
    expect(codeOf(await go(id, 'add_note', 'not an object'))).toBe('invalid');
    expect(codeOf(await go(id, 'book_slot', { slot_id: 'bm90.YXNsb3Q' }))).toBe('invalid');
    expect(codeOf(await go(email, 'get_patient_overview', {}))).toBe('identity_required');
    expect(codeOf(await go(house.id, 'get_patient_overview', {}))).toBe('needs_dob');
    expect(codeOf(await go(email, 'register_new_patient', { first_name: 'Ana', last_name: 'Lund', date_of_birth: '1990-01-01' }))).toBe('not_allowed');

    // Each connector code maps to one action code.
    const mapping: [ConnectorErrorCode, ActionErrorCode][] = [
      ['unavailable', 'unavailable'],
      ['timeout', 'unavailable'],
      ['blocked', 'unavailable'],
      ['bad_output', 'unavailable'],
      ['not_found', 'not_found'],
      ['invalid_args', 'invalid'],
      ['conflict', 'conflict'],
      ['not_allowed', 'not_allowed'],
    ];
    for (const [code, want] of mapping) {
      r.deps.connectors = failing(code);
      expect(codeOf(await go(id, 'check_insurance_participation', { carrier: 'Delta Dental' })), code).toBe(want);
      expect(codeOf(await go(id, 'get_patient_overview', {})), code).toBe(want);
    }
    // No connector at all: unavailable.
    r.deps.connectors = { forRole: () => null, status: () => [], reload: () => {}, close: async () => {} };
    expect(codeOf(await go(id, 'find_slots', { type: 'prophy' }))).toBe('unavailable');
    expect(codeOf(await go(id, 'get_patient_overview', {}))).toBe('unavailable');
    r.deps.connectors = recording(r.real, r.calls);

    // Every failure carries its code's one fixed hint (invalid adds the field names after it).
    const failures = results.filter((x): x is Extract<ActionResult, { ok: false }> => !x.ok);
    expect(failures.length).toBeGreaterThan(20);
    for (const f of failures) {
      if (f.error === 'invalid') expect(f.hint.startsWith(HINTS.invalid)).toBe(true);
      else expect(f.hint).toBe(HINTS[f.error]);
      expect(Object.keys(f).sort()).toEqual(['error', 'hint', 'ok']);
    }
    for (const hint of Object.values(HINTS)) expect(hint.length).toBeGreaterThan(20);

    // The log: one line per call with the action name, the outcome code and milliseconds; never an argument.
    const lines = log.lines().filter((l) => l.msg === 'action');
    expect(lines.length).toBeGreaterThanOrEqual(results.length);
    for (const l of lines) {
      const { level: _l, time: _t, pid: _p, hostname: _h, msg: _m, ...rest } = l;
      expect(Object.keys(rest).sort()).toEqual(['action', 'ms', 'outcome']);
    }
    expect(lines.map((l) => l.outcome)).toContain('invalid');
    const text = log.text();
    for (const secret of ['Marisol', '1990-13-45', 'pat_0001', 'Lund', 'YXNsb3Q', r.mocks.token('dentrix')]) expect(text).not.toContain(secret);
  });

  it('trace arguments are masked', async () => {
    const r = await rig();
    const house = householdThread(r);
    const unknown = inbound(r.db, 'sms', '+16025550187');
    const email = inbound(r.db, 'email', 'visitor.five@example.com');
    const { id } = verified(r);
    for (const conv of [unknown, email]) identify(r.deps, conv);

    const verify = await run(r, house.id, 'verify_identity', { first_name: 'Marisol', last_name: 'Quintero', date_of_birth: '1984-02-29' });
    expect(verify.trace).toMatchObject({ name: 'verify_identity', dry_run: false, args: { first_name: 'M…', last_name: 'Q…', date_of_birth: '••••-••-••' } });
    expect(verify.trace.result).toEqual(answer(verify));
    expect(typeof verify.trace.ms).toBe('number');
    const reg = await run(r, unknown, 'register_new_patient', { first_name: 'Ana', last_name: 'Lund', date_of_birth: '1990-01-01', email: 'ana.lund@example.com' }, { dryRun: true });
    expect(reg.trace).toMatchObject({ dry_run: true, args: { first_name: 'A…', last_name: 'L…', date_of_birth: '••••-••-••', email: 'a…@example.com' } });
    const text = await run(r, email, 'text_number_on_file', { phone: '6025550142' }, { dryRun: true });
    expect(text.trace.args).toEqual({ phone: '0142' });
    const note = await run(r, id, 'add_note', { body: 'Prefers mornings' }, { dryRun: true });
    expect(note.trace.args).toEqual({ body: 16 });
    const cancel = await run(r, id, 'cancel_visit', { appointment_id: 'appt_nobody', reason: 'Car trouble' }, { dryRun: true });
    expect(cancel.trace.args).toEqual({ appointment_id: 'appt_nobody', reason: 11 });
    const records = await run(r, id, 'create_records_request', { what: 'records', send_to: 'Penhallow Family Dental' }, { dryRun: true });
    expect(records.trace.args).toEqual({ what: 'records', send_to: 23 });
    const handoff = await run(r, id, 'hand_off', { team: 'billing', summary: 'Asked about a payment plan', priority: 'high' }, { dryRun: true });
    expect(handoff.trace.args).toEqual({ team: 'billing', summary: 26, priority: 'high' });
    // Input that failed its schema is masked the same way; a field the action does not have is not named at all.
    const invalid = await run(r, house.id, 'verify_identity', { first_name: 'Marisol', date_of_birth: 'Feb 29', nickname: 'Mari' });
    expect(invalid.trace.args).toEqual({ first_name: 'M…', date_of_birth: '••••-••-••', '(other keys)': 1 });
    const all = JSON.stringify([verify, reg, text, note, cancel, records, handoff, invalid].map((x) => x.trace.args));
    for (const hidden of ['Marisol', 'Quintero', '1984', 'ana.lund', '6025550142', 'Prefers', 'Car trouble', 'Penhallow', 'payment', 'Mari"']) expect(all).not.toContain(hidden);
  });

  it("trace arguments mask keys outside the action's schema and kept values that do not parse", async () => {
    const r = await rig();
    const { id } = verified(r);
    const email = inbound(r.db, 'email', 'visitor.six@example.com');
    identify(r.deps, email);
    const args = (res: { trace: { args: unknown } }) => res.trace.args;

    // The review's probe: a name and date of birth in a kept field, in a key the model made up, and in another
    // action's field.
    const probe = await run(r, id, 'find_slots', { type: 'prophy', from: 'Brisa Tolland 1977-08-21', 'dob 1977-08-21': true, carrier: 'Brisa Tolland' });
    expect(codeOf(probe)).toBe('invalid');
    expect(args(probe)).toEqual({ type: 'prophy', from: 24, '(other keys)': 2 });
    // Kept fields whose values fail their schema: text as its length, a structure as its kind.
    const shaped = await run(r, id, 'find_slots', { type: 'Brisa', prefer: { days: ['Brisa Tolland'] }, exclude_slot_ids: 'Brisa Tolland' });
    expect(args(shaped)).toEqual({ type: 5, prefer: 'object', exclude_slot_ids: 13 });
    // A number where text belongs is its kind, not its digits.
    const digits = await run(r, email, 'text_number_on_file', { phone: 6025550142 });
    expect(args(digits)).toEqual({ phone: 'number' });
    // Values that parse are kept as they are.
    const fine = await run(r, id, 'find_slots', { type: 'prophy', from: TODAY, prefer: { days: ['mon'] } });
    expect(args(fine)).toEqual({ type: 'prophy', from: TODAY, prefer: { days: ['mon'] } });

    const all = JSON.stringify([probe, shaped, digits].map(args));
    for (const hidden of ['Brisa', 'Tolland', '1977', 'dob', '6025550142']) expect(all, hidden).not.toContain(hidden);
  });

  it('an unknown action name never reaches the log or the trace', async () => {
    const log = captureLogger();
    const { deps, tmp } = makeDeps({ log: log.log });
    cleanups.push(() => tmp.cleanup());
    const id = inbound(tmp.db, 'sms', '+16025550293');
    const names = ['drop_tables', 'tell_brisa_tolland_1977_08_21'];
    for (const name of names) {
      const res = await runAction(deps, id, name, { note: 'Brisa' }, { actor: ASSISTANT, dryRun: false });
      expect(codeOf(res)).toBe('invalid');
      expect(res.trace.name).toBe('unknown');
    }
    expect(log.lines().filter((l) => l.msg === 'action').map((l) => l.action)).toEqual(['unknown', 'unknown']);
    for (const hidden of [...names, 'brisa']) expect(log.text().toLowerCase(), hidden).not.toContain(hidden);
  });

  it('an action error whose message carries patient text logs only the error class', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    const { id } = verified(r);
    const said = 'Brisa Tolland 1977-08-21 +16025550293';
    const quiet = (l: Record<string, unknown>) => {
      const { level: _l, time: _t, pid: _p, hostname: _h, msg, ...rest } = l;
      return [msg, rest];
    };

    // run.ts: an action that throws, with patient text in the message, answers a fixed code.
    r.deps.connectors = throwing(new TypeError(`lookup failed for ${said}`));
    expect(codeOf(await run(r, id, 'check_insurance_participation', { carrier: 'Delta Dental' }))).toBe('unavailable');
    r.deps.connectors = recording(r.real, r.calls);
    // builtin.ts: text_number_on_file for a number on file, whose send throws the same way, answers its one sentence.
    const p = singles(r.db)[2]!;
    const email = inbound(r.db, 'email', 'visitor.seven@example.com');
    identify(r.deps, email);
    const inner = r.deps.channels;
    r.deps.channels = {
      forChannel: () => {
        throw new RangeError(`no sender for ${said}`);
      },
      reload: () => inner.reload(),
      webhookSecret: (c) => inner.webhookSecret(c),
    };
    expect(answer(await run(r, email, 'text_number_on_file', { phone: p.phone }))).toEqual({ ok: true, value: {}, say: ON_FILE_SAY });

    const failed = log.lines().filter((l) => l.msg === 'action failed' || l.msg === 'action send failed');
    expect(failed.map(quiet)).toEqual([
      ['action failed', { action: 'check_insurance_participation', err_class: 'TypeError' }],
      ['action send failed', { action: 'text_number_on_file', err_class: 'RangeError' }],
    ]);
    for (const hidden of ['Brisa', 'Tolland', '1977-08-21', '6025550293', 'lookup failed', 'no sender']) expect(log.text(), hidden).not.toContain(hidden);
  });

  it("a booking whose time the patient's own visit of another type holds is refused before Dentrix", async () => {
    const r = await rig();
    const { p, id } = verified(r);
    const [a] = await offers(r, id);
    const s = slotOf(r, id, a!.slot_id);
    // The front desk booked this patient a consult at exactly the offered time: the time is gone, and a visit of
    // another type there is not this booking's retry.
    await must(r.writer, 'book_appointment', {
      patient_id: p.id,
      provider_id: s.provider_id,
      operatory_id: s.operatory_id,
      date: s.date,
      start: s.start,
      end: s.end,
      type: 'consult',
      booked_by: 'staff',
      idempotency_key: 'fd29-test-taken-0003',
    });
    const before = r.calls.length;
    const res = await run(r, id, 'book_slot', { slot_id: a!.slot_id });
    expect(codeOf(res)).toBe('conflict');
    expect(r.calls.slice(before)).not.toContain('book_appointment');
    expect(liveAt(r, p.id, s).map((x) => x.type)).toEqual(['consult']);
  });

  it('hand_off and a confirmed booking each write one event of ids and keys, with via; dry-run writes none', async () => {
    const r = await rig();
    const { id, visit } = verified(r, { withVisit: true });
    const typed = (type: string) => listEvents(r.db, id).filter((e) => e.type === type);

    expect(codeOf(await run(r, id, 'hand_off', { team: 'billing', summary: 'Asked about a payment plan', priority: 'high' }, { via: 'card:money' }))).toBe('ok');
    expect(typed('handoff').map((e) => [e.actor_kind, e.detail])).toEqual([['assistant', { team: 'billing', via: 'card:money' }]]);
    // The hand-off itself: the team, the priority and the summary as a private note.
    const after = row(r.db, id);
    expect(after.priority).toBe('high');
    expect(r.db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(after.team_id)).toBe('billing');
    expect(listMessages(r.db, id).filter((m) => m.kind === 'note').map((m) => m.body)).toEqual(['Asked about a payment plan']);
    // A via that is not a key is dropped to null; dry-run writes no event.
    expect(codeOf(await run(r, id, 'hand_off', { team: 'front_office', summary: 'Second' }, { via: 'Not a key!' }))).toBe('ok');
    expect(codeOf(await run(r, id, 'hand_off', { team: 'front_office', summary: 'Third' }, { via: 'scheduling', dryRun: true }))).toBe('ok');
    expect(typed('handoff').map((e) => e.detail)).toEqual([
      { team: 'billing', via: 'card:money' },
      { team: 'front_office', via: null },
    ]);

    const [a] = await offers(r, id);
    expect(codeOf(await run(r, id, 'book_slot', { slot_id: a!.slot_id }, { via: 'scheduling', dryRun: true }))).toBe('ok');
    expect(typed('visit_booked')).toEqual([]);
    const booked = valueOf<{ booked: { appointment_id: string } }>(await run(r, id, 'book_slot', { slot_id: a!.slot_id }, { via: 'scheduling' })).booked.appointment_id;
    // A retry of the same booking writes no second event.
    await run(r, id, 'book_slot', { slot_id: a!.slot_id }, { via: 'scheduling' });
    const [move] = await offers(r, id, visit!.type);
    expect(codeOf(await run(r, id, 'reschedule_visit', { appointment_id: visit!.id, slot_id: move!.slot_id }, { via: 'wf:recall' }))).toBe('ok');
    expect(typed('visit_booked').map((e) => [e.actor_kind, e.detail])).toEqual([
      ['assistant', { appointment_id: booked, rescheduled: false, via: 'scheduling' }],
      ['assistant', { appointment_id: visit!.id, rescheduled: true, via: 'wf:recall' }],
    ]);
  });
});

/** A registry whose pms client throws this error on every call. */
function throwing(err: Error): ConnectorRegistry {
  const client: RoleClient<'pms'> = {
    call: async () => {
      throw err;
    },
    listServerTools: async () => [],
  };
  return {
    forRole: <R extends ConnectorRole>(role: R) => (role === 'pms' ? (client as unknown as RoleClient<R>) : null),
    status: () => [],
    reload: () => {},
    close: async () => {},
  };
}

/** A registry whose pms client answers every call with one connector error code. */
function failing(code: ConnectorErrorCode): ConnectorRegistry {
  const client: RoleClient<'pms'> = {
    call: async () => ({ ok: false, code }),
    listServerTools: async () => [],
  };
  return {
    forRole: <R extends ConnectorRole>(role: R) => (role === 'pms' ? (client as unknown as RoleClient<R>) : null),
    status: () => [],
    reload: () => {},
    close: async () => {},
  };
}
