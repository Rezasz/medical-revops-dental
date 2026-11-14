import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureLogger } from '../../../test/helpers.js';
import { openHistoryRig, type HistoryRig } from '../../../test/history-rig.js';
import type { Db } from '../../db/core.js';
import type { Env } from '../../env.js';
import { startHistoryOnBoot } from './boot.js';
import { generateHistory, historyState } from './run.js';

// First boot (FD-78): the history starts by itself on a fictional Atlantic install with DEMO_HISTORY=on and nothing
// generated yet, but only once FD-18's first full sync has succeeded, and it starts once. The check runs every 60 s in
// production; the test passes a 25 ms interval and a 28-day window (the plan's shortest), so a run is a few seconds.

const EVERY_MS = 25;
const DAYS = 28;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const auditRows = (db: Db): number => db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'demo.history'").pluck().get() as number;
const syncedAt = (db: Db): string | null => db.prepare('SELECT full_synced_at FROM crm_sync_state WHERE id = 1').pluck().get() as string | null;

let rig: HistoryRig;
beforeAll(async () => {
  rig = await openHistoryRig();
});
afterAll(async () => {
  await rig.close();
});

const ATLANTIC: Partial<Env> = { DATA_MODE: 'fictional', INSTALL_PROFILE: 'atlantic', DEMO_HISTORY: 'on' };

// The runs are made in a hook, so the test reads what they left (a 28-day run is slower than the 7.5 s a new test may take)
let waited: { state: string; audits: number };
let after: { state: string; audits: number; started: number; ended: number; actor: string | null; days: number | null };
let freshBoot: { startedAtBoot: number; resumedAtBoot: number };
beforeAll(async () => {
  const logs = captureLogger();
  const f = rig.fresh({ env: ATLANTIC, log: logs });
  const { db } = f.deps;
  // The first full sync has not finished: the mirror is there, its stamp is not
  const stamp = syncedAt(db);
  expect(stamp).not.toBeNull();
  db.prepare('UPDATE crm_sync_state SET full_synced_at = NULL WHERE id = 1').run();
  const job = startHistoryOnBoot(f.deps, { everyMs: EVERY_MS, days: DAYS });
  await sleep(EVERY_MS * 6);
  waited = { state: historyState(db).state, audits: auditRows(db) };
  // The sync finishes: the next check starts the run
  db.prepare('UPDATE crm_sync_state SET full_synced_at = ? WHERE id = 1').run(stamp);
  for (let i = 0; i < 3200 && historyState(db).state !== 'done'; i += 1) await sleep(25);
  // Let several more checks pass: a second run would show here
  await sleep(EVERY_MS * 8);
  const lines = logs.lines();
  const audit = db.prepare("SELECT actor_kind, detail FROM audit_log WHERE action = 'demo.history'").get() as { actor_kind: string; detail: string } | undefined;
  after = {
    state: historyState(db).state,
    audits: auditRows(db),
    started: lines.filter((l) => l.msg === 'demo history started').length,
    ended: lines.filter((l) => l.msg === 'demo history ended').length,
    actor: audit?.actor_kind ?? null,
    days: audit ? (JSON.parse(audit.detail) as { days: number }).days : null,
  };
  freshBoot = { startedAtBoot: lines.filter((l) => l.msg === 'demo history started at boot').length, resumedAtBoot: lines.filter((l) => l.msg === 'demo history resumed at boot').length };
  await job.stop();
  await f.cleanup();
}, 120_000);

