import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureLogger, type CapturedLog, type TestDeps } from '../../../test/helpers.js';
import type { AuditInput } from '../../audit/index.js';
import type { DemoHistoryView } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import type { Env } from '../../env.js';
import { addDays } from '../../lib/time.js';
import { bareDeps, openHistoryRig, rowCounts, snapshot, SEED, unsyncedDeps, WRITTEN_TABLES, type HistoryRig } from '../../../test/history-rig.js';
import { generateHistory, HistoryBlockedError, historyAvailability, historyState } from './run.js';

// The writer's run (FD-78): a real database, the in-process mock Dentrix with the mirror synced, the clock frozen at
// Tuesday 10:00 in the practice's zone. Windows are 28 days (the plan's shortest), so a file stays quick; the bounds at
// 91 days are measured by the bounds run, not here.

const ACTOR: AuditInput['actor'] = { kind: 'system' };
const DAYS = 28;
/** A fixed window, written as literals: the anchor is Tuesday 2026-11-10, so 28 days end on Monday the 9th. */
const FROM = '2026-10-13';
const TO = '2026-11-09';

let rig: HistoryRig;
beforeAll(async () => {
  // The growth rig (FD-102): every mock, the site and its forms, and FD-70's and FD-77's first syncs, so the run writes the growth parts' rows too
  rig = await openHistoryRig({ growth: true });
});
afterAll(async () => {
  await rig.close();
});

/**
 * One 28-day run on a fresh copy, with a live thread beside it, built once: the tests that only read what a run leaves
 * read this one, and the two that compare runs start one more of their own.
 */
interface Fixture {
  deps: TestDeps;
  db: Db;
  view: DemoHistoryView;
  before: Record<string, number>;
  after: Record<string, number>;
  /** the conversations that exist before the run (the live thread, and the three approval items FD-70's first sync opened on the growth rig) */
  unflagged: number[];
  live: unknown;
  /** the live thread's id, and the rows each table that hangs on a conversation holds for it, counted before the run (FD-102's m1) */
  liveId: number;
  liveRows: Record<string, number>;
  logs: CapturedLog;
  asked: string[];
  cleanup(): Promise<void>;
}
/** A live thread on a number the invented callers could use: history leaves it alone and plans around it. */
function addLive(db: Db): unknown {
  const stamp = '2026-11-10T16:00:00.000Z';
  db.prepare(`INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', '+16025550199', ?, ?, ?)`).run(stamp, stamp, stamp);
  return db.prepare("SELECT * FROM conversations WHERE address = '+16025550199'").get();
}
let A: Fixture;
beforeAll(async () => {
  const logs = captureLogger();
  const f = rig.fresh({ log: logs });
  const { deps } = f;
  const asked: string[] = [];
  const channels = deps.channels;
  deps.channels = {
    forChannel: (c) => {
      asked.push(c);
      return channels.forChannel(c);
    },
    reload: () => channels.reload(),
    webhookSecret: (c) => channels.webhookSecret(c),
  };
  const live = addLive(deps.db);
  const before = rowCounts(deps.db);
  const unflagged = deps.db.prepare('SELECT id FROM conversations ORDER BY id').pluck().all() as number[];
  const liveId = (live as { id: number }).id;
  const liveRows = Object.fromEntries(
    ['conversation_messages', 'conversation_events', 'conversation_labels', 'assistant_turns', 'social_threads'].map((t) => [
      t,
      deps.db.prepare(`SELECT COUNT(*) FROM ${t} WHERE conversation_id = ?`).pluck().get(liveId) as number,
    ]),
  );
  const view = await generateHistory(deps, { seed: SEED, days: DAYS, actor: { kind: 'staff', id: 3 } });
  A = { deps, db: deps.db, view, before, after: rowCounts(deps.db), unflagged, live, liveId, liveRows, logs, asked, cleanup: f.cleanup };
}, 90_000);
afterAll(async () => {
  await A?.cleanup();
});

