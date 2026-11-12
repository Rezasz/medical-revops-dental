import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, makeDeps, repointMockConnectors, seedAgent, testEnv, tmpDb, tmpDbFrom, type CapturedLog, type TestApp, type TmpDb } from '../../test/helpers.js';
import type { CrmPlanRow, PatientListItem, PatientRecord, VisitItem } from '../contracts.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { openOperationsItem, openPatientConversation, recordInbound, recordOutbound } from '../conversations/core.js';
import { getCrmPatient, listCrmAppointments } from '../crm/read.js';
import { applyFull } from '../crm/store.js';
import { runFullSync } from '../crm/sync.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, Balance, Patient, TreatmentPlan } from '../integrations/contracts/pms.js';
import { demoOffsetMs, nowMs, realNowMs, setDemoOffsetMs } from '../lib/clock.js';
import type { MockModule } from '../mocks/app.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { WRITE_TOOLS } from '../mocks/dentrix/write.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mocks/mcp.js';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

/**
 * Mock Dentrix that counts get_patient_overview calls and can hold them until the test lets go, and that can answer
 * any tool with an `unavailable` tool error.
 */
function watchedDentrix() {
  let open!: () => void;
  const gate = { held: false, opened: Promise.resolve(), overviews: 0, failing: new Set<string>() };
  const watch = (t: MockTool): MockTool => ({
    ...t,
    handler: async (args, c) => {
      if (t.name === 'get_patient_overview') {
        gate.overviews += 1;
        if (gate.held) await gate.opened;
      }
      if (gate.failing.has(t.name)) throw new MockToolError('unavailable');
      return t.handler(args, c);
    },
  });
  const module: MockModule = {
    ...dentrixModule,
    register(app, ctx) {
      if (ctx.store.get('practice', 'practice') === null) dentrixModule.seed?.(ctx);
      mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools: [...READ_TOOLS, ...WRITE_TOOLS].map(watch) });
    },
  };
  return {
    module,
    overviews: () => gate.overviews,
    /** From now on these tools answer an `unavailable` tool error. */
    fail(...tools: string[]) {
      for (const tool of tools) gate.failing.add(tool);
    },
    hold() {
      gate.held = true;
      gate.opened = new Promise<void>((resolve) => (open = resolve));
    },
    release() {
      gate.held = false;
      open?.();
    },
  };
}

interface Setup {
  t: TestApp;
  mocks: RunningMocks;
  logs: CapturedLog;
  watched: ReturnType<typeof watchedDentrix>;
  member: string;
  memberId: number;
  owner: string;
  admin: string;
}

/**
 * The database after one full sync of the Atlantic dataset, built once per file (the sync is the slow part of a test:
 * 400 patients) and copied for every test, so no test sees another's writes. The mock Dentrix it synced from is closed
 * once built: each test runs its own, seeded the same, and its connector row is pointed at it (repointMockConnectors).
 */
interface Synced {
  db: TmpDb;
  /** the practice clock when the sync ended: each test's clock starts there, so the mirror is "moments old" as it was */
  at: number;
  /** what the sync logged, so a test's "logs hold no patient details" checks still cover it */
  logs: CapturedLog;
}
let synced: Promise<Synced> | null = null;
async function syncedOnce(): Promise<Synced> {
  synced ??= (async () => {
    const mocks = await startMocks({ modules: [watchedDentrix().module] });
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
    const logs = captureLogger();
    const { deps, tmp } = makeDeps({ env, log: logs.log });
    try {
      seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
      const full = await runFullSync(deps);
      expect(full).toMatchObject({ ok: true, kind: 'full' });
    } finally {
      await deps.connectors.close();
      await mocks.close();
    }
    return { db: tmp, at: nowMs(), logs };
  })();
  return synced;
}
// Not a beforeAll: a hook's 10 s default is tighter than a test's 15 s, and the first test to ask pays for the sync.
afterAll(async () => {
  if (synced) (await synced).db.cleanup();
});

