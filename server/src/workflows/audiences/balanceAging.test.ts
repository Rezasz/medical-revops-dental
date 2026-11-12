import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addCrmPatient,
  authCookie,
  buildTestApp,
  freezeClock,
  makeDeps,
  seedAgent,
  testCadence,
  tmpDb,
  type TestApp,
  type TmpDb,
} from '../../../test/helpers.js';
import { createTeam } from '../../conversations/teams.js';
import { setOutreachPaused } from '../../gate/gate.js';
import type { CadenceSettings, WorkflowPreview } from '../../contracts.js';
import type { ConnectorRegistry } from '../../connectors/registry.js';
import type { ConnectorErrorCode, RoleClient } from '../../connectors/client.js';
import type { ConnectorRole } from '../../connectors/roles.js';
import type { Db } from '../../db/index.js';
import type { PaymentLink } from '../../integrations/contracts/pms.js';
import { enrolment } from '../cadence.js';
import { checkRunExits, getRun, startRun } from '../runs.js';
import { insertWorkflow } from '../store.js';
import type { RunRecord, WorkflowRecord } from '../types.js';
import { BUCKETS, balanceAging } from './balanceAging.js';

// Tuesday 2026-11-10 10:00 in Phoenix; the practice date is the 10th.
const NOW_ISO = '2026-11-10T17:00:00.000Z';
const NOW = new Date(NOW_ISO);
const TODAY = '2026-11-10';

let restore: (() => void) | null = null;
let t: TmpDb | null = null;
let app: TestApp | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.cleanup();
  app = null;
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

function open(): Db {
  restore = freezeClock(NOW_ISO);
  t = tmpDb();
  return t.db;
}

