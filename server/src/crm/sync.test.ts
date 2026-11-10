import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, testEnv, type CapturedLog, type TestDeps } from '../../test/helpers.js';
import type { ConnectorResult, RoleClient } from '../connectors/client.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import type { ConnectorRole, ToolInput, ToolName, ToolOutput } from '../connectors/roles.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { Db } from '../db/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, Balance, Patient, PmsChange, Provider, TreatmentPlan } from '../integrations/contracts/pms.js';
import { setDemoOffsetMs } from '../lib/clock.js';
import { addDays } from '../lib/time.js';
import type { MockContext, MockModule } from '../mocks/app.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { WRITE_TOOLS } from '../mocks/dentrix/write.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { MockToolError, mountMcpServer } from '../mocks/mcp.js';
import { getCrmPatient, getSyncStatus, listCrmAppointments } from './read.js';
import { crmLock } from './store.js';
import { refreshPatient, runFullSync, runIncrementalSync } from './sync.js';

const TODAY = '2026-11-10'; // a Tuesday
const TOMORROW = addDays(TODAY, 1); // a Wednesday: both providers work
const ZERO = { patients: 0, appointments: 0, plans: 0, balances: 0, removed: 0 };

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

interface Call {
  tool: string;
  args: unknown;
  ok: boolean;
  value: unknown;
}

/** The real registry, with every call the sync makes written down (tool, arguments, what came back). */
function recording(real: ConnectorRegistry, calls: Call[]): ConnectorRegistry {
  return {
    forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
      const client = real.forRole(role);
      if (!client) return null;
      const wrapped: RoleClient<R> = {
        async call(tool, args, signal) {
          const result = await client.call(tool, args, signal);
          calls.push({ tool, args, ok: result.ok, value: result.ok ? result.value : result.code });
          return result;
        },
        listServerTools: (signal) => client.listServerTools(signal),
      };
      return wrapped;
    },
    status: () => real.status(),
    reload: () => real.reload(),
    close: () => real.close(),
  };
}

interface Rig {
  mocks: RunningMocks;
  deps: TestDeps;
  db: Db;
  file: string;
  /** calls the sync made */
  calls: Call[];
  /** the test's own client, for Dentrix writes: its calls are not recorded */
  writer: RoleClient<'pms'>;
}

