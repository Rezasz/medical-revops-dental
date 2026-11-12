import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, captureLogger, freezeClock, makeDeps, testCadence, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ArAgingBody } from '../contracts.js';
import type { Db } from '../db/core.js';
import { startRun } from '../workflows/runs.js';
import { insertWorkflow } from '../workflows/store.js';
import { arAgingReport } from './arAging.js';
import { prepareReport } from './engine.js';
import { getRun } from './store.js';

// Monday 2026-11-16 07:30 practice time (UTC-7, no daylight saving): the contract's time. A week earlier is Monday 11-09.
const MON = '2026-11-16T14:30:00.000Z';
const WEEK_BEFORE = '2026-11-09T14:30:00.000Z';
const YESTERDAY = '2026-11-15T14:30:00.000Z';
const TODAY = '2026-11-16';

let restore: (() => void) | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let cap: CapturedLog;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  restore?.();
  restore = undefined;
});

interface Rig {
  deps: TestDeps;
  db: Db;
  balanceWf: number;
  recallWf: number;
}

function rig(): Rig {
  restore = freezeClock(MON);
  cap = captureLogger();
  made = makeDeps({ log: cap.log });
  const { deps } = made;
  const wf = (key: string, kind: 'balance' | 'recall'): number =>
    insertWorkflow(deps.db, { key, name: `Name of ${key}`, description: '', pattern: 'cadence', kind, status: 'on', seeded: false, banner: null }, testCadence({ audience: { key: 'balance_aging', params: {} } }), { kind: 'system' }).id;
  return { deps, db: deps.db, balanceWf: wf('balance_reminders', 'balance'), recallWf: wf('recall', 'recall') };
}

let phone = 0;
interface Owed {
  d0_30?: number;
  d31_60?: number;
  d61_90?: number;
  d90_plus?: number;
}
/** An invented patient with a balance in the mirror; the total is the sum of the buckets. */
function balance(r: Rig, id: string, o: Owed, first?: string): void {
  if (!r.db.prepare('SELECT 1 FROM crm_patients WHERE id = ?').get(id)) {
    phone += 1;
    addCrmPatient(r.db, { id, first_name: first ?? `Pat${phone}`, phone: `+16025550${String(100 + phone).slice(-3)}` });
  }
  const b = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, ...o };
  r.db
    .prepare('INSERT INTO crm_balances (patient_id, as_of, total_cents, d0_30, d31_60, d61_90, d90_plus, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, TODAY, b.d0_30 + b.d31_60 + b.d61_90 + b.d90_plus, b.d0_30, b.d31_60, b.d61_90, b.d90_plus, MON);
}

const prepare = async (r: Rig, at: string): Promise<ArAgingBody> => (await prepareReport(r.deps, 'ar_aging', new Date(at), new AbortController().signal, [arAgingReport])).body as ArAgingBody;
const build = async (r: Rig, at = MON): Promise<ArAgingBody> => (await arAgingReport.build(r.deps, new Date(at), new AbortController().signal)).body;
const cents = (b: ArAgingBody): Record<string, number> => Object.fromEntries(b.buckets.map((x) => [x.bucket, x.cents]));
const changes = (b: ArAgingBody): Record<string, number | null> => Object.fromEntries(b.buckets.map((x) => [x.bucket, x.change_cents]));