interface Buckets {
  d0?: number;
  d31?: number;
  d61?: number;
  d90?: number;
  total?: number;
  as_of?: string;
}
/** A balance written straight into the mirror, in cents. The total is the buckets' sum unless it is given. */
function balance(db: Db, patient: string, b: Buckets): void {
  const { d0 = 0, d31 = 0, d61 = 0, d90 = 0 } = b;
  db.prepare(
    `INSERT OR REPLACE INTO crm_balances (patient_id, as_of, total_cents, d0_30, d31_60, d61_90, d90_plus, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(patient, b.as_of ?? '2026-11-09', b.total ?? d0 + d31 + d61 + d90, d0, d31, d61, d90, NOW_ISO);
}

let phone = 10;
function patient(db: Db, id: string, o: { status?: 'active' | 'inactive'; first_name?: string; preferred_language?: 'en' | 'es' } = {}): void {
  phone += 1;
  addCrmPatient(db, { id, phone: `+160255501${phone}`, ...o });
}

const ids = (db: Db, params: Record<string, unknown> = {}): string[] => balanceAging.members(db, balanceAging.parse(params), NOW).map((m) => m.subject_id);

/** The mirror's balances for one table of invented patients: each name says what it is. */
function dataset(db: Db): void {
  for (const id of ['p_a90', 'p_b61', 'p_c31', 'p_d30', 'p_e_small', 'p_f_edge', 'p_g_under', 'p_i_none', 'p_j_zero', 'p_k_total_only', 'p_l_mixed', 'p_m_90small']) patient(db, id);
  patient(db, 'p_h_inactive', { status: 'inactive' });
  patient(db, 'p_n_es', { first_name: 'Quill', preferred_language: 'es' });
  balance(db, 'p_a90', { d90: 6000 });
  balance(db, 'p_b61', { d61: 3000 });
  balance(db, 'p_c31', { d31: 4000 });
  balance(db, 'p_d30', { d0: 9000 });
  balance(db, 'p_e_small', { d31: 2000 }); // $20: under the default $25
  balance(db, 'p_f_edge', { d31: 2500 }); // exactly $25
  balance(db, 'p_g_under', { d31: 2499 });
  balance(db, 'p_h_inactive', { d90: 9000 });
  balance(db, 'p_j_zero', {});
  balance(db, 'p_k_total_only', { total: 5000 }); // a total with nothing in any bucket is nothing to age
  balance(db, 'p_l_mixed', { d0: 1000, d61: 2000 });
  balance(db, 'p_m_90small', { d90: 1000 });
  balance(db, 'p_n_es', { d31: 5000 });
}

describe('the balance_aging audience', () => {
  it('members by oldest bucket and minimum, 90+ days first', () => {
    const db = open();
    dataset(db);
    // The defaults: the 31-60 day bucket or older, and at least $25. Oldest first (rank), then by id.
    expect(ids(db)).toEqual(['p_a90', 'p_b61', 'p_l_mixed', 'p_c31', 'p_f_edge', 'p_n_es']);
    // Each bucket moves its own edge.
    expect(ids(db, { min_bucket: 'd0_30' })).toEqual(['p_a90', 'p_b61', 'p_l_mixed', 'p_c31', 'p_d30', 'p_f_edge', 'p_n_es']);
    expect(ids(db, { min_bucket: 'd31_60' })).toEqual(ids(db));
    expect(ids(db, { min_bucket: 'd61_90' })).toEqual(['p_a90', 'p_b61', 'p_l_mixed']);
    expect(ids(db, { min_bucket: 'd90_plus' })).toEqual(['p_a90']);
    // The minimum is in dollars and the mirror's cents: $25 is 2,500 cents, in at the edge and out one cent under.
    expect(ids(db, { min_dollars: 0 })).toEqual(['p_a90', 'p_m_90small', 'p_b61', 'p_l_mixed', 'p_c31', 'p_e_small', 'p_f_edge', 'p_g_under', 'p_n_es']);
    expect(ids(db, { min_dollars: 60 })).toEqual(['p_a90']);
    expect(ids(db, { min_dollars: 61 })).toEqual([]);
    expect(ids(db, { min_dollars: 10_000, min_bucket: 'd0_30' })).toEqual([]);
    // Both together.
    expect(ids(db, { min_bucket: 'd90_plus', min_dollars: 0 })).toEqual(['p_a90', 'p_m_90small']);

    // The oldest part decides the rank: 90+ is 0, 61-90 is 1, anything younger is 2.
    const rank = Object.fromEntries(balanceAging.members(db, balanceAging.parse({ min_bucket: 'd0_30', min_dollars: 0 }), NOW).map((m) => [m.subject_id, m.rank]));
    expect(rank).toMatchObject({ p_a90: 0, p_m_90small: 0, p_b61: 1, p_l_mixed: 1, p_c31: 2, p_d30: 2, p_e_small: 2 });
    // The only members of the default audience are active patients with a row.
    expect(ids(db, { min_bucket: 'd0_30', min_dollars: 0 })).not.toContain('p_h_inactive');
    expect(ids(db, { min_bucket: 'd0_30', min_dollars: 0 })).not.toContain('p_i_none');
    expect(ids(db, { min_bucket: 'd0_30', min_dollars: 0 })).not.toContain('p_j_zero');
    expect(ids(db, { min_bucket: 'd0_30', min_dollars: 0 })).not.toContain('p_k_total_only');
  });

  it('a member is one patient with one balance episode, anchored on the practice date it first matched', () => {
    const db = open();
    dataset(db);
    const member = balanceAging.members(db, balanceAging.parse({}), NOW).find((m) => m.subject_id === 'p_n_es');
    expect(member).toEqual({ subject_id: 'p_n_es', patient_id: 'p_n_es', conversation_id: null, audience_ref: 'balance', anchor: TODAY, rank: 2, first_name: 'Quill', language: 'es' });
    // 02:00 UTC on the 11th is still the 10th in Phoenix: the practice clock, not the server's date.
    const late = new Date('2026-11-11T02:00:00.000Z');
    expect(new Set(balanceAging.members(db, balanceAging.parse({}), late).map((m) => m.anchor))).toEqual(new Set([TODAY]));
    const next = new Date('2026-11-11T07:00:00.000Z');
    expect(new Set(balanceAging.members(db, balanceAging.parse({}), next).map((m) => m.anchor))).toEqual(new Set(['2026-11-11']));
    expect(balanceAging).toMatchObject({ key: 'balance_aging', kind: 'balance', subject: 'patient', anchor: 'date', goal: 'paid', reply_scenario: 'balance_reply', fields: ['pay_link'] });
  });

  it('members is one query whose values are bound, never written into the SQL', () => {
    const db = open();
    dataset(db);
    const prepared: string[] = [];
    const real = db.prepare.bind(db) as (sql: string) => unknown;
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      prepared.push(sql);
      return real(sql);
    }) as typeof db.prepare);
    balanceAging.members(db, balanceAging.parse({ min_bucket: 'd61_90', min_dollars: 777 }), NOW);
    expect(prepared).toHaveLength(1);
    const sql = prepared[0] as string;
    expect(sql).not.toMatch(/77700|777|2026-11|d61_90'|'d/);
    expect(sql).toMatch(/:\w+/);
  });

  it('a part payment keeps the run; zero or no row is paid', () => {
    const db = open();
    patient(db, 'p_pay');
    balance(db, 'p_pay', { d90: 8000, d31: 2000 });
    const inserted = insertWorkflow(db, { key: 'wf_balance', name: 'Balance', description: '', pattern: 'cadence', kind: 'balance', status: 'on', seeded: false, banner: null }, testCadence({ audience: { key: 'balance_aging', params: {} } }), { kind: 'system' });
    const wf: WorkflowRecord<CadenceSettings> = { ...inserted, settings: testCadence({ audience: { key: 'balance_aging', params: {} } }) };
    const enrol = (): number[] =>
      enrolment(db, wf, balanceAging, NOW).eligible.map((e) => startRun(db, wf.id, 'patient', e.member, e.start, NOW)).filter((n): n is number => n !== null);

    const [first] = enrol();
    expect(first).toBeDefined();
    const run = getRun(db, first as number) as RunRecord & { id: number };
    expect(run).toMatchObject({ audience_ref: 'balance', anchor: TODAY, state: 'active' });
    expect(enrol()).toEqual([]); // the same episode: nothing new

    // A part payment, down to $5 (under the $25 that enrolled it): the balance is still owed, so the run goes on.
    balance(db, 'p_pay', { d90: 500 });
    expect(balanceAging.stillMatches(db, balanceAging.parse({}), run, NOW)).toBe(true);
    expect(balanceAging.goalMet(db, run, NOW)).toBeNull();
    expect(checkRunExits(db, wf, balanceAging, run.id, NOW)).toBe('active');
    expect(getRun(db, run.id)).toMatchObject({ state: 'active', goal: null, audience_ref: 'balance' });

    // Paid in full: the row still there with zero in it. The goal's time is the mirror's as_of, in practice time.
    balance(db, 'p_pay', { as_of: '2026-11-11' });
    expect(balanceAging.stillMatches(db, balanceAging.parse({}), run, NOW)).toBe(false);
    expect(balanceAging.goalMet(db, run, NOW)).toEqual({ ref: 'balance', at: '2026-11-11T07:00:00.000Z' });
    expect(checkRunExits(db, wf, balanceAging, run.id, NOW)).toBe('exited');
    expect(getRun(db, run.id)).toMatchObject({ state: 'exited', exit_reason: 'paid', goal: 'paid', goal_ref: 'balance', goal_at: '2026-11-11T07:00:00.000Z' });
    // Its episode is over and the audience_ref is free: a later balance is a new run.
    balance(db, 'p_pay', { d61: 7000 });
    const [second] = enrol();
    expect(second).toBeDefined();
    expect(second).not.toBe(run.id);
    expect(getRun(db, second as number)).toMatchObject({ audience_ref: 'balance', state: 'active', goal: null });

    // No row at all is paid too: Dentrix dropped the balance, and the mirror with it.
    const again = getRun(db, second as number) as RunRecord;
    db.prepare('DELETE FROM crm_balances WHERE patient_id = ?').run('p_pay');
    expect(balanceAging.goalMet(db, again, NOW)).toEqual({ ref: 'balance', at: NOW_ISO });
    expect(balanceAging.stillMatches(db, balanceAging.parse({}), again, NOW)).toBe(false);
    expect(checkRunExits(db, wf, balanceAging, again.id, NOW)).toBe('exited');
    expect(getRun(db, again.id)).toMatchObject({ state: 'exited', exit_reason: 'paid', goal: 'paid' });
  });

  it('a patient who is no longer active ends the run as not eligible', () => {
    const db = open();
    patient(db, 'p_gone');
    balance(db, 'p_gone', { d90: 8000 });
    const run: RunRecord = { id: 1, workflow_id: 1, workflow_key: 'balance_reminders', subject_kind: 'patient', subject_id: 'p_gone', patient_id: 'p_gone', conversation_id: null, audience_ref: 'balance', anchor: TODAY, state: 'active', created_at: NOW_ISO, last_sent_at: null, ended_at: null };
    expect(balanceAging.stillMatches(db, balanceAging.parse({}), run, NOW)).toBe(true);
    db.prepare("UPDATE crm_patients SET status = 'inactive' WHERE id = 'p_gone'").run();
    expect(balanceAging.stillMatches(db, balanceAging.parse({}), run, NOW)).toBe(false);
    expect(balanceAging.goalMet(db, run, NOW)).toBeNull();
  });

  it('params outside their ranges are refused, and the form says what each one is', () => {
    expect(balanceAging.parse({})).toEqual({ min_bucket: 'd31_60', min_dollars: 25 });
    expect(balanceAging.parse({ min_bucket: 'd90_plus', min_dollars: 10_000 })).toEqual({ min_bucket: 'd90_plus', min_dollars: 10_000 });
    expect(balanceAging.parse({ min_dollars: 0 })).toEqual({ min_bucket: 'd31_60', min_dollars: 0 });
    for (const bad of [{ min_dollars: 10_001 }, { min_dollars: -1 }, { min_dollars: 1.5 }, { min_dollars: '25' }, { min_bucket: 'd91_plus' }, { min_bucket: 'any' }, { min_bucket: null }, { dollars: 25 }]) {
      expect(() => balanceAging.parse(bad), JSON.stringify(bad)).toThrow();
    }
    expect(BUCKETS).toEqual(['d0_30', 'd31_60', 'd61_90', 'd90_plus']);
    expect(balanceAging.params).toEqual([
      {
        name: 'min_bucket',
        label: 'Oldest part of the balance at least',
        type: 'enum',
        options: [
          { value: 'd0_30', label: 'Any age' },
          { value: 'd31_60', label: '31+ days' },
          { value: 'd61_90', label: '61+ days' },
          { value: 'd90_plus', label: '90+ days' },
        ],
        default: 'd31_60',
      },
      { name: 'min_dollars', label: 'Balance at least ($)', type: 'int', min: 0, max: 10_000, default: 25 },
    ]);
  });
});

// ───────────── the pay link: a pms connector's tool, asked per send ─────────────

interface Call {
  tool: string;
  args: Record<string, unknown>;
  signal: AbortSignal | undefined;
}
type Answer = { ok: true; value: { link: PaymentLink } } | { ok: false; code: ConnectorErrorCode } | 'throw';

/** A registry holding a pms client that records its calls and answers from a script (the last answer repeats). */
function registry(answers: Answer[], calls: Call[]): ConnectorRegistry {
  let n = 0;
  const client: RoleClient<'pms'> = {
    call: (async (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => {
      calls.push({ tool, args, signal });
      const answer = answers[Math.min(n, answers.length - 1)] as Answer;
      n += 1;
      if (answer === 'throw') throw new TypeError('https://pay.example.com/secret p_run network detail');
      return answer;
    }) as unknown as RoleClient<'pms'>['call'],
    listServerTools: async () => [],
  };
  return {
    forRole: <R extends ConnectorRole>(role: R) => (role === 'pms' ? (client as unknown as RoleClient<R>) : null),
    status: () => [],
    reload: () => {},
    close: async () => {},
  };
}
const none: ConnectorRegistry = { forRole: () => null, status: () => [], reload: () => {}, close: async () => {} };

const okLink = (url: string): Answer => ({ ok: true, value: { link: { url, expires_at: '2026-11-24T17:00:00.000Z' } } });
const URL_OK = 'https://pay.example.com/dentrix/pay/abc123';

function run(over: Partial<RunRecord> = {}): RunRecord {
  return { id: 42, workflow_id: 1, workflow_key: 'balance_reminders', subject_kind: 'patient', subject_id: 'p_run', patient_id: 'p_run', conversation_id: null, audience_ref: 'balance', anchor: TODAY, state: 'active', created_at: NOW_ISO, last_sent_at: null, ended_at: null, ...over };
}

describe('the balance_aging pay link', () => {
  it("asks the patient's own link for each send, with a key that is the run and its last send", async () => {
    restore = freezeClock(NOW_ISO);
    const calls: Call[] = [];
    const { deps, tmp } = makeDeps({ connectors: registry([okLink(URL_OK)], calls) });
    t = tmp;
    const field = balanceAging.fieldValues;
    expect(field).toBeDefined();

    const first = await (field as NonNullable<typeof field>)(deps, run(), new AbortController().signal);
    expect(first).toEqual({ pay_link: URL_OK });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tool: 'create_payment_link', args: { patient_id: 'p_run', idempotency_key: 'paylink:42:start' } });
    // Nothing but the patient and the key goes to the PMS: no amount.
    expect(Object.keys(calls[0]?.args ?? {}).sort()).toEqual(['idempotency_key', 'patient_id']);

    // A retry of the same step is the same key; the next step, after a send, is another.
    await (field as NonNullable<typeof field>)(deps, run(), new AbortController().signal);
    expect(calls[1]?.args.idempotency_key).toBe('paylink:42:start');
    await (field as NonNullable<typeof field>)(deps, run({ last_sent_at: '2026-11-10T17:00:05.000Z' }), new AbortController().signal);
    expect(calls[2]?.args.idempotency_key).toBe('paylink:42:2026-11-10T17:00:05.000Z');
    await (field as NonNullable<typeof field>)(deps, run({ id: 43 }), new AbortController().signal);
    expect(calls[3]?.args.idempotency_key).toBe('paylink:43:start');
  });

  it("the call is tied to the tick's signal and cut off at 5 seconds", async () => {
    restore = freezeClock(NOW_ISO);
    const calls: Call[] = [];
    const { deps, tmp } = makeDeps({ connectors: registry([okLink(URL_OK)], calls) });
    t = tmp;
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const tick = new AbortController();
    await (balanceAging.fieldValues as NonNullable<typeof balanceAging.fieldValues>)(deps, run(), tick.signal);
    expect(timeout).toHaveBeenCalledWith(5000);
    const given = calls[0]?.signal as AbortSignal;
    expect(given.aborted).toBe(false);
    tick.abort();
    expect(given.aborted).toBe(true);
  });

  it('an answer that is not a plain http(s) link of at most 200 characters throws, and the error holds no link and no patient', async () => {
    restore = freezeClock(NOW_ISO);
    const field = balanceAging.fieldValues as NonNullable<typeof balanceAging.fieldValues>;
    // What the field throws, or what it answers.
    const ask = async (answers: Answer[]): Promise<unknown> => {
      const { deps, tmp } = makeDeps({ connectors: registry(answers, []) });
      try {
        return await field(deps, run(), new AbortController().signal);
      } catch (err) {
        return err;
      } finally {
        tmp.cleanup();
      }
    };
    const long = `https://pay.example.com/${'a'.repeat(200 - 'https://pay.example.com/'.length + 1)}`;
    expect(long).toHaveLength(201);
    const edge = `https://pay.example.com/${'a'.repeat(200 - 'https://pay.example.com/'.length)}`;
    expect(edge).toHaveLength(200);
    expect(await ask([okLink(edge)])).toEqual({ pay_link: edge });
    expect(await ask([okLink('http://pay.example.com/p/1')])).toEqual({ pay_link: 'http://pay.example.com/p/1' });

    const bad: [string, Answer][] = [
      ['a link of 201 characters', okLink(long)],
      ['an ftp link', okLink('ftp://pay.example.com/dentrix/pay/abc')],
      ['a javascript link', okLink('javascript:alert(document.cookie)')],
      ['a link with a space', okLink('https://pay.example.com/dentrix/pay/a b')],
      ['a link with a newline', okLink('https://pay.example.com/dentrix/pay/a\nb')],
      ['an empty link', okLink('')],
      ['a connector error', { ok: false, code: 'unavailable' }],
      ['a timeout', { ok: false, code: 'timeout' }],
      ['a throw from the client', 'throw'],
    ];
    for (const [label, answer] of bad) {
      const err = await ask([answer]);
      expect(err, label).toBeInstanceOf(Error);
      const text = `${(err as Error).name} ${(err as Error).message} ${(err as Error).stack ?? ''}`;
      expect(text, label).not.toMatch(/pay\.example\.com|javascript|p_run|http/i);
    }
    // No pms connector at all is a failed send as well.
    const { deps, tmp } = makeDeps({ connectors: none });
    t = tmp;
    await expect(field(deps, run(), new AbortController().signal)).rejects.toThrow(/pay link/);
  });
});