/** The app over mock Dentrix, with the pms connector set and the one full sync's result copied in. */
async function setup(opts: { connector?: boolean } = {}): Promise<Setup> {
  const connector = opts.connector !== false;
  const base = connector ? await syncedOnce() : null;
  const watched = watchedDentrix();
  const offset = demoOffsetMs();
  cleanups.push(() => setDemoOffsetMs(offset));
  // The mirror was written at base.at; start the clock there, before the mock is seeded from its day.
  if (base) setDemoOffsetMs(base.at - realNowMs());
  const mocks = await startMocks({ modules: [watched.module] });
  cleanups.push(() => mocks.close());
  // A held call is let go before the app's own cleanup, whatever the outcome.
  cleanups.push(() => watched.release());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const own = captureLogger();
  const logs: CapturedLog = base
    ? { log: own.log, lines: () => [...base.logs.lines(), ...own.lines()], text: () => base.logs.text() + own.text() }
    : own;
  const copy = base ? tmpDbFrom(base.db) : undefined;
  const t = await buildTestApp({ env, log: own.log }, copy);
  cleanups.push(() => t.cleanup());
  if (copy) repointMockConnectors(t.db, env);
  const memberRow = seedAgent(t.db, { first_name: 'Wren', last_name: 'Ostby', role: 'staff' });
  const adminRow = seedAgent(t.db, { first_name: 'Ives', last_name: 'Marrow', role: 'admin' });
  return {
    t,
    mocks,
    logs,
    watched,
    member: authCookie(t.app, t.db, { kind: 'staff', staff_id: memberRow.id, role: 'staff' }),
    memberId: memberRow.id,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: adminRow.id, role: 'admin' }),
  };
}

const today = (s: Setup) => s.mocks.ctx.today();
const mockPatients = (s: Setup) => s.mocks.store.list<Patient>('patient');
const mockVisits = (s: Setup, id: string) => s.mocks.store.list<Appointment>('appointment').filter((a) => a.patient_id === id);
const live = (a: { status: string }) => a.status !== 'cancelled' && a.status !== 'no_show';
const byTime = (a: { date: string; start: string; id: string }, b: { date: string; start: string; id: string }) =>
  a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.start !== b.start ? (a.start < b.start ? -1 : 1) : a.id < b.id ? -1 : 1;

/** null: signed out. */
function get(s: Setup, url: string, cookie: string | null = s.member) {
  return s.t.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
}

function send(s: Setup, method: 'PATCH' | 'POST', url: string, payload: unknown, headers: Record<string, string> = {}, cookie: string | null = s.member) {
  return s.t.app.inject({ method, url, payload: payload as Record<string, unknown>, headers: { ...(cookie ? { cookie } : {}), ...headers } });
}

const audits = (s: Setup, action?: string) =>
  s.t.db
    .prepare(`SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log ${action ? 'WHERE action = ?' : "WHERE action LIKE 'patient.%'"} ORDER BY id`)
    .all(...(action ? [action] : [])) as { actor_kind: string; actor_id: number | null; action: string; target_kind: string | null; target_id: string | null; detail: string }[];

/** Every way a patient's details could leak into a log line, an audit row or an error body. */
function detailsOf(p: Patient): string[] {
  return [p.first_name, p.last_name, p.date_of_birth, p.phone, p.email, p.phone?.slice(2)].filter((x): x is string => typeof x === 'string' && x.length > 0);
}

/** A patient with past and upcoming visits, a recall, a balance and open treatment, from the mock's own data. */
function richPatient(s: Setup): Patient {
  const day = today(s);
  const plans = s.mocks.store.list<TreatmentPlan>('treatment_plan');
  // Read once and grouped: mockVisits per patient parses every visit of the practice 400 times over.
  const visitsOf = new Map<string, Appointment[]>();
  for (const a of s.mocks.store.list<Appointment>('appointment')) visitsOf.set(a.patient_id, [...(visitsOf.get(a.patient_id) ?? []), a]);
  const found = mockPatients(s).find((p) => {
    const visits = visitsOf.get(p.id) ?? [];
    return (
      p.status === 'active' &&
      p.phone !== null &&
      p.email !== null &&
      p.recall_due !== null &&
      s.mocks.store.get<Balance>('balance', p.id) !== null &&
      visits.filter((a) => a.date < day).length >= 3 &&
      visits.some((a) => a.date >= day && live(a)) &&
      plans.some((pl) => pl.patient_id === p.id && pl.status === 'open' && pl.items.some((i) => i.status === 'proposed'))
    );
  });
  expect(found, 'the mock has a patient with visits, a recall, a balance and open treatment').toBeDefined();
  return found!;
}

