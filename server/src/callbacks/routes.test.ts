import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, testEnv, type CapturedLog, type TestApp } from '../../test/helpers.js';
import type { RoleClient } from '../connectors/client.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type CallbackHours, type ConversationRow, type CrmPatientRow } from '../contracts.js';
import { getConversation, recordInbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { PatientNote } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { bookCallback, startCallbackSweep, sweepCallbacks } from './book.js';

const TODAY = '2026-11-10'; // a Tuesday
const phx = (date: string, time: string): string => zonedInstant(date, time, PRACTICE_TIME_ZONE).toISOString();
const STAFF_PICK = { kind: 'system' } as const;

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Setup {
  t: TestApp;
  mocks: RunningMocks | null;
  admin: number;
  member: number;
  owner: string;
  adminCookie: string;
  memberCookie: string;
}

async function setup(o: { dentrix?: boolean; log?: CapturedLog } = {}): Promise<Setup> {
  setClockForTests(() => Date.parse(phx(TODAY, '10:00')));
  let mocks: RunningMocks | null = null;
  let env = testEnv();
  if (o.dentrix) {
    mocks = await startMocks({ modules: [dentrixModule] });
    const m = mocks;
    cleanups.push(() => m.close());
    env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: m.url, MOCK_DENTRIX_TOKEN: m.token('dentrix') });
  }
  const t = await buildTestApp(o.log ? { env, log: o.log.log } : { env });
  cleanups.push(() => t.cleanup());
  if (o.dentrix) {
    seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
    expect((await runFullSync(t.deps)).ok).toBe(true);
  }
  createTeam(t.db, { key: 'front_office', name: 'Front office' });
  createTeam(t.db, { key: 'billing', name: 'Billing' });
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    mocks,
    admin: admin.id,
    member: member.id,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

function call(t: TestApp, method: 'GET' | 'PUT' | 'POST', url: string, cookie: string | null, payload?: unknown): Promise<LightMyRequestResponse> {
  const opts: InjectOptions = { method, url, headers: cookie ? { cookie } : {} };
  if (payload !== undefined) opts.payload = payload as InjectOptions['payload'];
  return t.app.inject(opts);
}

let addressSeq = 0;
/** A patient thread on an invented number. */
function thread(t: TestApp, phone?: string): number {
  addressSeq += 1;
  return recordInbound(t.db, { channel: 'sms', address: phone ?? `+1480555010${addressSeq % 10}`, body: 'hello' }).conversation.id;
}

const book = (t: TestApp, conversationId: number, at: string, o: { patient_id?: string | null; phone?: string } = {}) =>
  bookCallback(
    t.deps,
    { conversation_id: conversationId, team_key: 'billing', at, phone: o.phone ?? '+16235550142', patient_id: o.patient_id ?? null, source: 'staff' },
    STAFF_PICK,
  );

const row = (t: TestApp, id: number): ConversationRow => getConversation(t.db, id) as ConversationRow;

const HOURS: CallbackHours = { teams: { billing: { days: { tue: [['13:00', '14:00']], thu: [['09:00', '09:30'], ['15:00', '16:00']] }, per_slot: 2 } }, lead_minutes: 45 };