// An interrupted history, as a restart leaves it: a run stopped after some days, on a database no run holds any more.
// The runs are made in a hook too. A second window is asked for at boot (35 days) to show the stored one is kept.
const STOP_AFTER = '2026-10-17';
let stopped: { state: string; done_through: string | null; from: string; to: string; audits: number };
let resumed: { state: string; done_through: string | null; from: string; to: string; days: number; audits: number; started: number; resumedLogs: number; leak: boolean; counts: Record<string, number> };
let failedAfter: { state: string; done_through: string | null; audits: number; started: number };
let startedAtBootOnResume: number;
beforeAll(async () => {
  const logs = captureLogger();
  const f = rig.fresh({ env: ATLANTIC, log: logs });
  const { db } = f.deps;
  const stop = new AbortController();
  const run = generateHistory(f.deps, { seed: 20261110, days: DAYS, actor: { kind: 'system' }, signal: stop.signal });
  for (let i = 0; i < 3200 && (historyState(db).done_through ?? '') < STOP_AFTER; i += 1) await sleep(5);
  stop.abort();
  await run;
  const first = historyState(db);
  stopped = { state: first.state, done_through: first.done_through, from: first.from ?? '', to: first.to ?? '', audits: auditRows(db) };
  const startedBefore = logs.lines().filter((l) => l.msg === 'demo history started').length;

  // The boot job on the same database: the sync is done, the history reads interrupted
  const job = startHistoryOnBoot(f.deps, { everyMs: EVERY_MS, days: 35 });
  for (let i = 0; i < 3200 && historyState(db).state !== 'done'; i += 1) await sleep(25);
  await sleep(EVERY_MS * 8);
  const last = historyState(db);
  const lines = logs.lines();
  resumed = {
    state: last.state,
    done_through: last.done_through,
    from: last.from ?? '',
    to: last.to ?? '',
    days: last.days ?? 0,
    audits: auditRows(db),
    started: lines.filter((l) => l.msg === 'demo history started').length - startedBefore,
    resumedLogs: lines.filter((l) => l.msg === 'demo history resumed at boot').length,
    // days and counts only: no line of the boot's own carries a text or a name
    leak: lines.some((l) => l.msg === 'demo history resumed at boot' && Object.keys(l).some((k) => !['level', 'time', 'pid', 'hostname', 'msg', 'days', 'done_days', 'counts'].includes(k))),
    counts: last.counts as unknown as Record<string, number>,
  };
  startedAtBootOnResume = lines.filter((l) => l.msg === 'demo history started at boot').length;
  await job.stop();
  await f.cleanup();

  // A failed history, with days written: boot leaves it for an admin
  const g = rig.fresh({ env: ATLANTIC, log: logs });
  const failed = JSON.stringify({ state: 'failed', seed: 20261110, days: DAYS, anchor: '2026-11-10T17:00:00.000Z', from: '2026-10-13', to: '2026-11-09', done_through: '2026-10-20', counts: {}, generated_at: null, error_class: 'Error' });
  g.deps.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_history', ?)").run(failed);
  const before = logs.lines().filter((l) => l.msg === 'demo history started').length;
  const again = startHistoryOnBoot(g.deps, { everyMs: EVERY_MS, days: DAYS });
  await sleep(EVERY_MS * 8);
  const kept = historyState(g.deps.db);
  failedAfter = { state: kept.state, done_through: kept.done_through, audits: auditRows(g.deps.db), started: logs.lines().filter((l) => l.msg === 'demo history started').length - before };
  await again.stop();
  await g.cleanup();
}, 180_000);