describe('patients API access', () => {
  it('the list, record, visits and plans need a signed-in user', async () => {
    const s = await setup();
    const p = richPatient(s);
    const reads = ['/api/patients', `/api/patients/${p.id}`, `/api/patients/${p.id}/visits`, `/api/patients/${p.id}/plans`, `/api/patients/${p.id}/conversations`];
    for (const url of reads) {
      const res = await get(s, url, null);
      expect(res.statusCode, url).toBe(401);
      expect(res.json(), url).toEqual({ error: 'unauthorized' });
    }
    for (const [method, url, body] of [
      ['PATCH', `/api/patients/${p.id}`, { phone: '+16025550177' }],
      ['POST', '/api/patients', { first_name: 'Ivo', last_name: 'Invented', date_of_birth: '1990-02-03' }],
    ] as const) {
      const res = await send(s, method, url, body, {}, null);
      expect(res.statusCode, url).toBe(401);
      expect(res.json(), url).toEqual({ error: 'unauthorized' });
    }
    // Refused: nothing audited, nothing sent to Dentrix.
    expect(audits(s)).toEqual([]);
    expect(s.watched.overviews()).toBe(0);
    expect(s.mocks.store.get<Patient>('patient', p.id)?.phone).toBe(p.phone);

    // Staff of either role and the owner all read.
    for (const cookie of [s.member, s.admin, s.owner]) {
      for (const url of reads) expect((await get(s, url, cookie)).statusCode, url).toBe(200);
    }
  });
});