describe('callbacks routes', () => {
  it('callback hours are admin-only to change and audited by key', async () => {
    const { t, admin, owner, adminCookie, memberCookie } = await setup();
    const audits = () => t.db.prepare("SELECT action, actor_kind, actor_id, detail FROM audit_log WHERE action = 'settings.change' ORDER BY id").all();

    expect((await call(t, 'GET', '/api/callbacks/hours', null)).statusCode).toBe(401);
    const initial = await call(t, 'GET', '/api/callbacks/hours', memberCookie);
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ teams: {}, lead_minutes: 30 });

    const refused = await call(t, 'PUT', '/api/callbacks/hours', memberCookie, HOURS);
    expect(refused.statusCode).toBe(403);
    expect((await call(t, 'GET', '/api/callbacks/hours', adminCookie)).json()).toEqual({ teams: {}, lead_minutes: 30 });

    const saved = await call(t, 'PUT', '/api/callbacks/hours', adminCookie, HOURS);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual(HOURS);
    expect((await call(t, 'GET', '/api/callbacks/hours', memberCookie)).json()).toEqual(HOURS);
    expect(audits()).toEqual([{ action: 'settings.change', actor_kind: 'staff', actor_id: admin, detail: JSON.stringify({ key: 'callback_hours' }) }]);

    // Refused: off the quarter hour, overlapping, an unknown team (never echoed), a bad lead time.
    for (const bad of [
      { ...HOURS, teams: { billing: { days: { tue: [['13:05', '14:00']] }, per_slot: 1 } } },
      { ...HOURS, teams: { billing: { days: { tue: [['13:00', '14:00'], ['13:30', '15:00']] }, per_slot: 1 } } },
      { ...HOURS, teams: { marketing_desk: { days: {}, per_slot: 1 } } },
      { ...HOURS, lead_minutes: 5 },
    ]) {
      const res = await call(t, 'PUT', '/api/callbacks/hours', adminCookie, bad);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request' });
      expect(res.body).not.toContain('marketing_desk');
    }
    expect((await call(t, 'GET', '/api/callbacks/hours', memberCookie)).json()).toEqual(HOURS);

    // The owner is an admin too.
    const cleared = await call(t, 'PUT', '/api/callbacks/hours', owner, { teams: {}, lead_minutes: 30 });
    expect(cleared.statusCode).toBe(200);
    expect(audits()).toHaveLength(2);
  });

  it("the day's callbacks list in time order", async () => {
    const { t, memberCookie, owner } = await setup();
    const a = thread(t);
    const b = thread(t);
    const late = await book(t, a, phx(TODAY, '15:00'));
    const early = await book(t, b, phx(TODAY, '09:30'));
    // 23:30 in Phoenix is already tomorrow in UTC: it is still today's.
    // A thread holds one booked callback ahead, so these are on threads of their own.
    const night = await book(t, thread(t, '+14805550177'), phx(TODAY, '23:30'));
    await book(t, b, phx('2026-11-11', '10:00'));
    await book(t, thread(t, '+14805550178'), phx('2026-11-09', '16:00'));

    const res = await call(t, 'GET', `/api/callbacks?date=${TODAY}`, memberCookie);
    expect(res.statusCode).toBe(200);
    const listed = res.json<{ callbacks: { id: number }[] }>().callbacks;
    expect(listed.map((c) => c.id)).toEqual([early.id, late.id, night.id]);
    expect(listed[0]).toEqual({
      id: early.id,
      at: phx(TODAY, '09:30'),
      team_key: 'billing',
      patient_id: null,
      conversation_id: b,
      item_id: early.item_id,
      state: 'booked',
      outcome: null,
      note_state: 'none',
      source: 'staff',
    });
    expect((await call(t, 'GET', `/api/callbacks?date=${TODAY}`, owner)).statusCode).toBe(200);
    expect((await call(t, 'GET', '/api/callbacks?date=2026-11-12', memberCookie)).json()).toEqual({ callbacks: [] });
    expect((await call(t, 'GET', '/api/callbacks', memberCookie)).statusCode).toBe(400);
    expect((await call(t, 'GET', '/api/callbacks?date=11/10/2026', memberCookie)).statusCode).toBe(400);
    expect((await call(t, 'GET', `/api/callbacks?date=${TODAY}`, null)).statusCode).toBe(401);
  });

  it('an outcome resolves the item, clears both promises and notes Dentrix; a second outcome is refused', async () => {
    const { t, mocks, member, owner, memberCookie, adminCookie } = await setup({ dentrix: true });
    const p = t.db.prepare("SELECT * FROM crm_patients WHERE status = 'active' AND phone IS NOT NULL ORDER BY id LIMIT 1").get() as CrmPatientRow;
    const id = thread(t, p.phone!);
    const at = phx(TODAY, '15:00');
    const cb = await book(t, id, at, { patient_id: p.id, phone: p.phone! });
    expect(cb.note_state).toBe('written');
    expect(row(t, cb.item_id)).toMatchObject({ promise_kind: 'callback', promise_due_at: at, status: 'open' });
    expect(row(t, id)).toMatchObject({ promise_kind: 'callback', promise_due_at: at });

    // Only a staff member records an outcome; the body is checked.
    expect((await call(t, 'POST', `/api/callbacks/${cb.id}/outcome`, owner, { outcome: 'reached' })).statusCode).toBe(403);
    expect((await call(t, 'POST', `/api/callbacks/${cb.id}/outcome`, memberCookie, { outcome: 'gone_fishing' })).statusCode).toBe(400);
    expect((await call(t, 'POST', '/api/callbacks/999999/outcome', memberCookie, { outcome: 'reached' })).statusCode).toBe(404);
    expect((await call(t, 'POST', '/api/callbacks/abc/outcome', memberCookie, { outcome: 'reached' })).statusCode).toBe(404);

    const res = await call(t, 'POST', `/api/callbacks/${cb.id}/outcome`, memberCookie, { outcome: 'no_answer' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ callback: { ...cb, state: 'done', outcome: 'no_answer' } });
    expect(t.db.prepare('SELECT done_by, outcome_note_state FROM callbacks WHERE id = ?').get(cb.id)).toEqual({ done_by: member, outcome_note_state: 'written' });
    expect(row(t, cb.item_id)).toMatchObject({ status: 'resolved', promise_kind: null, promise_due_at: null });
    expect(row(t, id).promise_kind).not.toBe('callback');

    const notes = mocks!.store.list<PatientNote>('patient_note').filter((n) => n.patient_id === p.id);
    expect(notes.map((n) => [n.text, n.category, n.author]).sort()).toEqual(
      [
        ['Billing callback today at 3:00 PM', 'callback', 'staff'],
        ['Billing callback today at 3:00 PM — no answer', 'callback', 'staff'],
      ].sort(),
    );

    const again = await call(t, 'POST', `/api/callbacks/${cb.id}/outcome`, adminCookie, { outcome: 'reached' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'callback_done' });
    expect(t.db.prepare('SELECT outcome FROM callbacks WHERE id = ?').pluck().get(cb.id)).toBe('no_answer');
  });

  it('a failed Dentrix note is retried by the sweep until written', async () => {
    const { t, mocks, memberCookie } = await setup({ dentrix: true });
    // Dentrix refuses notes while `down`: every other call goes through.
    const real = t.deps.connectors;
    let down = true;
    let attempts = 0;
    const wrap = (pms: RoleClient<'pms'>): RoleClient<'pms'> => ({
      listServerTools: (signal) => pms.listServerTools(signal),
      async call(tool, args, signal) {
        if (tool === 'add_patient_note') {
          attempts += 1;
          if (down) return { ok: false, code: 'unavailable' };
        }
        return pms.call(tool, args, signal);
      },
    });
    const flaky: ConnectorRegistry = {
      forRole(role) {
        const client = real.forRole(role);
        if (role !== 'pms' || client === null) return client;
        return wrap(client as RoleClient<'pms'>) as typeof client;
      },
      status: () => real.status(),
      reload: () => real.reload(),
      close: () => real.close(),
    };
    t.deps.connectors = flaky;

    const p = t.db.prepare("SELECT * FROM crm_patients WHERE status = 'active' AND phone IS NOT NULL ORDER BY id LIMIT 1").get() as CrmPatientRow;
    const id = thread(t, p.phone!);
    const cb = await book(t, id, phx(TODAY, '15:00'), { patient_id: p.id, phone: p.phone! });
    expect(cb.note_state).toBe('pending');
    expect((await call(t, 'POST', `/api/callbacks/${cb.id}/outcome`, memberCookie, { outcome: 'voicemail' })).statusCode).toBe(200);
    const states = () => t.db.prepare('SELECT note_state, outcome_note_state FROM callbacks WHERE id = ?').get(cb.id);
    expect(states()).toEqual({ note_state: 'pending', outcome_note_state: 'pending' });

    // An open offer whose slots have all started expires in the same round.
    const stamp = phx(TODAY, '10:00');
    t.db
      .prepare("INSERT INTO callback_offers (conversation_id, team_key, slots, lang, phone, state, created_at, updated_at) VALUES (?, 'billing', ?, 'en', ?, 'open', ?, ?)")
      .run(id, JSON.stringify([phx(TODAY, '09:00'), phx(TODAY, '09:15')]), p.phone, stamp, stamp);
    t.db
      .prepare("INSERT INTO callback_offers (conversation_id, team_key, slots, lang, phone, state, created_at, updated_at) VALUES (?, 'billing', ?, 'en', ?, 'open', ?, ?)")
      .run(id, JSON.stringify([phx(TODAY, '09:45'), phx(TODAY, '13:00')]), p.phone, stamp, stamp);

    expect(await sweepCallbacks(t.deps)).toEqual({ expired: 1, written: 0 });
    expect(states()).toEqual({ note_state: 'pending', outcome_note_state: 'pending' });
    expect(t.db.prepare('SELECT state FROM callback_offers ORDER BY id').pluck().all()).toEqual(['expired', 'open']);

    // Dentrix is back: the running sweep writes both notes, each once, with its own key.
    down = false;
    const sweep = startCallbackSweep(t.deps, { intervalMs: 20 });
    cleanups.push(() => sweep.stop());
    const until = Date.now() + 5_000;
    while ((states() as { outcome_note_state: string }).outcome_note_state !== 'written' && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    await sweep.stop();
    expect(states()).toEqual({ note_state: 'written', outcome_note_state: 'written' });
    const before = attempts;
    expect(await sweepCallbacks(t.deps)).toEqual({ expired: 0, written: 0 });
    expect(attempts).toBe(before);
    expect(mocks!.store.list<PatientNote>('patient_note').filter((n) => n.patient_id === p.id).map((n) => n.text).sort()).toEqual([
      'Billing callback today at 3:00 PM',
      'Billing callback today at 3:00 PM — left a voicemail',
    ]);
  });
  // FD-65 (FD-32's F3): a sweep round writes at most 50 notes, so older notes that keep failing must not starve newer ones.
  it('the sweep reaches a newer pending note when older ones keep failing', async () => {
    const { t } = await setup({ dentrix: true });
    // Dentrix refuses every note but `allow`'s: a failed note is stamped, so the next round reaches the rows behind it.
    const real = t.deps.connectors;
    let allow: string | null = null;
    const flaky: ConnectorRegistry = {
      forRole(role) {
        const client = real.forRole(role);
        if (role !== 'pms' || client === null) return client;
        const pms = client as RoleClient<'pms'>;
        const wrapped: RoleClient<'pms'> = {
          listServerTools: (signal) => pms.listServerTools(signal),
          async call(tool, args, signal) {
            if (tool === 'add_patient_note' && (args as { idempotency_key: string }).idempotency_key !== allow) return { ok: false, code: 'unavailable' };
            return pms.call(tool, args, signal);
          },
        };
        return wrapped as typeof client;
      },
      status: () => real.status(),
      reload: () => real.reload(),
      close: () => real.close(),
    };
    t.deps.connectors = flaky;

    const p = t.db.prepare("SELECT * FROM crm_patients WHERE status = 'active' AND phone IS NOT NULL ORDER BY id LIMIT 1").get() as CrmPatientRow;
    const ids: number[] = [];
    for (let i = 0; i < 51; i += 1) {
      const conv = recordInbound(t.db, { channel: 'sms', address: `+1602555${String(2000 + i)}`, body: 'hello' }).conversation.id;
      ids.push((await book(t, conv, phx(TODAY, '15:00'), { patient_id: p.id, phone: p.phone! })).id);
    }
    const newest = ids[50]!;
    allow = `callback:${newest}`;
    const noteState = (id: number) => t.db.prepare('SELECT note_state FROM callbacks WHERE id = ?').pluck().get(id);
    expect(t.db.prepare("SELECT count(*) FROM callbacks WHERE note_state = 'pending'").pluck().get()).toBe(51);

    // The practice clock moves a minute between rounds, as the real sweep's does.
    let nowMs = Date.parse(phx(TODAY, '10:00'));
    setClockForTests(() => nowMs);
    nowMs += 60_000;
    expect((await sweepCallbacks(t.deps)).written).toBe(0); // the first 50 fail
    expect(noteState(newest)).toBe('pending');
    nowMs += 60_000;
    expect((await sweepCallbacks(t.deps)).written).toBe(1); // the one that never got a turn goes first
    expect(noteState(newest)).toBe('written');
  });

  // FD-65 (FD-32's F3): with no Dentrix connection no row can be written, so a round is one line, not one per row.
  it('with no pms connector the sweep logs one line a round, not one per row', async () => {
    const log = captureLogger();
    const { t } = await setup({ log });
    for (let i = 0; i < 3; i += 1) {
      const conv = recordInbound(t.db, { channel: 'sms', address: `+1602555${String(2100 + i)}`, body: 'hello' }).conversation.id;
      await book(t, conv, phx(TODAY, '15:00'), { patient_id: `pt-${i}`, phone: '+16025552199' });
    }
    // Each booking's own first try warns once.
    expect(log.lines().filter((l) => l.msg === 'callback note not written')).toHaveLength(3);
    const before = log.lines().length;

    expect(await sweepCallbacks(t.deps)).toEqual({ expired: 0, written: 0 });
    expect(await sweepCallbacks(t.deps)).toEqual({ expired: 0, written: 0 });
    const round = log.lines().slice(before);
    expect(round.map((l) => [l.msg, l.code, l.pending])).toEqual([
      ['callback sweep', 'no_pms', 3],
      ['callback sweep', 'no_pms', 3],
    ]);
    expect(t.db.prepare("SELECT count(*) FROM callbacks WHERE note_state = 'pending'").pluck().get()).toBe(3);
  });
});