describe('history on first boot', () => {
  it('waits for the first full sync, runs once; off with DEMO_HISTORY=off', async () => {
    // Waiting: several checks passed with no first full sync, and nothing was written
    expect(waited).toEqual({ state: 'none', audits: 0 });
    // Then it ran, once, as the system, over the window it was given
    expect(after).toEqual({ state: 'done', audits: 1, started: 1, ended: 1, actor: 'system', days: DAYS });

    // Off, or not an Atlantic install (the mode is always fictional: the env admits no other), or a history that is already there: the job never starts one
    const cases: [string, Partial<Env>][] = [
      ['DEMO_HISTORY=off', { DEMO_HISTORY: 'off' }],
      ['another install profile', { INSTALL_PROFILE: 'none' }],
    ];
    for (const [name, env] of cases) {
      const f = rig.fresh({ env: { ...ATLANTIC, ...env } });
      expect(syncedAt(f.deps.db), name).not.toBeNull();
      const job = startHistoryOnBoot(f.deps, { everyMs: EVERY_MS, days: DAYS });
      await sleep(EVERY_MS * 8);
      expect({ name, state: historyState(f.deps.db).state, audits: auditRows(f.deps.db) }, name).toEqual({ name, state: 'none', audits: 0 });
      await job.stop();
      await f.cleanup();
    }
    // A history that is there (any state but none) is left alone
    const f = rig.fresh({ env: ATLANTIC });
    const there = JSON.stringify({ state: 'failed', seed: 1, days: DAYS, anchor: '2026-11-10T17:00:00.000Z', from: '2026-10-13', to: '2026-11-09', done_through: null, counts: {}, generated_at: null, error_class: 'Error' });
    f.deps.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_history', ?)").run(there);
    const job = startHistoryOnBoot(f.deps, { everyMs: EVERY_MS, days: DAYS });
    await sleep(EVERY_MS * 8);
    expect({ state: historyState(f.deps.db).state, audits: auditRows(f.deps.db) }).toEqual({ state: 'failed', audits: 0 });
    await job.stop();
    await f.cleanup();
  });

  it('a boot resumes an interrupted history from done_through, and leaves a failed one for an admin', () => {
    // The stopped run: interrupted after the 17th or a day later, one audit row for its start
    expect({ ...stopped, done_through: (stopped.done_through ?? '') >= STOP_AFTER && (stopped.done_through ?? '') < '2026-11-09' }).toEqual({ state: 'interrupted', done_through: true, from: '2026-10-13', to: '2026-11-09', audits: 1 });
    // Boot resumed it over the stored window (28 days, not the 35 it was asked for), once, and it ended done
    expect({ state: resumed.state, done_through: resumed.done_through, from: resumed.from, to: resumed.to, days: resumed.days }).toEqual({ state: 'done', done_through: '2026-11-09', from: '2026-10-13', to: '2026-11-09', days: DAYS });
    expect({ started: resumed.started, resumedLogs: resumed.resumedLogs, leak: resumed.leak }).toEqual({ started: 1, resumedLogs: 1, leak: false });
    // The resume is a run of its own: a second audit row, and the days after the stop are in the counts
    expect(resumed.audits).toBe(2);
    expect(resumed.counts.conversations).toBeGreaterThan(0);
    // A failed history waits for an admin's POST or the CLI: boot did not start it, whatever its days
    expect(failedAfter).toEqual({ state: 'failed', done_through: '2026-10-20', audits: 0, started: 0 });
  });

  it('a fresh start at boot is logged as a start, an interrupted one as resumed', async () => {
    // A fresh install: one start line, no resume line
    expect(freshBoot).toEqual({ startedAtBoot: 1, resumedAtBoot: 0 });
    // An interrupted history that wrote days: one resume line, no start line
    expect({ resumedLogs: resumed.resumedLogs, startedAtBoot: startedAtBootOnResume }).toEqual({ resumedLogs: 1, startedAtBoot: 0 });
    // An interrupted row with no day done (a crash before day 1) starts afresh, so it is logged as a start
    const logs = captureLogger();
    const f = rig.fresh({ env: ATLANTIC, log: logs });
    const crashed = JSON.stringify({ state: 'interrupted', seed: 20261110, days: DAYS, anchor: '2026-11-10T17:00:00.000Z', from: '2026-10-13', to: '2026-11-09', done_through: null, counts: {}, generated_at: null, error_class: null });
    f.deps.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_history', ?)").run(crashed);
    const job = startHistoryOnBoot(f.deps, { everyMs: EVERY_MS, days: DAYS });
    await sleep(EVERY_MS * 8);
    await job.stop();
    await f.cleanup();
    const lines = logs.lines();
    expect({ started: lines.filter((l) => l.msg === 'demo history started at boot').length, resumed: lines.filter((l) => l.msg === 'demo history resumed at boot').length }).toEqual({ started: 1, resumed: 0 });
    // days and counts only, as the resume line
    const start = lines.find((l) => l.msg === 'demo history started at boot') as Record<string, unknown>;
    expect(Object.keys(start).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg', 'days'].includes(k))).toEqual([]);
  });

  it('a done history, and a running one that a live process holds, start nothing at boot', async () => {
    const logs = captureLogger();
    // A finished history is left alone
    const f = rig.fresh({ env: ATLANTIC, log: logs });
    const done = JSON.stringify({ state: 'done', seed: 1, days: DAYS, anchor: '2026-11-10T17:00:00.000Z', from: '2026-10-13', to: '2026-11-09', done_through: '2026-11-09', counts: {}, generated_at: '2026-11-10T17:05:00.000Z', error_class: null });
    f.deps.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_history', ?)").run(done);
    const job = startHistoryOnBoot(f.deps, { everyMs: EVERY_MS, days: DAYS });
    await sleep(EVERY_MS * 8);
    expect({ state: historyState(f.deps.db).state, audits: auditRows(f.deps.db) }).toEqual({ state: 'done', audits: 0 });
    await job.stop();
    await f.cleanup();
    // A run this process holds (started by hand, as the route or the CLI does) is not started a second time
    const g = rig.fresh({ env: ATLANTIC, log: logs });
    const stop = new AbortController();
    const run = generateHistory(g.deps, { seed: 20261110, days: DAYS, actor: { kind: 'system' }, signal: stop.signal });
    expect(historyState(g.deps.db).state).toBe('running');
    const again = startHistoryOnBoot(g.deps, { everyMs: EVERY_MS, days: DAYS });
    await sleep(EVERY_MS * 8);
    expect(auditRows(g.deps.db)).toBe(1);
    stop.abort();
    await run;
    await again.stop();
    await g.cleanup();
    // Boot made no start, no resume and no refused start of its own: the one start is the hand-made run's
    const lines = logs.lines();
    expect(lines.filter((l) => l.msg === 'demo history started')).toHaveLength(1);
    expect(lines.filter((l) => l.msg === 'demo history resumed at boot' || l.msg === 'demo history did not start at boot')).toHaveLength(0);
  });
});