describe('the patient record', () => {
  it('the record carries the practice view and last contact', async () => {
    const s = await setup();
    const p = richPatient(s);
    const day = today(s);

    // Contact: this patient's sms and email threads, another patient's later message, and an operations item.
    const sms = openPatientConversation(s.t.db, { channel: 'sms', address: '+16025550191', patient_id: p.id }, { kind: 'system' }).conversation;
    recordInbound(s.t.db, { channel: 'sms', address: '+16025550191', body: 'hello' });
    await new Promise((r) => setTimeout(r, 5));
    const email = openPatientConversation(s.t.db, { channel: 'email', address: 'invented.contact@example.com', patient_id: p.id }, { kind: 'system' }).conversation;
    const reply = recordOutbound(s.t.db, email.id, { body: 'see you soon', author: { kind: 'staff', id: s.memberId }, delivery: 'sent' });
    await new Promise((r) => setTimeout(r, 5));
    // A failed send never reached the patient: not contact.
    recordOutbound(s.t.db, sms.id, { body: 'not delivered', author: { kind: 'staff', id: s.memberId }, delivery: 'failed' });
    const other = openPatientConversation(s.t.db, { channel: 'sms', address: '+16025550192', patient_id: 'pat_someone_else' }, { kind: 'system' }).conversation;
    await new Promise((r) => setTimeout(r, 5));
    recordInbound(s.t.db, { channel: 'sms', address: '+16025550192', body: 'later' });
    openOperationsItem(s.t.db, { ops_type: 'callback', title: 'Call back', payload: {} }, { kind: 'system' });
    expect(other.id).not.toBe(sms.id);

    const res = await get(s, `/api/patients/${p.id}`);
    expect(res.statusCode).toBe(200);
    const record = res.json<PatientRecord>();

    expect(record.patient).toEqual({
      id: p.id,
      first_name: p.first_name,
      last_name: p.last_name,
      date_of_birth: p.date_of_birth,
      phone: p.phone,
      email: p.email,
      preferred_channel: p.preferred_channel,
      preferred_language: p.preferred_language,
      contact_prefs: p.contact_prefs,
      insurance: p.insurance,
      medical_alert: p.medical_alert,
      status: p.status,
    });

    const upcoming = mockVisits(s, p.id).filter((a) => a.date >= day && live(a)).sort(byTime);
    const next = upcoming[0]!;
    expect(record.practice.next_visit).toEqual({ date: next.date, start: next.start, type: next.type });
    const hygiene = upcoming.find((a) => a.type === 'prophy' || a.type === 'perio_maint');
    const overdue = Math.max(0, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${p.recall_due}T00:00:00Z`)) / 86_400_000));
    expect(record.practice.recall).toEqual({ type: p.recall_type, due: p.recall_due, overdue_days: overdue, booked: hygiene?.date ?? null });

    const proposed = s.mocks.store
      .list<TreatmentPlan>('treatment_plan')
      .filter((pl) => pl.patient_id === p.id && pl.status === 'open')
      .flatMap((pl) => pl.items.filter((i) => i.status === 'proposed'));
    expect(record.practice.open_treatment).toEqual({ count: proposed.length, cents: proposed.reduce((sum, i) => sum + i.fee_cents, 0) });
    expect(record.practice.labels).toContain('treatment-open');

    const bal = s.mocks.store.get<Balance>('balance', p.id)!;
    expect(record.practice.balance).toEqual({ total_cents: bal.total_cents, ...bal.aging });

    expect(record.practice.last_contact_at).toBe(reply.created_at);
    expect(record.sync).toEqual({ synced_at: expect.any(String), fresh: true });

    // The list shows the same practice view for the same patient.
    const list = await get(s, `/api/patients?q=${encodeURIComponent(p.email!)}`);
    expect(list.statusCode).toBe(200);
    const item = list.json<{ patients: PatientListItem[] }>().patients.find((x) => x.id === p.id)!;
    expect(item).toEqual({
      id: p.id,
      first_name: p.first_name,
      last_name: p.last_name,
      phone: p.phone,
      email: p.email,
      labels: record.practice.labels,
      next_visit: record.practice.next_visit,
      recall: record.practice.recall,
    });
  });

  it('opening a record refreshes it, at most once a minute', async () => {
    const s = await setup();
    const p = richPatient(s);
    expect(s.watched.overviews()).toBe(0);

    const first = await get(s, `/api/patients/${p.id}`);
    expect(first.statusCode).toBe(200);
    expect(s.watched.overviews()).toBe(1);
    expect(first.json<PatientRecord>().sync.fresh).toBe(true);

    // Dentrix changes; inside the minute the record is served from the mirror and Dentrix is not asked again.
    s.mocks.store.put('patient', p.id, { ...p, email: 'changed.in.dentrix@example.com', updated_at: new Date().toISOString() });
    const second = await get(s, `/api/patients/${p.id}`);
    expect(s.watched.overviews()).toBe(1);
    expect(second.json<PatientRecord>().patient.email).toBe(p.email);
    // Other sections never refresh.
    for (const section of ['visits', 'plans', 'conversations']) expect((await get(s, `/api/patients/${p.id}/${section}`)).statusCode).toBe(200);
    expect(s.watched.overviews()).toBe(1);

    // A minute on, the next open asks again and brings the change.
    setDemoOffsetMs(demoOffsetMs() + 61_000);
    const third = await get(s, `/api/patients/${p.id}`);
    expect(s.watched.overviews()).toBe(2);
    expect(third.json<PatientRecord>().patient.email).toBe('changed.in.dentrix@example.com');
    expect(third.json<PatientRecord>().sync.fresh).toBe(true);
    expect(getCrmPatient(s.t.db, p.id)?.email).toBe('changed.in.dentrix@example.com');
  });

  it('a record over 5 minutes old whose refresh fails or runs past the wait is served as not fresh', async () => {
    const s = await setup();
    const p = richPatient(s);
    const q = s.mocks.store.list<Patient>('patient').find((x) => x.id !== p.id && x.status === 'active')!;
    const syncedAt = getCrmPatient(s.t.db, p.id)!.synced_at;
    // The full sync wrote the mirror moments ago; six minutes on it is past the 5-minute bound.
    setDemoOffsetMs(demoOffsetMs() + 6 * 60_000);

    // Dentrix answers with an error.
    s.watched.fail('get_patient_overview');
    const failed = await get(s, `/api/patients/${q.id}`);
    expect(failed.statusCode).toBe(200);
    expect(failed.json<PatientRecord>().sync).toEqual({ synced_at: getCrmPatient(s.t.db, q.id)!.synced_at, fresh: false });

    // Dentrix does not answer within the 2 s wait.
    s.watched.hold();
    const started = Date.now();
    const held = await get(s, `/api/patients/${p.id}`);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
    expect(held.statusCode).toBe(200);
    expect(held.json<PatientRecord>().sync).toEqual({ synced_at: syncedAt, fresh: false });
  });

  it('every record view is audited with its section and no patient details', async () => {
    const s = await setup();
    const p = richPatient(s);
    for (const section of ['', '/visits', '/plans', '/conversations']) {
      expect((await get(s, `/api/patients/${p.id}${section}`)).statusCode, section).toBe(200);
    }
    // The owner's view is audited as break-glass.
    expect((await get(s, `/api/patients/${p.id}/plans`, s.owner)).statusCode).toBe(200);
    // An unknown patient is not a view.
    expect((await get(s, '/api/patients/pat_nobody')).statusCode).toBe(404);
    expect((await get(s, '/api/patients/pat_nobody/visits')).statusCode).toBe(404);

    const target = { target_kind: 'patient', target_id: p.id };
    expect(audits(s, 'patient.view')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.view', ...target, detail: JSON.stringify({ section: 'record' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.view', ...target, detail: JSON.stringify({ section: 'visits' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.view', ...target, detail: JSON.stringify({ section: 'plans' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.view', ...target, detail: JSON.stringify({ section: 'conversations' }) },
      { actor_kind: 'break_glass', actor_id: null, action: 'patient.view', ...target, detail: JSON.stringify({ section: 'plans' }) },
    ]);
    const stored = JSON.stringify(s.t.db.prepare('SELECT * FROM audit_log').all());
    const logged = s.logs.text();
    for (const detail of detailsOf(p)) {
      expect(stored, 'audit').not.toContain(detail);
      expect(logged, 'logs').not.toContain(detail);
    }
    expect(logged).not.toContain(s.mocks.token('dentrix'));
  });

  it('the list is audited by filter, never by query text', async () => {
    const s = await setup();
    const p = richPatient(s);
    const query = `${p.first_name} ${p.last_name}`;
    const res = await get(s, `/api/patients?q=${encodeURIComponent(query)}&filter=all&limit=10`);
    expect(res.statusCode).toBe(200);
    const body = res.json<{ patients: PatientListItem[]; counts: Record<string, number> }>();
    expect(body.patients.map((x) => x.id)).toContain(p.id);
    expect(body.counts.all).toBeGreaterThanOrEqual(1);
    expect((await get(s, `/api/patients?q=${encodeURIComponent(query)}&filter=recall_due`)).statusCode).toBe(200);
    expect((await get(s, '/api/patients')).statusCode).toBe(200);
    expect((await get(s, `/api/patients?q=${encodeURIComponent(p.phone!)}&filter=balance_30`)).statusCode).toBe(200);

    expect(audits(s, 'patient.list')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.list', target_kind: null, target_id: null, detail: JSON.stringify({ filter: 'all' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.list', target_kind: null, target_id: null, detail: JSON.stringify({ filter: 'recall_due' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.list', target_kind: null, target_id: null, detail: JSON.stringify({ filter: 'all' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.list', target_kind: null, target_id: null, detail: JSON.stringify({ filter: 'balance_30' }) },
    ]);
    const stored = JSON.stringify(s.t.db.prepare('SELECT * FROM audit_log').all());
    for (const detail of [...detailsOf(p), query]) {
      expect(stored, 'audit').not.toContain(detail);
      expect(s.logs.text(), 'logs').not.toContain(detail);
    }

    // A bad filter or limit is refused without echoing the query, and is not audited.
    for (const url of [`/api/patients?q=${encodeURIComponent(p.last_name)}&filter=everyone`, `/api/patients?q=${encodeURIComponent(p.last_name)}&limit=500`]) {
      const bad = await get(s, url);
      expect(bad.statusCode, url).toBe(400);
      expect(bad.body).not.toContain(p.last_name);
    }
    expect(audits(s, 'patient.list')).toHaveLength(4);
  });

  it('visit history is newest first and pages, and upcoming visits are ascending from today on the first page only', async () => {
    const s = await setup();
    const p = richPatient(s);
    const day = today(s);
    const mirrored = listCrmAppointments(s.t.db, p.id);
    const past = mirrored.filter((a) => a.date < day);
    expect(past.length).toBeGreaterThanOrEqual(3);

    const first = await get(s, `/api/patients/${p.id}/visits?limit=2`);
    expect(first.statusCode).toBe(200);
    const page1 = first.json<{ upcoming: VisitItem[]; visits: VisitItem[]; next_before: string | null }>();
    const wantUpcoming = mirrored.filter((a) => a.date >= day && live(a)).sort(byTime).slice(0, 20);
    expect(page1.upcoming.map((v) => v.id)).toEqual(wantUpcoming.map((a) => a.id));
    expect(page1.upcoming.length).toBeGreaterThan(0);
    for (const v of page1.upcoming) {
      expect(v.date >= day).toBe(true);
      expect(['cancelled', 'no_show']).not.toContain(v.status);
    }
    expect(page1.visits).toHaveLength(2);
    expect(page1.next_before).not.toBeNull();

    const seen: VisitItem[] = [...page1.visits];
    let before = page1.next_before;
    while (before) {
      const res = await get(s, `/api/patients/${p.id}/visits?limit=2&before=${encodeURIComponent(before)}`);
      expect(res.statusCode).toBe(200);
      const page = res.json<{ upcoming: VisitItem[]; visits: VisitItem[]; next_before: string | null }>();
      expect(page.upcoming).toEqual([]);
      seen.push(...page.visits);
      before = page.next_before;
    }
    // Every visit before today once, newest first, cancelled and missed ones included.
    expect(seen.map((v) => v.id)).toEqual([...past].sort((a, b) => byTime(b, a)).map((a) => a.id));
    const providers = new Map((s.t.db.prepare('SELECT id, name FROM crm_providers').all() as { id: string; name: string }[]).map((r) => [r.id, r.name]));
    const one = past.find((a) => a.id === seen[0]!.id)!;
    expect(seen[0]).toEqual({ id: one.id, date: one.date, start: one.start, provider_name: providers.get(one.provider_id), type: one.type, procedures: one.procedures, status: one.status });

    // The plans section is the patient's plans, and nobody else's.
    const plans = await get(s, `/api/patients/${p.id}/plans`);
    expect(plans.statusCode).toBe(200);
    const listed = plans.json<{ plans: CrmPlanRow[] }>().plans;
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((pl) => pl.patient_id === p.id)).toBe(true);

    for (const url of [`/api/patients/${p.id}/visits?limit=0`, `/api/patients/${p.id}/visits?limit=51`, `/api/patients/${p.id}/visits?before=nonsense`]) {
      expect((await get(s, url)).statusCode, url).toBe(400);
    }
  });

  it("the patient's conversations are listed by latest activity and audited", async () => {
    const s = await setup();
    const p = richPatient(s);
    const actor = { kind: 'system' } as const;
    const a = openPatientConversation(s.t.db, { channel: 'sms', address: '+16025550193', patient_id: p.id }, actor).conversation;
    await new Promise((r) => setTimeout(r, 5));
    const b = openPatientConversation(s.t.db, { channel: 'email', address: 'invented.b@example.com', patient_id: p.id }, actor).conversation;
    await new Promise((r) => setTimeout(r, 5));
    const c = openPatientConversation(s.t.db, { channel: 'whatsapp', address: '+16025550194', patient_id: p.id }, actor).conversation;
    await new Promise((r) => setTimeout(r, 5));
    // The oldest thread speaks last: it comes first.
    recordInbound(s.t.db, { channel: 'sms', address: '+16025550193', body: 'still there?' });
    openPatientConversation(s.t.db, { channel: 'sms', address: '+16025550195', patient_id: 'pat_someone_else' }, actor);
    openOperationsItem(s.t.db, { ops_type: 'callback', title: 'Call back', payload: {} }, actor);

    const res = await get(s, `/api/patients/${p.id}/conversations`);
    expect(res.statusCode).toBe(200);
    const listed = res.json<{ conversations: { id: number; channel: string; status: string; created_at: string; last_activity_at: string }[] }>().conversations;
    expect(listed.map((x) => x.id)).toEqual([a.id, c.id, b.id]);
    expect(listed[1]).toEqual({ id: c.id, channel: 'whatsapp', status: 'open', created_at: c.created_at, last_activity_at: c.last_activity_at });
    expect(audits(s, 'patient.view')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.view', target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ section: 'conversations' }) },
    ]);
  });
});

describe('patient edits', () => {
  it('editing a phone goes to Dentrix and comes back', async () => {
    const s = await setup();
    const p = richPatient(s);
    const pms = s.t.deps.connectors.forRole('pms')!;

    const res = await send(s, 'PATCH', `/api/patients/${p.id}`, { phone: '(602) 555-0177' }, { 'idempotency-key': 'edit-key-0001' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<PatientRecord>().patient.phone).toBe('+16025550177');
    const inDentrix = await pms.call('get_patient', { patient_id: p.id });
    expect(inDentrix.ok && inDentrix.value.patient.phone).toBe('+16025550177');
    expect(getCrmPatient(s.t.db, p.id)?.phone).toBe('+16025550177');
    // And the record reads it back.
    expect((await get(s, `/api/patients/${p.id}`)).json<PatientRecord>().patient.phone).toBe('+16025550177');

    // The same request again (a retry) is answered without a second change; the key on another change conflicts.
    const retry = await send(s, 'PATCH', `/api/patients/${p.id}`, { phone: '(602) 555-0177' }, { 'idempotency-key': 'edit-key-0001' });
    expect(retry.statusCode).toBe(200);
    const reused = await send(s, 'PATCH', `/api/patients/${p.id}`, { phone: '+16025550178' }, { 'idempotency-key': 'edit-key-0001' });
    expect(reused.statusCode).toBe(409);
    expect(reused.json()).toEqual({ error: 'conflict' });

    // Contact preferences and the channel go too, and the record comes back from the mirror.
    const prefs = await send(s, 'PATCH', `/api/patients/${p.id}`, { contact_prefs: { sms: false }, preferred_language: 'es' });
    expect(prefs.statusCode, prefs.body).toBe(200);
    expect(prefs.json<PatientRecord>().patient).toMatchObject({ contact_prefs: { ...p.contact_prefs, sms: false }, preferred_language: 'es' });
    const after = await pms.call('get_patient', { patient_id: p.id });
    expect(after.ok && after.value.patient.contact_prefs.sms).toBe(false);
    expect(after.ok && after.value.patient.preferred_language).toBe('es');

    expect(audits(s, 'patient.update')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.update', target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ fields: 'phone' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.update', target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ fields: 'phone' }) },
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.update', target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ fields: 'contact_prefs,preferred_language' }) },
    ]);

    // A phone that is not a number, and an unknown patient.
    const bad = await send(s, 'PATCH', `/api/patients/${p.id}`, { phone: 'call me maybe' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).not.toContain('call me maybe');
    expect((await send(s, 'PATCH', '/api/patients/pat_nobody', { phone: '+16025550179' })).statusCode).toBe(404);
    expect(JSON.stringify(s.t.db.prepare("SELECT * FROM audit_log WHERE action LIKE 'patient.%'").all())).not.toContain('5550177');
    expect(s.logs.text()).not.toContain('5550177');
  });

  it('when a later Dentrix call fails, what Dentrix took is still audited and brought back', async () => {
    const s = await setup();
    const p = richPatient(s);
    s.watched.fail('set_contact_preference');

    const res = await send(s, 'PATCH', `/api/patients/${p.id}`, { phone: '(602) 555-0183', contact_prefs: { sms: !p.contact_prefs.sms } }, { 'idempotency-key': 'edit-key-0002' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'pms_error' });
    // Dentrix took the phone and refused the preference.
    const inDentrix = s.mocks.store.get<Patient>('patient', p.id)!;
    expect(inDentrix.phone).toBe('+16025550183');
    expect(inDentrix.contact_prefs).toEqual(p.contact_prefs);
    // The mirror has the phone, by refresh.
    expect(getCrmPatient(s.t.db, p.id)?.phone).toBe('+16025550183');
    expect(audits(s, 'patient.update')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.update', target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ fields: 'phone' }) },
    ]);
  });

  it('names and date of birth are refused as dentrix_only', async () => {
    const s = await setup();
    const p = richPatient(s);
    for (const body of [{ last_name: 'Renamed' }, { first_name: 'Renamed' }, { date_of_birth: '1999-09-09' }, { phone: '+16025550180', last_name: 'Renamed' }]) {
      const res = await send(s, 'PATCH', `/api/patients/${p.id}`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json<{ error: string }>().error, JSON.stringify(body)).toBe('dentrix_only');
      expect(res.body).not.toContain('Renamed');
    }
    // Nothing reached Dentrix, nothing was audited.
    expect(s.mocks.store.get<Patient>('patient', p.id)).toEqual(p);
    expect(audits(s, 'patient.update')).toEqual([]);
  });

  it('registering an existing patient returns them with created false', async () => {
    const s = await setup();
    const p = richPatient(s);
    const before = mockPatients(s).length;
    const existing = await send(s, 'POST', '/api/patients', { first_name: p.first_name.toUpperCase(), last_name: p.last_name, date_of_birth: p.date_of_birth });
    expect(existing.statusCode, existing.body).toBe(200);
    expect(existing.json()).toMatchObject({ created: false, patient: { patient: { id: p.id } } });
    expect(mockPatients(s)).toHaveLength(before);

    const fresh = await send(s, 'POST', '/api/patients', { first_name: 'Ivo', last_name: 'Inventedson', date_of_birth: '1990-02-03', phone: '480 555 0181' }, { 'idempotency-key': 'new-patient-0001' });
    expect(fresh.statusCode, fresh.body).toBe(201);
    const made = fresh.json<{ patient: PatientRecord; created: boolean }>();
    expect(made.created).toBe(true);
    expect(made.patient.patient).toMatchObject({ first_name: 'Ivo', last_name: 'Inventedson', phone: '+14805550181' });
    expect(mockPatients(s)).toHaveLength(before + 1);
    // From the mirror, by refresh.
    expect(getCrmPatient(s.t.db, made.patient.patient.id)?.last_name).toBe('Inventedson');

    expect(audits(s, 'patient.create')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.create', target_kind: 'patient', target_id: made.patient.patient.id, detail: '{}' },
    ]);
    // The existing patient came back as a record: a view.
    expect(audits(s, 'patient.view')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.view', target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ section: 'record' }) },
    ]);
    for (const body of [{}, { first_name: 'Ivo', last_name: 'Inventedson' }, { first_name: 'Ivo', last_name: 'Inventedson', date_of_birth: 'yesterday' }]) {
      expect((await send(s, 'POST', '/api/patients', body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it('a patient Dentrix creates is audited as created even when the refresh fails', async () => {
    const s = await setup();
    const before = mockPatients(s).length;
    s.watched.fail('get_patient_overview');

    const res = await send(s, 'POST', '/api/patients', { first_name: 'Ivo', last_name: 'Refreshfail', date_of_birth: '1991-04-05' }, { 'idempotency-key': 'new-patient-0002' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'pms_error' });
    // Dentrix has the patient; the mirror could not fetch them.
    const made = mockPatients(s).filter((p) => p.last_name === 'Refreshfail');
    expect(mockPatients(s)).toHaveLength(before + 1);
    expect(made).toHaveLength(1);
    expect(getCrmPatient(s.t.db, made[0]!.id)).toBeNull();

    // The creation is attributed; no record was shown, so there is no view.
    expect(audits(s, 'patient.create')).toEqual([
      { actor_kind: 'staff', actor_id: s.memberId, action: 'patient.create', target_kind: 'patient', target_id: made[0]!.id, detail: '{}' },
    ]);
    expect(audits(s, 'patient.view')).toEqual([]);
    expect(JSON.stringify(s.t.db.prepare('SELECT * FROM audit_log').all())).not.toContain('Refreshfail');
    expect(s.logs.text()).not.toContain('Refreshfail');
  });

  it('without a pms connector edits answer 503 pms_unavailable', async () => {
    const s = await setup({ connector: false });
    // A mirror from an earlier sync; the connector is gone since.
    const invented: Patient = {
      id: 'pat_inv01',
      first_name: 'Odo',
      last_name: 'Offline',
      date_of_birth: '1970-03-04',
      phone: '+16235550182',
      email: null,
      household_id: null,
      preferred_channel: 'sms',
      preferred_language: 'en',
      contact_prefs: { sms: true, email: false, phone: true },
      insurance: null,
      recall_type: null,
      recall_due: null,
      last_visit: null,
      medical_alert: false,
      status: 'active',
      created_at: '2020-01-01T17:00:00.000Z',
      updated_at: '2020-01-01T17:00:00.000Z',
    };
    applyFull(s.t.db, { head: 1, providers: [], patients: [invented], appointments: [], plans: [], balances: [], range: { from: '2020-01-01', to: '2030-01-01' } });

    const patch = await send(s, 'PATCH', `/api/patients/${invented.id}`, { email: 'odo@example.com' });
    expect(patch.statusCode).toBe(503);
    expect(patch.json()).toEqual({ error: 'pms_unavailable' });
    const post = await send(s, 'POST', '/api/patients', { first_name: 'Ivo', last_name: 'Inventedson', date_of_birth: '1990-02-03' });
    expect(post.statusCode).toBe(503);
    expect(post.json()).toEqual({ error: 'pms_unavailable' });
    expect(audits(s, 'patient.update')).toEqual([]);
    expect(audits(s, 'patient.create')).toEqual([]);

    // Reading still works, from the mirror as it is.
    const record = await get(s, `/api/patients/${invented.id}`);
    expect(record.statusCode).toBe(200);
    expect(record.json<PatientRecord>().patient.email).toBeNull();
  });

  it('a 404 does not echo the query', async () => {
    const s = await setup();
    for (const url of ['/api/patients/pat_x?q=Maria', '/api/patients/pat_x/visits?q=Maria', '/api/patients/pat_x/plans?q=Maria', '/api/patients/pat_x/conversations?q=Maria']) {
      const res = await get(s, url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json(), url).toEqual({ error: 'not_found' });
      expect(res.body).not.toContain('Maria');
    }
    expect(s.logs.text()).not.toContain('Maria');
    expect(audits(s)).toEqual([]);
  });
});

describe('shutdown', () => {
  const MIRROR = ['crm_patients', 'crm_appointments', 'crm_treatment_plans', 'crm_balances', 'crm_providers'];
  const mirrorOf = (t: TestApp) => MIRROR.map((table) => t.db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());

  it("closing the app while a record's refresh is held ends within 2 s, and the refresh writes nothing", async () => {
    const s = await setup();
    const p = richPatient(s);
    const before = mirrorOf(s.t);
    // Were the held refresh to land, the mirror would change.
    s.mocks.store.put('patient', p.id, { ...p, email: 'changed.while.held@example.com', updated_at: new Date().toISOString() });

    s.watched.hold();
    const started = Date.now();
    const res = await get(s, `/api/patients/${p.id}`);
    const waited = Date.now() - started;
    // Served after the 2 s wait, from the mirror, which a full sync wrote moments ago.
    expect(res.statusCode).toBe(200);
    expect(waited).toBeGreaterThanOrEqual(1_900);
    expect(waited).toBeLessThan(3_500);
    expect(res.json<PatientRecord>().patient.email).toBe(p.email);
    expect(res.json<PatientRecord>().sync.fresh).toBe(true);
    expect(s.watched.overviews()).toBe(1);

    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      s.t.app.close().then(() => 'closed'),
      new Promise<string>((resolve) => (timer = setTimeout(() => resolve('still running'), 2_000))),
    ]);
    clearTimeout(timer);
    expect(outcome).toBe('closed');
    s.watched.release();
    await new Promise((r) => setTimeout(r, 100));
    expect(mirrorOf(s.t)).toEqual(before);
  });
});