describe('AR aging', () => {
  it('buckets sum the mirror balances; change against the report a week before, null without one', async () => {
    const r = rig();
    // The mirror as it stood on 11-09, 11-15 and today. Only the report of exactly seven days earlier is the comparison.
    balance(r, 'p_ar1', { d0_30: 12_000, d31_60: 25_000, d61_90: 20_000 });
    await prepare(r, WEEK_BEFORE);
    r.db.prepare('UPDATE crm_balances SET d0_30 = 9999900, total_cents = 9999900').run();
    await prepare(r, YESTERDAY);
    r.db.prepare('DELETE FROM crm_balances').run();

    balance(r, 'p_ar1', { d0_30: 10_000, d31_60: 20_000 });
    balance(r, 'p_ar2', { d31_60: 5_000, d61_90: 15_000, d90_plus: 40_000 });
    balance(r, 'p_ar3', { d0_30: 7_000 });
    // A paid-up account is no account in any bucket.
    balance(r, 'p_ar4', {});

    const body = await prepare(r, MON);
    expect(body.as_of).toBe(TODAY);
    expect(body.buckets.map((b) => b.bucket)).toEqual(['d0_30', 'd31_60', 'd61_90', 'd90_plus']);
    expect(cents(body)).toEqual({ d0_30: 17_000, d31_60: 25_000, d61_90: 15_000, d90_plus: 40_000 });
    expect(body.buckets.map((b) => b.accounts)).toEqual([2, 2, 1, 1]);
    expect(body.total_cents).toBe(97_000);
    // Against 11-09: 12000 → 17000, 25000 → 25000, 20000 → 15000, 0 → 40000. Yesterday's report is not the comparison.
    expect(changes(body)).toEqual({ d0_30: 5_000, d31_60: 0, d61_90: -5_000, d90_plus: 40_000 });

    // Without a report seven days before (the earlier ones are gone, one from eight days before stays), every change is null, not 0.
    r.db.prepare("DELETE FROM report_runs WHERE workflow_key = 'ar_aging' AND day = '2026-11-09'").run();
    r.db.prepare("UPDATE report_runs SET day = '2026-11-08' WHERE workflow_key = 'ar_aging' AND day = '2026-11-15'").run();
    const alone = await build(r);
    expect(changes(alone)).toEqual({ d0_30: null, d31_60: null, d61_90: null, d90_plus: null });
    expect(cents(alone)).toEqual(cents(body));
  });

  it('the oldest 20 by 90+ then total', async () => {
    const r = rig();
    // The biggest balance owes nothing past 90 days, so it ranks after every account that does.
    balance(r, 'p_big', { d0_30: 900_000 });
    for (let i = 0; i < 22; i += 1) balance(r, `p_o${String(i).padStart(2, '0')}`, { d90_plus: 1_000 + i * 10, d0_30: 4_000 });
    // Two accounts tie at the top on 90+: the larger total first.
    balance(r, 'p_tie_small', { d90_plus: 5_000, d0_30: 2_000 });
    balance(r, 'p_tie_large', { d90_plus: 5_000, d0_30: 3_000 });
    // A paid-up account is never listed.
    balance(r, 'p_paid', {});
    // Follow-up: a balance run is "in reminders"; another workflow's run is not.
    const run = (wf: number, patient: string): void => {
      startRun(r.db, wf, 'patient', { subject_id: patient, patient_id: patient, conversation_id: null, audience_ref: 'balance', anchor: TODAY, rank: 0, first_name: 'Quill', language: 'en' }, { step_id: 's1', due_at: new Date(MON), passed_offset: null }, new Date(MON));
    };
    run(r.balanceWf, 'p_tie_large');
    run(r.recallWf, 'p_tie_small');

    const body = await build(r);
    expect(body.oldest).toHaveLength(20);
    expect(body.oldest.map((o) => o.patient_id)).toEqual([
      'p_tie_large',
      'p_tie_small',
      ...Array.from({ length: 18 }, (_, i) => `p_o${String(21 - i).padStart(2, '0')}`),
    ]);
    expect(body.oldest[0]).toEqual({ patient_id: 'p_tie_large', patient_name: null, total_cents: 8_000, d90_plus_cents: 5_000, in_workflow: true });
    expect(body.oldest[1]).toMatchObject({ total_cents: 7_000, d90_plus_cents: 5_000, in_workflow: false });
    expect(body.oldest.filter((o) => o.in_workflow)).toHaveLength(1);
    expect(body.oldest.map((o) => o.patient_id)).not.toContain('p_big');
    // The cap leaves nobody out of the buckets.
    expect(body.buckets.find((b) => b.bucket === 'd90_plus')).toMatchObject({ accounts: 24 });
  });

  it('the push line carries no amount', async () => {
    const r = rig();
    balance(r, 'p_ar1', { d90_plus: 1_240_000, d0_30: 3_300_000 }, 'Zephyrine');
    const body = arAgingReport.named(r.db, await build(r));
    expect(body.oldest[0]?.patient_name).toBe('Zephyrine Testperson');
    const line = arAgingReport.pushLine(body);
    expect(line).toBe('AR aging is ready');
    expect(line).not.toMatch(/\$|\d{5,}|Zephyrine|Testperson/);
  });

  it('the stored body holds ids and cents, the view adds the names, and the build logs counts only', async () => {
    const r = rig();
    balance(r, 'p_ar1', { d90_plus: 1_240_000 }, 'Zephyrine');
    await prepare(r, MON);
    const stored = getRun(r.db, 'ar_aging', TODAY);
    expect(JSON.stringify(stored?.body)).not.toMatch(/Zephyrine|Testperson/);
    expect(arAgingReport.named(r.db, stored?.body as ArAgingBody).oldest[0]?.patient_name).toBe('Zephyrine Testperson');
    r.db.prepare("DELETE FROM crm_patients WHERE id = 'p_ar1'").run();
    expect(arAgingReport.named(r.db, stored?.body as ArAgingBody).oldest[0]?.patient_name).toBeNull();
    expect(cap.lines().find((l) => l.msg === 'ar aging built')).toMatchObject({ workflow: 'ar_aging', day: TODAY, accounts: 1, listed: 1 });
    expect(cap.text()).not.toMatch(/Zephyrine|Testperson|1240000|\$/);
  });
});