// ───────────── without a pms connector the workflow cannot be switched on ─────────────

describe('the pay_link field and the pms connector', () => {
  it('pay_link is unavailable without a pms connector, so switching on is refused', async () => {
    restore = freezeClock(NOW_ISO);
    const noPms = makeDeps({ connectors: none });
    t = noPms.tmp;
    expect(balanceAging.unavailableFields?.(noPms.deps)).toEqual(['pay_link']);
    t.cleanup();
    t = null;
    const withPms = makeDeps({ connectors: registry([okLink(URL_OK)], []) });
    t = withPms.tmp;
    expect(balanceAging.unavailableFields?.(withPms.deps)).toEqual([]);
    t.cleanup();
    t = null;

    // Through the real routes and the engine's default audiences: the app has no connector, so a cadence whose texts
    // use {pay_link} is refused, whatever the preview token.
    app = await buildTestApp();
    const { db } = app;
    createTeam(db, { key: 'billing', name: 'Billing' });
    setOutreachPaused(db, false);
    const admin = seedAgent(db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
    const cookie = authCookie(app.app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
    const settings = testCadence({
      audience: { key: 'balance_aging', params: {} },
      steps: [{ id: 's1', timing: { day: 1 }, kind: 'message', channel: 'sms', template: 'Hi {first_name}, pay at {pay_link}. Reply STOP to opt out.' }],
    });
    insertWorkflow(db, { key: 'wf_balance', name: 'Balance', description: '', pattern: 'cadence', kind: 'balance', status: 'off', seeded: false, banner: null }, settings, { kind: 'system' });
    let n = 0;
    const call = async (method: 'POST', url: string, payload: unknown) => {
      n += 1;
      const res = await (app as TestApp).app.inject({ method, url, headers: { cookie }, payload: payload as object, remoteAddress: `10.50.0.${n}` });
      return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
    };
    const preview = await call('POST', '/api/workflows/wf_balance/preview', {});
    expect(preview.status).toBe(200);
    const p = preview.body.preview as WorkflowPreview;
    expect(p.unavailable_fields).toEqual(['pay_link']);
    const on = await call('POST', '/api/workflows/wf_balance/status', { status: 'on', preview_token: p.token });
    expect(on.body).toEqual({ error: 'field_unavailable', fields: ['pay_link'] });
    expect(db.prepare("SELECT status FROM workflows WHERE key = 'wf_balance'").pluck().get()).toBe('off');
  });
});