/** The app's deps over a real database file, its pms connector seeded at the in-process mock Dentrix. */
async function rig(opts: { modules?: readonly MockModule[]; log?: CapturedLog; seedConnector?: boolean } = {}): Promise<Rig> {
  // Ten in the morning in Phoenix: tomorrow's chair time is all ahead.
  cleanups.push(freezeClock(`${TODAY}T10:00:00-07:00`));
  const mocks = await startMocks({ modules: opts.modules ?? [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const { deps, tmp } = makeDeps({ env, ...(opts.log ? { log: opts.log.log } : {}) });
  const real = deps.connectors;
  cleanups.push(async () => {
    await real.close();
    tmp.cleanup();
  });
  if (opts.seedConnector !== false) seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const calls: Call[] = [];
  deps.connectors = recording(real, calls);
  const writer = real.forRole('pms');
  return { mocks, deps, db: tmp.db, file: tmp.file, calls, writer: writer ?? (null as unknown as RoleClient<'pms'>) };
}

async function must<N extends ToolName<'pms'>>(pms: RoleClient<'pms'>, tool: N, args: ToolInput<'pms', N>): Promise<ToolOutput<'pms', N>> {
  const result: ConnectorResult<ToolOutput<'pms', N>> = await pms.call(tool, args);
  if (!result.ok) throw new Error(`${tool} failed: ${result.code}`);
  return result.value;
}

const head = async (pms: RoleClient<'pms'>): Promise<number> => (await must(pms, 'list_changes', { since: 0, limit: 1 })).last_seq;

let keys = 0;
const key = (): string => `crm-sync-test-${String(++keys).padStart(5, '0')}`;
const plus = (t: string, minutes: number): string => {
  const m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + minutes;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** An hour of free hygiene chair time tomorrow. */
async function freeHour(pms: RoleClient<'pms'>) {
  const { free } = await must(pms, 'get_availability', { from: TOMORROW, to: TOMORROW, block_kinds: ['hygiene'], min_minutes: 60 });
  const slot = free[0];
  if (!slot) throw new Error('no free hour tomorrow');
  return slot;
}

const countRows = (db: Db, table: string): number => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const newestFirst = (a: Appointment, b: Appointment): number =>
  b.date.localeCompare(a.date) || b.start.localeCompare(a.start) || b.id.localeCompare(a.id);

function dataset(mocks: RunningMocks) {
  return {
    patients: mocks.store.list<Patient>('patient'),
    appointments: mocks.store.list<Appointment>('appointment'),
    plans: mocks.store.list<TreatmentPlan>('treatment_plan'),
    balances: mocks.store.list<Balance>('balance'),
    providers: mocks.store.list<Provider>('provider'),
  };
}

const postAdmin = (mocks: RunningMocks, path: string, body?: unknown) =>
  fetch(`${mocks.url}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${mocks.adminToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('the CRM sync from Dentrix', () => {
  it('a full sync mirrors every patient, visit, plan, balance and provider', async () => {
    const r = await rig();
    const result = await runFullSync(r.deps);
    const ds = dataset(r.mocks);
    expect(result).toEqual({
      kind: 'full',
      ok: true,
      error_class: null,
      counts: { patients: ds.patients.length, appointments: ds.appointments.length, plans: ds.plans.length, balances: ds.balances.length, removed: 0 },
      last_seq: await head(r.writer),
    });
    expect(ds.patients.length).toBeGreaterThan(100);
    expect(countRows(r.db, 'crm_patients')).toBe(ds.patients.length);
    expect(countRows(r.db, 'crm_appointments')).toBe(ds.appointments.length);
    expect(countRows(r.db, 'crm_treatment_plans')).toBe(ds.plans.length);
    expect(countRows(r.db, 'crm_balances')).toBe(ds.balances.length);
    expect(countRows(r.db, 'crm_providers')).toBe(ds.providers.length);

    // One patient with insurance and open treatment: every field as get_patient tells it.
    const proposed = (patientId: string) =>
      ds.plans.filter((p) => p.patient_id === patientId && p.status === 'open').flatMap((p) => p.items.filter((i) => i.status === 'proposed'));
    const sample = ds.patients.find((p) => p.insurance && p.phone && p.email && proposed(p.id).length > 0) ?? ds.patients[0]!;
    const { patient } = await must(r.writer, 'get_patient', { patient_id: sample.id });
    expect(getCrmPatient(r.db, sample.id)).toEqual({
      id: patient.id,
      first_name: patient.first_name,
      last_name: patient.last_name,
      date_of_birth: patient.date_of_birth,
      phone: patient.phone,
      email: patient.email,
      household_id: patient.household_id,
      preferred_channel: patient.preferred_channel,
      preferred_language: patient.preferred_language,
      contact_sms: patient.contact_prefs.sms,
      contact_email: patient.contact_prefs.email,
      contact_phone: patient.contact_prefs.phone,
      insurance_carrier: patient.insurance?.carrier ?? null,
      insurance_plan_type: patient.insurance?.plan_type ?? null,
      insurance_member_last4: patient.insurance?.member_id_last4 ?? null,
      recall_type: patient.recall_type,
      recall_due: patient.recall_due,
      last_visit: patient.last_visit,
      medical_alert: patient.medical_alert,
      status: patient.status,
      pms_created_at: patient.created_at,
      pms_updated_at: patient.updated_at,
      open_treatment_count: proposed(sample.id).length,
      open_treatment_cents: proposed(sample.id).reduce((sum, i) => sum + i.fee_cents, 0),
      synced_at: expect.any(String),
    });
    expect(getSyncStatus(r.db)).toMatchObject({
      last_seq: result.last_seq,
      full_synced_at: expect.any(String),
      last_run_kind: 'full',
      last_error_class: null,
      last_counts: result.counts,
      running: false,
    });
  });

  it("a patient's visit history is complete", async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const all = r.mocks.store.list<Appointment>('appointment');
    // The patient whose history shows the most kinds of outcome, then the longest one.
    const byPatient = new Map<string, Appointment[]>();
    for (const a of all) byPatient.set(a.patient_id, [...(byPatient.get(a.patient_id) ?? []), a]);
    const kinds = (list: Appointment[]) => new Set(list.map((a) => a.status)).size;
    const [patientId, theirs] = [...byPatient].sort(([, a], [, b]) => kinds(b) - kinds(a) || b.length - a.length)[0]!;

    const mirrored = listCrmAppointments(r.db, patientId);
    expect(mirrored).toEqual(
      [...theirs].sort(newestFirst).map((a) => ({
        id: a.id,
        patient_id: a.patient_id,
        provider_id: a.provider_id,
        date: a.date,
        start: a.start,
        end: a.end,
        type: a.type,
        procedures: a.procedures,
        status: a.status,
        booked_by: a.booked_by,
        pms_updated_at: a.updated_at,
        synced_at: expect.any(String),
      })),
    );
    expect(kinds(theirs)).toBeGreaterThanOrEqual(3);
    // Three years back, every status.
    expect(r.db.prepare('SELECT DISTINCT status FROM crm_appointments ORDER BY status').pluck().all()).toEqual([
      'cancelled',
      'completed',
      'confirmed',
      'no_show',
      'scheduled',
    ]);
    expect(r.db.prepare('SELECT MIN(date) FROM crm_appointments').pluck().get()).toBe([...all].sort((a, b) => a.date.localeCompare(b.date))[0]!.date);
    expect((r.db.prepare('SELECT MIN(date) FROM crm_appointments').pluck().get() as string) <= addDays(TODAY, -1000)).toBe(true);
  });

  it('an incremental sync applies Dentrix writes', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const ds = dataset(r.mocks);
    const active = ds.patients.filter((p) => p.status === 'active');
    const slot = await freeHour(r.writer);
    const { appointment: booked } = await must(r.writer, 'book_appointment', {
      idempotency_key: key(),
      patient_id: active[0]!.id,
      provider_id: slot.provider_id,
      operatory_id: slot.operatory_id,
      date: slot.date,
      start: slot.start,
      end: plus(slot.start, 30),
      type: 'prophy',
      booked_by: 'staff',
    });
    const upcoming = ds.appointments
      .filter((a) => a.date > TOMORROW && (a.status === 'scheduled' || a.status === 'confirmed'))
      .filter((a) => active.some((p) => p.id === a.patient_id));
    const [moving, cancelling] = [upcoming[0]!, upcoming[1]!];
    const { appointment: moved } = await must(r.writer, 'reschedule_appointment', {
      idempotency_key: key(),
      appointment_id: moving.id,
      provider_id: slot.provider_id,
      operatory_id: slot.operatory_id,
      date: slot.date,
      start: plus(slot.start, 30),
      end: plus(slot.start, 60),
    });
    await must(r.writer, 'cancel_appointment', { idempotency_key: key(), appointment_id: cancelling.id, reason: 'patient' });
    const changed = active[1]!;
    await must(r.writer, 'update_patient', { idempotency_key: key(), patient_id: changed.id, changes: { email: 'new.inbox.crm@example.com' } });

    const result = await runIncrementalSync(r.deps);
    expect(result).toMatchObject({ kind: 'incremental', ok: true, error_class: null });
    expect(result.counts.appointments).toBeGreaterThanOrEqual(3);
    expect(result.counts.patients).toBeGreaterThanOrEqual(1);
    const at = await head(r.writer);
    expect(result.last_seq).toBe(at);
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: at, last_run_kind: 'incremental', last_error_class: null });

    const visit = (patientId: string, id: string) => listCrmAppointments(r.db, patientId).find((a) => a.id === id);
    expect(visit(booked.patient_id, booked.id)).toMatchObject({ status: 'scheduled', date: slot.date, start: slot.start, end: plus(slot.start, 30), booked_by: 'staff' });
    expect(visit(moving.patient_id, moving.id)).toMatchObject({ status: 'scheduled', date: moved.date, start: moved.start, provider_id: slot.provider_id });
    expect(visit(cancelling.patient_id, cancelling.id)).toMatchObject({ status: 'cancelled' });
    expect(getCrmPatient(r.db, changed.id)).toMatchObject({ email: 'new.inbox.crm@example.com' });
  });

  it('paging over more than 500 changes skips and repeats nothing', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const before = await head(r.writer);
    // 1201 visits changed in Dentrix: three pages of 500, 500 and 201.
    const stamp = '2026-11-10T17:30:00.000Z';
    const changing = r.mocks.store.list<Appointment>('appointment').slice(0, 1201);
    expect(changing).toHaveLength(1201);
    for (const a of changing) r.mocks.store.put('appointment', a.id, { ...a, booked_by: 'online', updated_at: stamp });
    const after = await head(r.writer);
    r.calls.length = 0;

    const result = await runIncrementalSync(r.deps);
    expect(result).toMatchObject({ ok: true, last_seq: after, counts: { appointments: 1201, patients: 0 } });
    const pages = r.calls.filter((c) => c.tool === 'list_changes');
    expect(pages.map((c) => (c.args as { since: number }).since)).toEqual([before, before + 500, before + 1000, after]);
    const listed = pages.flatMap((c) => (c.value as { changes: PmsChange[] }).changes.map((ch) => ch.seq));
    expect(listed).toEqual(Array.from({ length: 1201 }, (_, i) => before + 1 + i));
    expect(r.db.prepare("SELECT COUNT(*) FROM crm_appointments WHERE booked_by = 'online' AND pms_updated_at = ?").pluck().get(stamp)).toBe(1201);
    expect(getSyncStatus(r.db).last_seq).toBe(after);
  });

  it('a failed page writes nothing and keeps the cursor', async () => {
    const failing = { on: false };
    const flakyDentrix: MockModule = {
      ...dentrixModule,
      register(app, ctx) {
        if (ctx.store.get('practice', 'practice') === null) dentrixModule.seed?.(ctx);
        const tools = READ_TOOLS.map((t) =>
          t.name === 'get_appointments'
            ? {
                ...t,
                handler: (args: unknown, c: typeof ctx) => {
                  if (failing.on) throw new MockToolError('unavailable', 'down for the test');
                  return t.handler(args, c);
                },
              }
            : t,
        );
        mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools: [...tools, ...WRITE_TOOLS] });
      },
    };
    const r = await rig({ modules: [flakyDentrix] });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const cursor = getSyncStatus(r.db).last_seq;
    expect(cursor).not.toBeNull();
    // One page: a patient change (fetched fine), then a visit change (its fetch fails).
    const stamp = '2026-11-10T17:31:00.000Z';
    const patient = r.mocks.store.list<Patient>('patient')[0]!;
    r.mocks.store.put('patient', patient.id, { ...patient, email: 'moved.mailbox.crm@example.com', updated_at: stamp });
    const visit = r.mocks.store.list<Appointment>('appointment')[0]!;
    r.mocks.store.put('appointment', visit.id, { ...visit, booked_by: 'online', updated_at: stamp });
    failing.on = true;

    const failed = await runIncrementalSync(r.deps);
    expect(failed).toMatchObject({ kind: 'incremental', ok: false, error_class: 'unavailable' });
    expect(getCrmPatient(r.db, patient.id)?.email).toBe(patient.email);
    expect(listCrmAppointments(r.db, visit.patient_id).find((a) => a.id === visit.id)?.pms_updated_at).toBe(visit.updated_at);
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: cursor, last_run_kind: 'incremental', last_error_class: 'unavailable' });

    failing.on = false;
    const retried = await runIncrementalSync(r.deps);
    expect(retried).toMatchObject({ ok: true, error_class: null, last_seq: await head(r.writer) });
    expect(getCrmPatient(r.db, patient.id)?.email).toBe('moved.mailbox.crm@example.com');
    expect(listCrmAppointments(r.db, visit.patient_id).find((a) => a.id === visit.id)?.pms_updated_at).toBe(stamp);
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: await head(r.writer), last_error_class: null });
  });

  it('a full sync drops what Dentrix no longer lists', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    // Invented person, registered and booked through Dentrix's own tools.
    const { patient: added } = await must(r.writer, 'register_new_patient', {
      idempotency_key: key(),
      first_name: 'Quillon',
      last_name: 'Varnetty',
      date_of_birth: '1979-03-14',
      phone: '+16025550177',
      email: 'quillon.varnetty@example.com',
    });
    const slot = await freeHour(r.writer);
    await must(r.writer, 'book_appointment', {
      idempotency_key: key(),
      patient_id: added.id,
      provider_id: slot.provider_id,
      operatory_id: slot.operatory_id,
      date: slot.date,
      start: slot.start,
      end: plus(slot.start, 60),
      type: 'new_patient_exam',
      booked_by: 'assistant',
    });
    expect((await runIncrementalSync(r.deps)).ok).toBe(true);
    expect(getCrmPatient(r.db, added.id)).not.toBeNull();
    expect(listCrmAppointments(r.db, added.id)).toHaveLength(1);

    // A reset logs no deletes: only a full sync can notice the patient is gone.
    expect((await postAdmin(r.mocks, '/admin/reset')).status).toBe(200);
    const full = await runFullSync(r.deps);
    expect(full).toMatchObject({ ok: true, error_class: null });
    expect(full.counts.removed).toBeGreaterThanOrEqual(2);
    expect(getCrmPatient(r.db, added.id)).toBeNull();
    expect(listCrmAppointments(r.db, added.id)).toEqual([]);
    const ds = dataset(r.mocks);
    expect(countRows(r.db, 'crm_patients')).toBe(ds.patients.length);
    expect(countRows(r.db, 'crm_appointments')).toBe(ds.appointments.length);
    expect(countRows(r.db, 'crm_balances')).toBe(ds.balances.length);
  });

  it('refreshing one patient sends at most one request a minute', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const id = r.mocks.store.list<Patient>('patient')[0]!.id;
    r.calls.length = 0;

    const first = await refreshPatient(r.deps, id);
    const second = await refreshPatient(r.deps, id);
    expect(first).toMatchObject({ kind: 'patient', ok: true, error_class: null });
    expect(first.counts.patients).toBe(1);
    expect(second).toEqual(first);
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview']);

    // 59 s of mock time later: still held. 61 s: a second request.
    expect((await postAdmin(r.mocks, '/admin/clock', { offset_ms: 59_000 })).status).toBe(200);
    await refreshPatient(r.deps, id);
    expect(r.calls).toHaveLength(1);
    expect((await postAdmin(r.mocks, '/admin/clock', { offset_ms: 61_000 })).status).toBe(200);
    expect((await refreshPatient(r.deps, id)).ok).toBe(true);
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_patient_overview']);
  });

  it('with no pms connector nothing is written and the result is no_pms', async () => {
    const r = await rig({ seedConnector: false });
    const results = [await runFullSync(r.deps), await runIncrementalSync(r.deps), await refreshPatient(r.deps, 'pat_00001')];
    expect(results).toEqual([
      { kind: 'full', ok: false, error_class: 'no_pms', counts: ZERO, last_seq: null },
      { kind: 'incremental', ok: false, error_class: 'no_pms', counts: ZERO, last_seq: null },
      { kind: 'patient', ok: false, error_class: 'no_pms', counts: ZERO, last_seq: null },
    ]);
    for (const table of ['crm_patients', 'crm_appointments', 'crm_treatment_plans', 'crm_balances', 'crm_providers', 'crm_sync_state']) {
      expect(countRows(r.db, table), table).toBe(0);
    }
    expect(r.calls).toEqual([]);
  });

  it('two runs at once: one runs, the other waits for it', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const cursor = getSyncStatus(r.db).last_seq!;
    const changed = r.mocks.store.list<Patient>('patient').find((p) => p.status === 'active')!;
    await must(r.writer, 'update_patient', { idempotency_key: key(), patient_id: changed.id, changes: { email: 'both.runs.crm@example.com' } });
    const at = await head(r.writer);
    r.calls.length = 0;

    const finished: string[] = [];
    const [a, b] = await Promise.all([
      runIncrementalSync(r.deps).then((x) => (finished.push('first'), x)),
      runIncrementalSync(r.deps).then((x) => (finished.push('second'), x)),
    ]);
    expect(a).toMatchObject({ ok: true, error_class: null, last_seq: at });
    expect(a.counts.patients).toBe(1);
    expect(b).toEqual({ kind: 'incremental', ok: true, error_class: null, counts: ZERO, last_seq: at });
    expect(finished).toEqual(['first', 'second']);
    // The second started from where the first left the cursor: nothing was read twice or written in between.
    expect(r.calls.filter((c) => c.tool === 'list_changes').map((c) => (c.args as { since: number }).since)).toEqual([cursor, at, at]);
    expect(r.calls.filter((c) => c.tool === 'get_patient')).toHaveLength(1);
    expect(getCrmPatient(r.db, changed.id)?.email).toBe('both.runs.crm@example.com');
  });

  it('a visit note written in Dentrix is nowhere in the database file', async () => {
    const r = await rig();
    const active = r.mocks.store.list<Patient>('patient').filter((p) => p.status === 'active');
    const slot = await freeHour(r.writer);
    const book = (patientId: string, start: string, note: string) =>
      must(r.writer, 'book_appointment', {
        idempotency_key: key(),
        patient_id: patientId,
        provider_id: slot.provider_id,
        operatory_id: slot.operatory_id,
        date: slot.date,
        start,
        end: plus(start, 30),
        type: 'prophy',
        booked_by: 'assistant',
        note,
      });
    const fullNote = 'Bring the night guard QZ-marker-7741';
    const { appointment: first } = await book(active[0]!.id, slot.start, fullNote);
    expect((await runFullSync(r.deps)).ok).toBe(true);
    // The same through an incremental sync and a one-patient refresh.
    const laterNote = 'Prefers the left chair QZ-marker-9902';
    const { appointment: second } = await book(active[1]!.id, plus(slot.start, 30), laterNote);
    expect((await runIncrementalSync(r.deps)).ok).toBe(true);
    expect((await refreshPatient(r.deps, active[1]!.id)).ok).toBe(true);

    expect(listCrmAppointments(r.db, first.patient_id).some((a) => a.id === first.id)).toBe(true);
    expect(listCrmAppointments(r.db, second.patient_id).some((a) => a.id === second.id)).toBe(true);
    r.db.pragma('wal_checkpoint(TRUNCATE)');
    const bytes = readFileSync(r.file);
    expect(bytes.includes(Buffer.from('QZ-marker-7741'))).toBe(false);
    expect(bytes.includes(Buffer.from('QZ-marker-9902'))).toBe(false);
  });

  it('sync logs carry ids and counts only', async () => {
    const cap = captureLogger();
    const r = await rig({ log: cap });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const changed = r.mocks.store.list<Patient>('patient').find((p) => p.status === 'active')!;
    await must(r.writer, 'update_patient', { idempotency_key: key(), patient_id: changed.id, changes: { email: 'logged.never.crm@example.com' } });
    expect((await runIncrementalSync(r.deps)).ok).toBe(true);
    expect((await refreshPatient(r.deps, changed.id)).ok).toBe(true);

    const text = cap.text();
    // The runs were logged, by kind and counts.
    const runs = cap.lines().filter((l) => l.msg === 'crm sync');
    expect(runs.map((l) => l.kind)).toEqual(['full', 'incremental', 'patient']);
    expect(runs[2]).toMatchObject({ patient_id: changed.id, ok: true });
    const leaks: string[] = [];
    const people = r.db.prepare('SELECT id, first_name, last_name, phone, email, date_of_birth FROM crm_patients').all() as Record<string, string | null>[];
    expect(people.length).toBeGreaterThan(100);
    for (const p of people) {
      for (const field of ['first_name', 'last_name', 'phone', 'email', 'date_of_birth']) {
        const value = p[field];
        if (value && text.includes(value)) leaks.push(`${p.id}.${field}`);
      }
    }
    expect(leaks).toEqual([]);
  });
});

type Handler = (args: unknown, ctx: MockContext, real: (args: unknown) => unknown) => unknown;

/** Mock Dentrix with some read tools answering as the test says; the sync still reaches it through the real client. */
function dentrixWith(over: Record<string, Handler>): MockModule {
  return {
    ...dentrixModule,
    register(app, ctx) {
      if (ctx.store.get('practice', 'practice') === null) dentrixModule.seed?.(ctx);
      const tools = READ_TOOLS.map((t) => {
        const h = over[t.name];
        return h ? { ...t, handler: (args: unknown, c: MockContext) => h(args, c, (a) => t.handler(a as never, c)) } : t;
      });
      mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools: [...tools, ...WRITE_TOOLS] });
    },
  };
}

const MIRROR = ['crm_patients', 'crm_appointments', 'crm_treatment_plans', 'crm_balances', 'crm_providers'];
/** Every mirrored row, synced_at included: equal snapshots mean nothing was written. */
const mirror = (db: Db) => Object.fromEntries(MIRROR.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()]));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const asked = (r: Rig, tool: string) => r.calls.filter((c) => c.tool === tool);

describe('the CRM sync under limits, removed owners and a misbehaving Dentrix', () => {
  it('a patient list that never ends fails runaway and leaves the mirror as it was', async () => {
    const loop = { on: false, pages: 0 };
    const r = await rig({
      modules: [
        dentrixWith({
          list_patients: (a, _c, real) => {
            if (!loop.on) return real(a);
            loop.pages++;
            // The same three patients and the same cursor, forever.
            const out = real({ ...(a as object), cursor: undefined }) as { patients: Patient[] };
            return { patients: out.patients.slice(0, 3), next_cursor: 'again' };
          },
        }),
      ],
    });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const before = mirror(r.db);
    const state = getSyncStatus(r.db);
    loop.on = true;

    const result = await runFullSync(r.deps, undefined, { listPages: 5 });
    expect(result).toMatchObject({ kind: 'full', ok: false, error_class: 'runaway' });
    expect(loop.pages).toBe(5);
    expect(mirror(r.db)).toEqual(before);
    // Only the failure reaches the status: the cursor and the last good full sync stay.
    expect(getSyncStatus(r.db)).toMatchObject({
      last_seq: state.last_seq,
      full_synced_at: state.full_synced_at,
      last_ok_at: state.last_ok_at,
      last_counts: state.last_counts,
      last_run_kind: 'full',
      last_error_class: 'runaway',
    });
  }, 60_000);

  it('a change log that never ends fails runaway, keeps the pages it committed and says so in the status', async () => {
    const log = { mode: 'real' as 'real' | 'stuck' | 'endless', pages: 0 };
    const r = await rig({
      modules: [
        dentrixWith({
          list_changes: (a, _c, real) => {
            const args = a as { since: number; limit: number };
            if (log.mode === 'real' || args.since === 0) return real(a);
            log.pages++;
            const at = '2026-11-10T17:00:00.000Z';
            // stuck: full pages that never move the cursor; endless: full pages that move it and never end.
            const seq = (i: number) => (log.mode === 'stuck' ? args.since : args.since + 1 + i);
            return {
              changes: Array.from({ length: args.limit }, (_, i) => ({ seq: seq(i), kind: 'waitlist', id: `wl_${i}`, op: 'update', at, patient_id: null })),
              last_seq: args.since + 100_000,
            };
          },
        }),
      ],
    });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const start = getSyncStatus(r.db).last_seq!;
    const before = mirror(r.db);

    log.mode = 'stuck';
    const stuck = await runIncrementalSync(r.deps, undefined, { changePages: 4 });
    expect(stuck).toMatchObject({ kind: 'incremental', ok: false, error_class: 'runaway', last_seq: start });
    expect(log.pages).toBe(4);
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: start, last_run_kind: 'incremental', last_error_class: 'runaway' });

    log.mode = 'endless';
    log.pages = 0;
    const endless = await runIncrementalSync(r.deps, undefined, { changePages: 4 });
    // Four pages of 500 were committed; the cursor stays at the last of them.
    expect(endless).toMatchObject({ kind: 'incremental', ok: false, error_class: 'runaway', last_seq: start + 2_000 });
    expect(log.pages).toBe(4);
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: start + 2_000, last_error_class: 'runaway' });
    expect(mirror(r.db)).toEqual(before);
  }, 120_000);

  it('a run past its time limit fails runaway and writes nothing', async () => {
    const slow = { on: false };
    const r = await rig({
      modules: [
        dentrixWith({
          list_patients: async (a, _c, real) => {
            if (slow.on) await sleep(2_000);
            return real(a);
          },
        }),
      ],
    });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const before = mirror(r.db);
    const state = getSyncStatus(r.db);
    slow.on = true;

    const started = performance.now();
    const result = await runFullSync(r.deps, undefined, { runMs: 300 });
    const took = performance.now() - started;
    expect(result).toMatchObject({ kind: 'full', ok: false, error_class: 'runaway' });
    expect(took).toBeLessThan(1_500);
    expect(mirror(r.db)).toEqual(before);
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: state.last_seq, full_synced_at: state.full_synced_at, last_error_class: 'runaway' });
  }, 60_000);

  it('a patient removed from Dentrix is removed with their rows, and the run goes on past the change', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    // A patient with visits, a plan and a balance in the mirror.
    const gone = r.db
      .prepare(
        `SELECT p.id FROM crm_patients p
         WHERE EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id)
           AND EXISTS (SELECT 1 FROM crm_treatment_plans t WHERE t.patient_id = p.id)
           AND EXISTS (SELECT 1 FROM crm_balances b WHERE b.patient_id = p.id)
         ORDER BY p.id LIMIT 1`,
      )
      .pluck()
      .get() as string;
    expect(gone).toBeTruthy();
    const rows = (id: string) => ({
      patient: getCrmPatient(r.db, id),
      visits: listCrmAppointments(r.db, id).length,
      plans: r.db.prepare('SELECT COUNT(*) FROM crm_treatment_plans WHERE patient_id = ?').pluck().get(id),
      balances: r.db.prepare('SELECT COUNT(*) FROM crm_balances WHERE patient_id = ?').pluck().get(id),
    });
    const had = rows(gone);
    r.mocks.store.remove('patient', gone);
    // A later write the same run must still apply.
    const changed = r.mocks.store.list<Patient>('patient').find((p) => p.status === 'active')!;
    await must(r.writer, 'update_patient', { idempotency_key: key(), patient_id: changed.id, changes: { email: 'after.removal.crm@example.com' } });
    const at = await head(r.writer);

    const result = await runIncrementalSync(r.deps);
    expect(result).toMatchObject({ kind: 'incremental', ok: true, error_class: null, last_seq: at });
    expect(asked(r, 'get_patient').find((c) => (c.args as { patient_id: string }).patient_id === gone)).toMatchObject({ ok: false, value: 'not_found' });
    expect(result.counts.removed).toBe(1 + had.visits + Number(had.plans) + Number(had.balances));
    expect(rows(gone)).toEqual({ patient: null, visits: 0, plans: 0, balances: 0 });
    expect(getCrmPatient(r.db, changed.id)?.email).toBe('after.removal.crm@example.com');
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: at, last_error_class: null });
  });

  it("a treatment plan change whose owner is gone removes the owner's rows and moves the cursor past it", async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const plan = r.mocks.store.list<TreatmentPlan>('treatment_plan').find((p) => listCrmAppointments(r.db, p.patient_id).length > 0)!;
    const owner = plan.patient_id;
    const cursor = getSyncStatus(r.db).last_seq!;
    // The plan's change opens a full page of 500; the owner's own removal falls on the next page.
    r.mocks.store.put('treatment_plan', plan.id, plan);
    for (const a of r.mocks.store.list<Appointment>('appointment').filter((x) => x.patient_id !== owner).slice(0, 499)) r.mocks.store.put('appointment', a.id, a);
    r.mocks.store.remove('patient', owner);
    const at = await head(r.writer);
    expect(at).toBe(cursor + 501);
    r.calls.length = 0;

    const result = await runIncrementalSync(r.deps);
    expect(result).toMatchObject({ kind: 'incremental', ok: true, error_class: null, last_seq: at });
    // The first page asked for the owner's plans and heard the owner is gone.
    expect(asked(r, 'list_treatment_plans')).toEqual([{ tool: 'list_treatment_plans', args: { patient_id: owner }, ok: false, value: 'not_found' }]);
    expect(asked(r, 'list_changes').map((c) => (c.args as { since: number }).since)).toEqual([cursor, cursor + 500, at]);
    expect(getCrmPatient(r.db, owner)).toBeNull();
    expect(listCrmAppointments(r.db, owner)).toEqual([]);
    expect(r.db.prepare('SELECT COUNT(*) FROM crm_treatment_plans WHERE patient_id = ?').pluck().get(owner)).toBe(0);
    expect(getSyncStatus(r.db)).toMatchObject({ last_seq: at, last_error_class: null });
  });

  it('a refresh writes only the patient it asked for', async () => {
    type Overview = ToolOutput<'pms', 'get_patient_overview'>;
    const swap = { from: '', to: '', mode: 'patient' as 'patient' | 'plan' | 'visit' | 'upcoming' | 'balance' };
    const r = await rig({
      modules: [
        dentrixWith({
          get_patient_overview: (a, _c, real) => {
            if ((a as { patient_id: string }).patient_id !== swap.from) return real(a);
            const own = real(a) as Overview;
            const theirs = real({ patient_id: swap.to }) as Overview;
            switch (swap.mode) {
              case 'patient': // another patient's chart, with their open plans left out
                return { ...theirs, open_plans: [] };
              case 'plan':
                return { ...own, open_plans: [...own.open_plans, ...theirs.open_plans.map((p) => ({ ...p, items: [] }))] };
              case 'visit':
                return { ...own, recent: [{ ...theirs.recent[0]!, status: 'no_show' }] };
              case 'upcoming': // one of their upcoming visits among this patient's own
                return { ...own, upcoming: [...own.upcoming, { ...theirs.upcoming[0]!, status: 'cancelled' }] };
              case 'balance':
                return { ...own, balance: { ...theirs.balance!, as_of: '2026-01-02' } };
            }
          },
        }),
      ],
    });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    // Another patient with an open plan, a balance, a past visit and one to come; and patients with none of those to ask for.
    const to = r.db
      .prepare(
        `SELECT p.id FROM crm_patients p
         WHERE EXISTS (SELECT 1 FROM crm_treatment_plans t WHERE t.patient_id = p.id AND t.status = 'open')
           AND EXISTS (SELECT 1 FROM crm_balances b WHERE b.patient_id = p.id)
           AND EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date < ? AND a.status <> 'no_show')
           AND EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date > ? AND a.status <> 'cancelled')
         ORDER BY p.id LIMIT 1`,
      )
      .pluck()
      .get(TODAY, TODAY) as string;
    const askable = r.db
      .prepare("SELECT id FROM crm_patients p WHERE NOT EXISTS (SELECT 1 FROM crm_treatment_plans t WHERE t.patient_id = p.id AND t.status = 'open') ORDER BY id LIMIT 5")
      .pluck()
      .all() as string[];
    expect(to).toBeTruthy();
    expect(askable).toHaveLength(5);
    swap.to = to;
    const before = mirror(r.db);

    for (const [i, mode] of (['patient', 'plan', 'visit', 'upcoming', 'balance'] as const).entries()) {
      swap.mode = mode;
      swap.from = askable[i]!;
      r.calls.length = 0;
      const result = await refreshPatient(r.deps, swap.from);
      expect(result, mode).toEqual({ kind: 'patient', ok: false, error_class: 'bad_output', counts: ZERO, last_seq: null });
      expect(mirror(r.db), mode).toEqual(before);
      // Dentrix answered, so the answer is remembered for the minute like any other.
      expect(await refreshPatient(r.deps, swap.from)).toEqual(result);
      expect(r.calls.map((c) => c.tool), mode).toEqual(['get_patient_overview']);
    }
  });

  it('a refresh stamped in the future, after the demo clock moved back, does not hold the next one', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const id = r.mocks.store.list<Patient>('patient')[0]!.id;
    r.calls.length = 0;
    setDemoOffsetMs(3 * 24 * 3_600_000);
    expect((await refreshPatient(r.deps, id)).ok).toBe(true);
    setDemoOffsetMs(0);
    expect((await refreshPatient(r.deps, id)).ok).toBe(true);
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_patient_overview']);
    // Back on an ordinary clock, the minute holds again.
    await refreshPatient(r.deps, id);
    expect(r.calls).toHaveLength(2);
  });

  it('an aborted refresh leaves the lock queue at once and is not remembered', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const id = r.mocks.store.list<Patient>('patient')[0]!.id;
    const lock = crmLock(r.db);
    expect(await lock.acquire(10)).toBe(true);
    r.calls.length = 0;

    const caller = new AbortController();
    const started = performance.now();
    const waiting = refreshPatient(r.deps, id, caller.signal);
    setTimeout(() => caller.abort(), 50);
    const result = await waiting;
    expect(result).toEqual({ kind: 'patient', ok: false, error_class: 'aborted', counts: ZERO, last_seq: null });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(r.calls).toEqual([]);
    lock.release();

    expect((await refreshPatient(r.deps, id)).ok).toBe(true);
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview']);
  });

  it('a refresh remembers only what Dentrix answered', async () => {
    const down = { on: false };
    const r = await rig({
      modules: [
        dentrixWith({
          get_patient_overview: (a, _c, real) => {
            if (down.on) throw new MockToolError('unavailable', 'down for the test');
            return real(a);
          },
        }),
      ],
    });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const id = r.mocks.store.list<Patient>('patient')[0]!.id;
    r.calls.length = 0;
    down.on = true;
    expect(await refreshPatient(r.deps, id)).toMatchObject({ kind: 'patient', ok: false, error_class: 'unavailable' });
    down.on = false;
    expect(await refreshPatient(r.deps, id)).toMatchObject({ kind: 'patient', ok: true, error_class: null });
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_patient_overview']);
  });

  it('a forced refresh inside the minute sends its request', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const id = r.mocks.store.list<Patient>('patient').find((p) => p.status === 'active')!.id;
    r.calls.length = 0;
    expect((await refreshPatient(r.deps, id)).ok).toBe(true);
    // Staff just wrote to Dentrix: the caller forces the refresh so the record shows it.
    await must(r.writer, 'update_patient', { idempotency_key: key(), patient_id: id, changes: { email: 'forced.refresh.crm@example.com' } });
    const forced = await refreshPatient(r.deps, id, undefined, { force: true });
    expect(forced).toMatchObject({ kind: 'patient', ok: true, error_class: null });
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_patient_overview']);
    expect(getCrmPatient(r.db, id)?.email).toBe('forced.refresh.crm@example.com');
    // An ordinary refresh right after is held by the forced one.
    expect(await refreshPatient(r.deps, id)).toEqual(forced);
    expect(r.calls).toHaveLength(2);
  });
});

// ------------------------------------------------------------------------------------------------ the visits an overview leaves out

/** An active patient with a scheduled visit ahead, and the visit. Dentrix's overview lists it until it is cancelled. */
function patientWithUpcoming(r: Rig): { patient: Patient; visit: Appointment } {
  for (const visit of r.mocks.store.list<Appointment>('appointment').sort((a, b) => a.id.localeCompare(b.id))) {
    const patient = r.mocks.store.get<Patient>('patient', visit.patient_id);
    if (patient && patient.status === 'active' && visit.status === 'scheduled' && visit.date >= TOMORROW) return { patient, visit };
  }
  throw new Error('no patient with an upcoming visit in the dataset');
}

const mirroredVisit = (db: Db, id: string): { status: string; pms_updated_at: string } | undefined =>
  db.prepare('SELECT status, pms_updated_at FROM crm_appointments WHERE id = ?').get(id) as { status: string; pms_updated_at: string } | undefined;

const cancelInDentrix = (r: Rig, appointmentId: string) =>
  must(r.writer, 'cancel_appointment', { idempotency_key: key(), appointment_id: appointmentId, reason: 'practice' });

type Found = { appointments: Appointment[]; missing: string[] };

/** A rig whose get_appointments answer the test can rewrite once `hook.rewrite` is set; the sync still reaches it through the real client. */
async function rewritableReread() {
  const hook: { rewrite: ((found: Found, ids: string[]) => Found) | null; onCall: ((n: number) => void) | null; calls: number } = { rewrite: null, onCall: null, calls: 0 };
  const r = await rig({
    modules: [
      dentrixWith({
        get_appointments: (a, _c, real) => {
          hook.calls++;
          hook.onCall?.(hook.calls);
          const found = real(a) as Found;
          return hook.rewrite ? hook.rewrite(found, (a as { ids: string[] }).ids) : found;
        },
      }),
    ],
  });
  return { r, hook };
}

const rowOf = (db: Db, id: string) => db.prepare('SELECT * FROM crm_appointments WHERE id = ?').get(id);

/** The registry, with `caller` aborted each time a `tool` call returns: after its answer arrived, before the sync uses it. */
function abortingAfter(registry: ConnectorRegistry, tool: string, caller: AbortController): ConnectorRegistry {
  return {
    forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
      const client = registry.forRole(role);
      if (!client) return null;
      const wrapped: RoleClient<R> = {
        async call(name, args, signal) {
          const result = await client.call(name, args, signal);
          if (name === tool) caller.abort();
          return result;
        },
        listServerTools: (signal) => client.listServerTools(signal),
      };
      return wrapped;
    },
    status: () => registry.status(),
    reload: () => registry.reload(),
    close: () => registry.close(),
  };
}

describe('a one-patient refresh and the visits Dentrix leaves out of its overview', () => {
  it("a refresh after a cancel in Dentrix shows the visit cancelled, with Dentrix's updated time", async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const { patient, visit } = patientWithUpcoming(r);
    expect(mirroredVisit(r.db, visit.id)).toEqual({ status: 'scheduled', pms_updated_at: visit.updated_at });
    // Staff cancel the visit in Dentrix: its overview no longer lists it.
    const { appointment: cancelled } = await cancelInDentrix(r, visit.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.updated_at).not.toBe(visit.updated_at);
    const overview = await must(r.writer, 'get_patient_overview', { patient_id: patient.id });
    const listed = new Set([...overview.upcoming, ...overview.recent].map((a) => a.id));
    expect(listed.has(visit.id)).toBe(false);
    r.calls.length = 0;

    const result = await refreshPatient(r.deps, patient.id);
    expect(result).toMatchObject({ kind: 'patient', ok: true, error_class: null });
    expect(mirroredVisit(r.db, visit.id)).toEqual({ status: 'cancelled', pms_updated_at: cancelled.updated_at });
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_appointments']);
    // Only the visits the overview left out are asked for.
    const ids = (r.calls[1]!.args as { ids: string[] }).ids;
    expect(ids).toContain(visit.id);
    expect(ids.some((id) => listed.has(id))).toBe(false);
    expect(result.counts.appointments).toBe(listed.size + ids.length);

    // Inside the minute a second refresh sends nothing, the re-read included.
    expect(await refreshPatient(r.deps, patient.id)).toEqual(result);
    expect(r.calls).toHaveLength(2);
  });

  it('a refreshed visit Dentrix no longer has leaves the mirror', async () => {
    const r = await rig();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const { patient, visit } = patientWithUpcoming(r);
    const before = countRows(r.db, 'crm_appointments');
    r.mocks.store.remove('appointment', visit.id);
    r.calls.length = 0;

    const result = await refreshPatient(r.deps, patient.id);
    expect(result).toMatchObject({ kind: 'patient', ok: true, error_class: null });
    expect(result.counts.removed).toBe(1);
    expect(mirroredVisit(r.db, visit.id)).toBeUndefined();
    expect(countRows(r.db, 'crm_appointments')).toBe(before - 1);
    // Gone, not cancelled: the visit is asked for by id and removed on Dentrix's word, never marked cancelled.
    expect(r.calls.filter((c) => c.tool === 'get_appointments').map((c) => (c.args as { ids: string[] }).ids)).toEqual([[visit.id]]);
  });

  it('more than 100 visits to re-read go in batches of 100', async () => {
    const r = await rig();
    const { patient, visit } = patientWithUpcoming(r);
    // 230 more scheduled visits ahead: the overview lists ten of the patient's, the mirror holds them all.
    const extra = Array.from({ length: 230 }, (_, i) => `appt_fd99_${String(i).padStart(3, '0')}`);
    extra.forEach((id, i) =>
      r.mocks.store.put<Appointment>('appointment', id, { ...visit, id, patient_id: patient.id, date: addDays(TOMORROW, 1 + (i % 150)), start: plus('08:00', i), status: 'scheduled' }),
    );
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const overview = await must(r.writer, 'get_patient_overview', { patient_id: patient.id });
    const listed = new Set([...overview.upcoming, ...overview.recent].map((a) => a.id));
    const unlisted = (r.db
      .prepare("SELECT id FROM crm_appointments WHERE patient_id = ? AND status IN ('scheduled', 'confirmed') ORDER BY id")
      .pluck()
      .all(patient.id) as string[]).filter((id) => !listed.has(id));
    expect(unlisted.length).toBeGreaterThan(200);
    // One of them, in the last batch, is cancelled in Dentrix.
    const last = unlisted.at(-1)!;
    const { appointment: cancelled } = await cancelInDentrix(r, last);
    r.calls.length = 0;

    const result = await refreshPatient(r.deps, patient.id);
    expect(result).toMatchObject({ ok: true, error_class: null });
    const batches = r.calls.filter((c) => c.tool === 'get_appointments').map((c) => (c.args as { ids: string[] }).ids);
    expect(batches.map((b) => b.length)).toEqual([100, 100, unlisted.length - 200]);
    expect(batches.flat().sort()).toEqual([...unlisted].sort());
    expect(mirroredVisit(r.db, last)).toEqual({ status: 'cancelled', pms_updated_at: cancelled.updated_at });
    expect(result.counts.appointments).toBe(listed.size + unlisted.length);
  });

  it("a failed re-read keeps those rows and reports failed, and the overview's rows still apply", async () => {
    const down = { on: false };
    const r = await rig({
      modules: [
        dentrixWith({
          get_appointments: (a, _c, real) => {
            if (down.on) throw new MockToolError('unavailable', 'down for the test');
            return real(a);
          },
        }),
      ],
    });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const { patient, visit } = patientWithUpcoming(r);
    const { appointment: cancelled } = await cancelInDentrix(r, visit.id);
    // The overview has something new to say too.
    r.mocks.store.put('patient', patient.id, { ...patient, email: 'overview.applies.crm@example.com', updated_at: '2026-11-10T17:31:00.000Z' });
    down.on = true;

    const result = await refreshPatient(r.deps, patient.id);
    expect(result).toMatchObject({ kind: 'patient', ok: false, error_class: 'unavailable' });
    expect(result.counts.patients).toBe(1);
    expect(getCrmPatient(r.db, patient.id)?.email).toBe('overview.applies.crm@example.com');
    // The rows the re-read would have settled are as they were: neither cancelled nor deleted.
    expect(mirroredVisit(r.db, visit.id)).toEqual({ status: 'scheduled', pms_updated_at: visit.updated_at });

    // Dentrix never answered, so nothing is remembered: the next refresh asks again and settles them.
    down.on = false;
    expect(await refreshPatient(r.deps, patient.id)).toMatchObject({ ok: true, error_class: null });
    expect(mirroredVisit(r.db, visit.id)).toEqual({ status: 'cancelled', pms_updated_at: cancelled.updated_at });
  });

  const stamp = '2026-11-10T17:59:00.000Z';
  // Each case is its own run: Dentrix cancels a visit, then answers the re-read wrongly in one way.
  const badRereads: { name: string; rewrite: (found: Found, ctx: { visit: Appointment; other: Appointment; listed: Appointment }) => Found }[] = [
    {
      // The id was asked for, but the visit that comes back belongs to someone else.
      name: "an asked visit that is another patient's",
      rewrite: (found, { visit, other }) => ({ ...found, appointments: found.appointments.map((a) => (a.id === visit.id ? { ...a, patient_id: other.patient_id } : a)) }),
    },
    {
      name: "another patient's visit that was not asked for",
      rewrite: (found, { other }) => ({ ...found, appointments: [...found.appointments, { ...other, status: 'cancelled', updated_at: stamp }] }),
    },
    {
      name: "this patient's visit that was not asked for",
      rewrite: (found, { listed }) => ({ ...found, appointments: [...found.appointments, { ...listed, status: 'cancelled', updated_at: stamp }] }),
    },
    {
      name: "a missing id that was not asked for, another patient's mirrored visit",
      rewrite: (found, { other }) => ({ ...found, missing: [...found.missing, other.id] }),
    },
  ];

  it.each(badRereads)("a re-read answer naming another patient's visit, an unasked visit or an unasked missing id is bad output and writes nothing: $name", async (c) => {
    const { r, hook } = await rewritableReread();
    expect((await runFullSync(r.deps)).ok, c.name).toBe(true);
    const { patient, visit } = patientWithUpcoming(r);
    await cancelInDentrix(r, visit.id);
    const overview = await must(r.writer, 'get_patient_overview', { patient_id: patient.id });
    const listed = [...overview.upcoming, ...overview.recent][0]!;
    // Another patient's visit the mirror holds as scheduled.
    const otherId = r.db.prepare("SELECT id FROM crm_appointments WHERE patient_id <> ? AND status = 'scheduled' ORDER BY id LIMIT 1").pluck().get(patient.id) as string;
    const other = r.mocks.store.get<Appointment>('appointment', otherId)!;
    const before = { visit: rowOf(r.db, visit.id), other: rowOf(r.db, otherId), listed: mirroredVisit(r.db, listed.id) };
    expect(before.visit, c.name).toMatchObject({ status: 'scheduled', patient_id: patient.id });
    hook.rewrite = (found) => c.rewrite(found, { visit, other, listed });
    r.calls.length = 0;

    const result = await refreshPatient(r.deps, patient.id);
    expect(result, c.name).toMatchObject({ kind: 'patient', ok: false, error_class: 'bad_output' });
    // Nothing the re-read said was written: the cancelled visit is still scheduled, and no other row moved.
    expect(rowOf(r.db, visit.id), c.name).toEqual(before.visit);
    expect(rowOf(r.db, otherId), c.name).toEqual(before.other);
    expect(mirroredVisit(r.db, listed.id), c.name).toEqual(before.listed);

    // Dentrix did answer, so the answer is remembered: a second refresh inside the minute sends nothing.
    const sent = r.calls.length;
    expect(await refreshPatient(r.deps, patient.id), c.name).toEqual(result);
    expect(r.calls.length, c.name).toBe(sent);
  });

  it('a refresh aborted between re-read batches writes nothing from the re-read and is retried next time', async () => {
    const { r, hook } = await rewritableReread();
    const { patient, visit } = patientWithUpcoming(r);
    // 230 more scheduled visits ahead, as in the batches test: the re-read goes in three batches.
    const extra = Array.from({ length: 230 }, (_, i) => `appt_fd99_${String(i).padStart(3, '0')}`);
    extra.forEach((id, i) =>
      r.mocks.store.put<Appointment>('appointment', id, { ...visit, id, patient_id: patient.id, date: addDays(TOMORROW, 1 + (i % 150)), start: plus('08:00', i), status: 'scheduled' }),
    );
    expect((await runFullSync(r.deps)).ok).toBe(true);
    // One visit of the first batch is cancelled in Dentrix.
    const first = extra[0]!;
    const { appointment: cancelled } = await cancelInDentrix(r, first);
    // The caller goes away while the second batch is in flight.
    const caller = new AbortController();
    hook.onCall = (n) => {
      if (n === 2) caller.abort();
    };
    r.calls.length = 0;

    const result = await refreshPatient(r.deps, patient.id, caller.signal);
    expect(result).toMatchObject({ kind: 'patient', ok: false, error_class: 'aborted' });
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_appointments', 'get_appointments']);
    expect((r.calls[1]!.args as { ids: string[] }).ids).toContain(first);
    // Fetched but never applied: the first batch's cancel is not in the mirror.
    expect(mirroredVisit(r.db, first)).toEqual({ status: 'scheduled', pms_updated_at: visit.updated_at });

    // Nothing was heard back for good, so nothing is remembered: the next refresh asks again and settles the visit.
    hook.onCall = null;
    r.calls.length = 0;
    expect(await refreshPatient(r.deps, patient.id)).toMatchObject({ kind: 'patient', ok: true, error_class: null });
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_appointments', 'get_appointments', 'get_appointments']);
    expect(mirroredVisit(r.db, first)).toEqual({ status: 'cancelled', pms_updated_at: cancelled.updated_at });
  });

  it('a refresh aborted during its only re-read batch writes nothing from the re-read and is retried next time', async () => {
    const { r, hook } = await rewritableReread();
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const { patient, visit } = patientWithUpcoming(r);
    const { appointment: cancelled } = await cancelInDentrix(r, visit.id);
    // The caller goes away as the one get_appointments answers: no later call is left to notice it. (Aborting inside the
    // mock's handler would fail the call itself, which the client already sees; this lands after Dentrix answered.)
    const caller = new AbortController();
    const recorded = r.deps.connectors;
    r.deps.connectors = abortingAfter(recorded, 'get_appointments', caller);
    r.calls.length = 0;

    const result = await refreshPatient(r.deps, patient.id, caller.signal);
    expect(result).toMatchObject({ kind: 'patient', ok: false, error_class: 'aborted' });
    expect(r.calls.map((c) => [c.tool, c.ok])).toEqual([
      ['get_patient_overview', true],
      ['get_appointments', true],
    ]);
    expect((r.calls[1]!.args as { ids: string[] }).ids).toContain(visit.id);
    expect(hook.calls).toBe(1);
    // The cancel Dentrix answered is not in the mirror.
    expect(mirroredVisit(r.db, visit.id)).toEqual({ status: 'scheduled', pms_updated_at: visit.updated_at });

    // Nothing is remembered: the next refresh asks again and settles the visit.
    r.deps.connectors = recorded;
    r.calls.length = 0;
    expect(await refreshPatient(r.deps, patient.id)).toMatchObject({ kind: 'patient', ok: true, error_class: null });
    expect(r.calls.map((c) => c.tool)).toEqual(['get_patient_overview', 'get_appointments']);
    expect(mirroredVisit(r.db, visit.id)).toEqual({ status: 'cancelled', pms_updated_at: cancelled.updated_at });
  });
});