// The expensive runs are made here, in hooks, so that the tests read what they left: a test is one 28-day run slower than the 7.5 s a new test may take under load.
let B: { db: Db; view: DemoHistoryView; cleanup(): Promise<void> };
beforeAll(async () => {
  const f = rig.fresh();
  addLive(f.deps.db);
  B = { db: f.deps.db, view: await start(f.deps), cleanup: f.cleanup };
}, 90_000);
afterAll(async () => {
  await B?.cleanup();
});

let C: {
  halted: DemoHistoryView;
  partial: ReturnType<typeof snapshot>;
  afterKill: DemoHistoryView;
  availability: ReturnType<typeof historyAvailability>;
  resumed: DemoHistoryView;
  final: ReturnType<typeof snapshot>;
  cleanup(): Promise<void>;
};
beforeAll(async () => {
  const f = rig.fresh();
  const { deps } = f;
  addLive(deps.db);
  const ac = new AbortController();
  const stopOn = addDays(FROM, 9);
  // The abort comes from the day's own log line, so it lands between two days
  const log = new Proxy(deps.log, {
    get(target, prop) {
      if (prop === 'debug') {
        return (o: unknown, m?: string) => {
          if (typeof o === 'object' && o !== null && (o as { day?: string }).day === stopOn) ac.abort();
          return (target.debug as (a: unknown, b?: string) => void).call(target, o, m);
        };
      }
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const halted = await generateHistory({ ...deps, log }, { seed: SEED, days: DAYS, actor: ACTOR, signal: ac.signal });
  const partial = snapshot(deps.db);
  // A killed process leaves the stored state `running`
  deps.db.prepare("UPDATE settings SET value = json_set(value, '$.state', 'running') WHERE key = 'demo_history'").run();
  const afterKill = historyState(deps.db);
  const availability = historyAvailability(deps);
  const resumed = await generateHistory(deps, { seed: 7, days: 91, actor: ACTOR });
  C = { halted, partial, afterKill, availability, resumed, final: snapshot(deps.db), cleanup: f.cleanup };
}, 90_000);
afterAll(async () => {
  await C?.cleanup();
});

let cleanups: (() => Promise<void>)[] = [];
async function afterEachCleanup(): Promise<void> {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
}

const start = (deps: TestDeps, over: Partial<{ seed: number; days: number; signal: AbortSignal }> = {}): Promise<DemoHistoryView> =>
  generateHistory(deps, { seed: SEED, days: DAYS, actor: ACTOR, ...over });

const count = (db: Db, sql: string): number => db.prepare(sql).pluck().get() as number;

describe('demo history, written', () => {
  it('two fresh databases from one seed hold identical rows', () => {
    expect([A.view.state, A.view.error_class]).toEqual(['done', null]);
    expect(B.view).toEqual(A.view);
    const sa = snapshot(A.db);
    // Not an empty history: the bounds are the plan's mix for 28 days (20 weekdays), written here as literals
    expect(sa.conversations!.n).toBeGreaterThan(500);
    expect(sa.calls!.n).toBeGreaterThan(200);
    expect(sa.workflow_runs!.n).toBeGreaterThan(500);
    expect(sa.waitlist_fills!.n).toBeGreaterThan(5);
    expect(sa.callbacks!.n).toBeGreaterThan(5);
    expect(snapshot(B.db)).toEqual(sa);
    expect(A.view.counts.conversations).toBe(count(A.db, "SELECT COUNT(*) FROM conversations WHERE demo = 1 AND kind = 'patient'"));
  });

  it('a second run adds nothing; a run stopped after day 10 resumes and ends identical', async () => {
    const final = snapshot(A.db);
    const audits = count(A.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'demo.history'");
    expect(A.view).toMatchObject({ state: 'done', seed: SEED, days: DAYS, from: FROM, to: TO, done_through: TO });
    // The second start is refused, and writes nothing, not even an audit row
    await expect(start(A.deps)).rejects.toMatchObject({ name: 'HistoryBlockedError', reason: 'generated' });
    expect(snapshot(A.db)).toEqual(final);
    expect(count(A.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'demo.history'")).toBe(audits);

    // A run stopped after day 10: the abort came from the day's own log line, so it landed between two days
    const stopOn = addDays(FROM, 9);
    expect(C.halted).toMatchObject({ state: 'interrupted', done_through: stopOn, from: FROM, to: TO });
    expect(C.partial.conversations!.n).toBeGreaterThan(0);
    expect(C.partial.conversations!.n).toBeLessThan(final.conversations!.n);

    // A killed process leaves the stored state `running`: read back, it is `interrupted`
    expect(C.afterKill).toMatchObject({ state: 'interrupted', done_through: stopOn });
    expect(C.availability).toEqual({ ok: true });

    // A new start resumed after done_through, with the stored seed and window whatever it was asked for (7 and 91)
    expect(C.resumed).toEqual(A.view);
    expect(C.final).toEqual(final);
  });

  it('every row is flagged or hangs on a flagged row', () => {
    const { db } = A;
    expect(A.view.state).toBe('done');
    // The five flagged tables: every row history wrote has demo 1, and there are rows. The conversations that were there before the run are the unflagged ones
    for (const t of ['conversations', 'calls', 'workflow_runs', 'waitlist_fills', 'callbacks']) {
      expect(count(db, `SELECT COUNT(*) FROM ${t} WHERE demo = 1`), `${t} flagged`).toBeGreaterThan(0);
      expect(count(db, `SELECT COUNT(*) FROM ${t} WHERE demo = 0`), `${t} unflagged`).toBe(t === 'conversations' ? A.unflagged.length : 0);
    }
    // The conversations the run did not make are exactly the ones that were there before it, and it left them unflagged
    expect(db.prepare('SELECT id FROM conversations WHERE demo = 0 ORDER BY id').pluck().all()).toEqual(A.unflagged);
    expect(db.prepare("SELECT * FROM conversations WHERE address = '+16025550199'").get()).toEqual(A.live);
    // The nine growth tables (FD-102, migration 053): every row history wrote is flagged, and there are rows (the growth rig plans each)
    for (const t of ['site_daily', 'attributions', 'booking_holds', 'web_requests', 'form_submissions', 'ad_leads', 'content_items', 'social_posts', 'content_automation_runs']) {
      expect(count(db, `SELECT COUNT(*) FROM ${t} WHERE demo = 1`), `${t} flagged`).toBeGreaterThan(0);
      expect(count(db, `SELECT COUNT(*) FROM ${t} WHERE demo = 0`), `${t} unflagged`).toBe(0);
    }
    // A history request is never left open: each one was answered before the anchor (a live reply would otherwise be owed on the demo)
    expect(count(db, "SELECT COUNT(*) FROM web_requests WHERE state = 'open'"), 'web_requests left open').toBe(0);
    // The rest hang by a NOT NULL foreign key on a flagged row
    const hung: [string, string][] = [
      ['conversation_messages', 'JOIN conversations p ON p.id = t.conversation_id'],
      ['conversation_events', 'JOIN conversations p ON p.id = t.conversation_id'],
      ['conversation_labels', 'JOIN conversations p ON p.id = t.conversation_id'],
      ['assistant_turns', 'JOIN conversations p ON p.id = t.conversation_id'],
      ['workflow_run_steps', 'JOIN workflow_runs p ON p.id = t.run_id'],
      ['waitlist_offers', 'JOIN waitlist_fills p ON p.id = t.fill_id'],
      // FD-102: a social thread has no flag of its own and hangs on its flagged conversation by its key
      ['social_threads', 'JOIN conversations p ON p.id = t.conversation_id'],
    ];
    for (const [t, join] of hung) {
      const rows = count(db, `SELECT COUNT(*) FROM ${t}`);
      expect(rows, t).toBeGreaterThan(t === 'conversation_labels' ? -1 : 0);
      // A conversation that was there before the run has rows of its own: the growth rig's three approval items are not history's, so only they
      // are counted in `before`. The live thread is not one of them: history writes nothing onto it, and its own rows are asserted unchanged (FD-102's m1)
      const approvals = A.unflagged.filter((id) => id !== A.liveId);
      const before = join.includes('conversations') ? count(db, `SELECT COUNT(*) FROM ${t} t ${join} WHERE p.id IN (${approvals.join(', ')})`) : 0;
      expect(count(db, `SELECT COUNT(*) FROM ${t} t ${join} WHERE p.demo = 1`) + before + (A.liveRows[t] ?? 0), `${t} on a flagged row`).toBe(rows);
      if (t in A.liveRows) expect(count(db, `SELECT COUNT(*) FROM ${t} WHERE conversation_id = ${A.liveId}`), `${t} on the live thread`).toBe(A.liveRows[t]);
    }
    // Nothing else is written but the setting and the audit row, and the one visibility sync (ruling 7: `run.ts` calls FD-74's `syncVisibility` once,
    // before the context, when no snapshot is stored): its queries and its scores. Allowed by name, and asserted to have changed
    const SYNCED = ['visibility_queries', 'visibility_scores'];
    const allowed = new Set<string>([...WRITTEN_TABLES, 'audit_log', 'settings', ...SYNCED]);
    const changed = Object.keys(A.after).filter((t) => A.after[t] !== A.before[t]);
    expect(changed.filter((t) => !allowed.has(t))).toEqual([]);
    expect(changed).toEqual(
      expect.arrayContaining([
        'audit_log',
        'settings',
        'conversations',
        'calls',
        'workflow_runs',
        'waitlist_fills',
        'callbacks',
        ...SYNCED,
        'site_daily',
        'attributions',
        'booking_holds',
        'web_requests',
        'form_submissions',
        'ad_leads',
        'content_items',
        'social_posts',
        'content_automation_runs',
      ]),
    );
  });

  it('each refusal', async () => {
    try {
      // Not fictional data
      const live = rig.fresh({ env: { DATA_MODE: 'live' as unknown as Env['DATA_MODE'] } });
      cleanups.push(live.cleanup);
      expect(historyAvailability(live.deps)).toEqual({ ok: false, reason: 'not_fictional' });
      await expect(start(live.deps)).rejects.toMatchObject({ name: 'HistoryBlockedError', reason: 'not_fictional' });

      // Switched off by DEMO_HISTORY=off, which is also what the test app has
      const off = rig.fresh({ env: { DEMO_HISTORY: 'off' } });
      cleanups.push(off.cleanup);
      expect(historyAvailability(off.deps)).toEqual({ ok: false, reason: 'disabled' });
      await expect(start(off.deps)).rejects.toMatchObject({ reason: 'disabled' });

      // No pms connector, then a connector with an empty mirror
      const bare = bareDeps(rig);
      cleanups.push(bare.cleanup);
      expect(historyAvailability(bare.deps)).toEqual({ ok: false, reason: 'no_pms' });
      await expect(start(bare.deps)).rejects.toMatchObject({ reason: 'no_pms' });
      const empty = unsyncedDeps(rig);
      cleanups.push(empty.cleanup);
      expect(historyAvailability(empty.deps)).toEqual({ ok: false, reason: 'mirror_empty' });
      await expect(start(empty.deps)).rejects.toMatchObject({ reason: 'mirror_empty' });

      // The night is running
      const night = rig.fresh();
      cleanups.push(night.cleanup);
      const view = {
        id: 'night_abcdefgh',
        state: 'running',
        from: '2026-11-10T17:00:00.000Z',
        to: '2026-11-11T14:00:00.000Z',
        at: '2026-11-10T17:00:00.000Z',
        started_at: '2026-11-10T17:00:00.000Z',
        finished_at: null,
        error: null,
        counts: { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 },
        pips: [],
      };
      night.deps.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_night', ?)").run(JSON.stringify(view));
      expect(historyAvailability(night.deps)).toEqual({ ok: false, reason: 'night_running' });
      await expect(start(night.deps)).rejects.toMatchObject({ reason: 'night_running' });
      night.deps.db.prepare("DELETE FROM settings WHERE key = 'demo_night'").run();
      expect(historyState(night.deps.db).state).toBe('none');

      // Running: the state is set before the call returns, and a second start is refused
      const ac = new AbortController();
      const first = start(night.deps, { signal: ac.signal });
      expect(historyState(night.deps.db).state).toBe('running');
      expect(historyAvailability(night.deps)).toEqual({ ok: false, reason: 'running' });
      await expect(start(night.deps)).rejects.toMatchObject({ reason: 'running' });
      ac.abort();
      expect((await first).state).toBe('interrupted');

      // Done: generated
      expect(historyAvailability(A.deps)).toEqual({ ok: false, reason: 'generated' });
      await expect(start(A.deps)).rejects.toBeInstanceOf(HistoryBlockedError);

      // A window outside 28 to 91 whole days is a caller's mistake, not a block; nothing is written for it
      const odd = rig.fresh();
      cleanups.push(odd.cleanup);
      for (const days of [27, 92, 30.5]) await expect(start(odd.deps, { days })).rejects.toBeInstanceOf(RangeError);
      expect(historyState(odd.deps.db).state).toBe('none');
      expect(count(odd.deps.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'demo.history'")).toBe(0);
    } finally {
      await afterEachCleanup();
    }
  });

  it('no send_log, push or provider call; one audit row', () => {
    const { db, after, before } = A;
    expect(A.view.state).toBe('done');
    expect(after.send_log).toBe(before.send_log);
    expect(after.send_log).toBe(0);
    expect(A.asked).toEqual([]);
    expect(A.deps.notifier).toMatchObject({ sent: [] });
    expect(A.deps.waSender).toMatchObject({ sent: [] });
    // Messages are delivered rows of the thread, never a send in flight
    expect(count(db, "SELECT COUNT(*) FROM conversation_messages WHERE direction = 'out' AND delivery IN ('pending', 'blocked', 'failed')")).toBe(0);

    expect(after.audit_log! - before.audit_log!).toBe(1);
    const audit = db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action = 'demo.history'").all();
    expect(audit).toEqual([{ actor_kind: 'staff', actor_id: 3, action: 'demo.history', target_kind: 'demo', target_id: 'history', detail: JSON.stringify({ days: DAYS }) }]);

    // The log carries ids, counts and error classes: no patient's first name, no number, no message text
    const text = A.logs.text();
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/\+1\d{10}/);
    const names = db.prepare('SELECT DISTINCT first_name FROM crm_patients ORDER BY id LIMIT 40').pluck().all() as string[];
    for (const name of names) expect(text, name).not.toContain(name);
    const bodies = db.prepare("SELECT body FROM conversation_messages WHERE direction = 'in' ORDER BY id LIMIT 40").pluck().all() as string[];
    for (const body of bodies) expect(text, body).not.toContain(body);
    // FD-102: nor an ad lead's greeting name, nor a form sender's display name (the invented people the growth parts write)
    const lead = db.prepare("SELECT greeting_name FROM ad_leads WHERE greeting_name IS NOT NULL ORDER BY id LIMIT 40").pluck().all() as string[];
    const senders = db.prepare('SELECT display_name FROM form_submissions ORDER BY id LIMIT 40').pluck().all() as string[];
    expect(lead.length, 'ad leads named').toBeGreaterThan(0);
    expect(senders.length, 'form senders named').toBeGreaterThan(0);
    for (const name of [...lead, ...senders]) expect(text, name).not.toContain(name);
  });
});
