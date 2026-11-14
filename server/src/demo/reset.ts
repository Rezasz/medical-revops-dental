// The demo reset (FD-87). The clear: every table of our activity emptied in one transaction, the append-only triggers put
// back as they were, and the audit row written with it. Then the run: pause, clear, reset the mocks and their clock, a full
// CRM sync, the seeds, resume, and by default FD-78's history. Its state is the setting `demo_reset`, which a reset never
// clears. Logs carry steps, table names with counts, milliseconds and error classes: never a value, a number or text.

import { z } from 'zod';
import { auditActorOf, recordAudit, type AuditInput } from '../audit/index.js';
import type { DemoResetView, ResetBlock, ResetError, ResetStep, SessionUser } from '../contracts.js';
import { crmLock } from '../crm/store.js';
import { runFullSync } from '../crm/sync.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { seedForms } from '../forms/seed.js';
import { demoOffsetMs, realNowMs, setDemoOffsetMs } from '../lib/clock.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { seedInstallProfile } from '../seed/atlantic.js';
import { seedSite } from '../site/seed.js';
import { createMocksAdmin } from './mocksAdmin.js';
import { readNight } from './night.js';
import { generateHistory } from './history/run.js';
import { runningHistory } from './history/live.js';
import { createQuiesce, QuiesceBusyError } from './quiesce.js';
import { clearResetStep, resetStepOf, setResetStep } from './resetLock.js';
import { RESET_SETTINGS, RESET_TABLES } from './resetTables.js';

/** What the admin types to confirm. */
export const RESET_CONFIRM = 'RESET';

/**
 * Why a reset cannot start, in the order they are checked, or null. Not fictional data first, then a night that is
 * running, a history that is running, and last a reset already running. (`admin_only` and `confirm_mismatch` are the
 * route's: they need the user and the body.)
 */
export function resetBlock(env: { DATA_MODE: string }, s: { running: boolean; night: boolean; history: boolean }): ResetBlock | null {
  if (env.DATA_MODE !== 'fictional') return 'not_fictional';
  if (s.night) return 'night_running';
  if (s.history) return 'history_running';
  if (s.running) return 'reset_running';
  return null;
}

// A table name is written into SQL: ours only, never one that would need an escape.
const TABLE_NAME = /^[a-z][a-z0-9_]*$/;
const quoted = (name: string): string => `"${name.replace(/"/g, '""')}"`;
/** The one table that keeps rows: a number on the demo allowlist is a real person, and their STOP stays. */
const OPT_OUTS = 'channel_opt_outs';

/**
 * Empties `tables` (RESET_TABLES by default; the parameter is a test seam), and returns the rows deleted from each.
 *
 * One immediate transaction, so any throw rolls back all of it, the triggers too:
 * 1. foreign keys are checked at the commit, so the delete order cannot break one;
 * 2. the triggers on those tables (the append-only logs) are saved and dropped;
 * 3. each table is deleted, `channel_opt_outs` keeping the allowlisted numbers' rows;
 * 4. each trigger is re-created from its saved SQL, word for word;
 * 5. RESET_SETTINGS are deleted, and the demo offset goes back to 0 with its `settings.change` audit (FD-58's rule);
 * 6. the `demo.reset` audit row is written. Nothing here names the audit log's table: its rows are never cleared.
 * The offset is back in memory too on a throw, as `jumpDemoTime` does it.
 */
export function clearDemoData(db: Db, actor: AuditInput['actor'], o: { history: boolean; tables?: readonly string[] }): Record<string, number> {
  const tables = o.tables ?? RESET_TABLES;
  for (const t of tables) if (!TABLE_NAME.test(t)) throw new RangeError('a reset table name is a plain lowercase name');
  const before = demoOffsetMs();
  try {
    return db
      .transaction(() => {
        db.pragma('defer_foreign_keys = ON');
        const holders = tables.map(() => '?').join(', ');
        const triggers = db
          .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN (${holders}) ORDER BY name`)
          .all(...tables) as { name: string; sql: string }[];
        for (const t of triggers) db.exec(`DROP TRIGGER ${quoted(t.name)}`);

        const cleared: Record<string, number> = {};
        for (const t of tables) {
          const sql =
            t === OPT_OUTS
              ? `DELETE FROM ${quoted(t)} WHERE NOT EXISTS (SELECT 1 FROM demo_allowlist a WHERE a.phone = ${quoted(t)}.address)`
              : `DELETE FROM ${quoted(t)}`;
          cleared[t] = db.prepare(sql).run().changes;
        }

        for (const t of triggers) db.exec(t.sql);
        const drop = db.prepare('DELETE FROM settings WHERE key = ?');
        for (const key of RESET_SETTINGS) drop.run(key);
        saveDemoOffset(db, 0);
        recordAudit(db, { actor, action: 'settings.change', detail: { key: 'demo_offset' } });
        recordAudit(db, { actor, action: 'demo.reset', target: { kind: 'demo', id: 'reset' }, detail: { history: o.history ? 'on' : 'off' } });
        return cleared;
      })
      .immediate();
  } catch (err) {
    // The rolled-back transaction leaves the database as it was; saveDemoOffset had already moved the clock in memory.
    setDemoOffsetMs(before);
    throw err;
  }
}

// ───────────── the run ─────────────

const KEY = 'demo_reset';
/** The history a reset regenerates is the plan's 91 days, from the install's seed. */
const HISTORY_DAYS = 91;
/** A full sync that finds the lock taken is tried again this many times (4 runs in all), `retryMs` apart. */
const SYNC_RETRIES = 3;

const isoTime = z.iso.datetime();
const steps = ['pausing', 'clearing', 'mocks', 'sync', 'seeding', 'resuming', 'history', 'done'] as const satisfies readonly ResetStep[];
const errors = ['busy', 'mocks_unreachable', 'sync_failed', 'history_failed', 'internal'] as const satisfies readonly ResetError[];
const storedSchema = z.strictObject({
  state: z.enum(['running', 'done', 'failed', 'interrupted']),
  step: z.enum(steps).nullable(),
  history: z.boolean(),
  started_at: isoTime.nullable(),
  finished_at: isoTime.nullable(),
  cleared: z.record(z.string(), z.number().int().nonnegative()).nullable(),
  error_code: z.enum(errors).nullable(),
});

const NONE: DemoResetView = { state: 'none', step: null, history: false, started_at: null, finished_at: null, cleared: null, error_code: null };

function readStored(db: Db): DemoResetView | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return null;
  const parsed = storedSchema.safeParse(parseJson<unknown>(row.value, null));
  return parsed.success ? parsed.data : null;
}

function save(db: Db, view: DemoResetView): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(view));
}

/** The reset as the view shows it. A `running` state that no process holds is an `interrupted` one; an unreadable row reads as none. */
export function resetState(db: Db): DemoResetView {
  const stored = readStored(db);
  if (!stored) return NONE;
  return stored.state === 'running' && resetStepOf(db) === undefined ? { ...stored, state: 'interrupted' } : stored;
}

/** At boot: a reset that was running when the last process ended did not finish. Maintenance is in memory, so the app starts normally. */
export function markResetInterrupted(db: Db): void {
  const stored = readStored(db);
  if (stored?.state !== 'running') return;
  save(db, { ...stored, state: 'interrupted', finished_at: new Date(realNowMs()).toISOString() });
}

/** The first block that holds right now: what `resetBlock` decides on, read from this process. */
export function currentResetBlock(deps: AppDeps): ResetBlock | null {
  const { db } = deps;
  return resetBlock(deps.env, { running: resetStepOf(db) !== undefined, night: readNight(db)?.state === 'running', history: runningHistory.has(db) });
}

/** A start that a block refuses. The route checks first and answers 409; this is the same check where the lock is set. */
export class ResetBlockedError extends Error {
  override name = 'ResetBlockedError';
  constructor(readonly reason: ResetBlock) {
    super(`the reset is blocked: ${reason}`);
  }
}

/** A step that failed for a reason the view names. */
class ResetFailure extends Error {
  override name = 'ResetFailure';
  constructor(readonly code: ResetError) {
    super(`the reset failed: ${code}`);
  }
}

const classOf = (err: unknown): string => {
  const name = err instanceof Error ? err.constructor.name : 'Error';
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'Error';
};
const errorCodeOf = (err: unknown): ResetError => (err instanceof QuiesceBusyError ? 'busy' : err instanceof ResetFailure ? err.code : 'internal');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts a reset. Everything up to the return is synchronous, so two starts at once give one view and one ResetBlockedError:
 * the checks, the in-process lock, and the setting `demo_reset` as `running` at step `pausing`. The run goes on from the next
 * turn of the event loop, after the route's 202 has gone out, so the pause finds the request that started it counted and waits
 * for it to close. `limits` is a test seam: 30 s and 5 s by default, and the history's 91 days (it refuses fewer than 28).
 */
export function startDemoReset(
  deps: AppDeps,
  user: SessionUser,
  o: { history: boolean },
  limits: { pauseMs?: number; retryMs?: number; days?: number } = {},
): DemoResetView {
  const { db } = deps;
  const block = currentResetBlock(deps);
  if (block !== null) throw new ResetBlockedError(block);
  const view: DemoResetView = { state: 'running', step: 'pausing', history: o.history, started_at: new Date(realNowMs()).toISOString(), finished_at: null, cleared: null, error_code: null };
  setResetStep(db, 'pausing');
  try {
    save(db, view);
  } catch (err) {
    clearResetStep(db);
    throw err;
  }
  const actor = auditActorOf(user);
  setImmediate(() => {
    void run(deps, actor, o, limits, view);
  });
  return view;
}

async function run(
  deps: AppDeps,
  actor: AuditInput['actor'],
  o: { history: boolean },
  limits: { pauseMs?: number; retryMs?: number; days?: number },
  started: DemoResetView,
): Promise<void> {
  const { db, log } = deps;
  const retryMs = limits.retryMs ?? 5_000;
  const quiesce = createQuiesce(deps, limits.pauseMs === undefined ? {} : { pauseMs: limits.pauseMs });
  const t0 = performance.now();
  let stepStart = t0;
  let view = started;
  // The step's name goes to the setting and the lock, and the one before it is logged with how long it took
  const enter = (step: ResetStep): void => {
    const at = performance.now();
    log.info({ step, prev_ms: Math.round(at - stepStart), total_ms: Math.round(at - t0) }, 'demo reset step');
    stepStart = at;
    view = { ...view, step };
    setResetStep(db, step);
    save(db, view);
  };
  try {
    enter('pausing');
    await quiesce.pause();

    enter('clearing');
    const cleared = clearDemoData(db, actor, { history: o.history });
    // The clear deleted the visibility sync's only row, which migration 042 writes with the schema and nothing else inserts:
    // without it the visibility page and the history's first sync cannot read their state. Put back empty, in the same turn.
    db.prepare('INSERT OR IGNORE INTO visibility_sync (id) VALUES (1)').run();
    view = { ...view, cleared };
    save(db, view);
    log.info({ cleared }, 'demo reset cleared');

    enter('mocks');
    const mocks = createMocksAdmin(deps.env);
    if (mocks === null) throw new ResetFailure('mocks_unreachable');
    try {
      await mocks.reset();
      // The app's demo time is back at 0 (the clear did it); the mocks' clock follows
      await mocks.setClock(0);
    } catch (err) {
      log.warn({ err_class: classOf(err) }, 'demo reset mocks failed');
      throw new ResetFailure('mocks_unreachable');
    }

    enter('sync');
    // A running CRM run finishes first; a full sync, because an incremental one removes nothing after a reset
    await crmLock(db).idle();
    for (let attempt = 1; ; attempt += 1) {
      log.info({ attempt }, 'demo reset sync attempt');
      const result = await runFullSync(deps);
      if (result.ok) break;
      if (result.error_class !== 'busy') {
        log.warn({ error_class: result.error_class }, 'demo reset sync failed');
        throw new ResetFailure('sync_failed');
      }
      log.info({ attempt }, 'demo reset sync busy');
      if (attempt > SYNC_RETRIES) throw new ResetFailure('sync_failed');
      await sleep(retryMs);
    }

    enter('seeding');
    // As boot seeds them; each inserts only what is missing
    const staff = seedInstallProfile(db, deps.env.INSTALL_PROFILE);
    const site = seedSite(db);
    const forms = seedForms(db);
    log.info({ staff: staff.created, pages: site.pages, forms }, 'demo reset seeded');

    enter('resuming');
    quiesce.resume();

    if (o.history) {
      enter('history');
      let state: string;
      try {
        state = (await generateHistory(deps, { seed: deps.env.DEMO_HISTORY_SEED, days: limits.days ?? HISTORY_DAYS, actor })).state;
      } catch (err) {
        log.warn({ err_class: classOf(err) }, 'demo reset history did not start');
        throw new ResetFailure('history_failed');
      }
      if (state !== 'done') throw new ResetFailure('history_failed');
    }

    enter('done');
    view = { ...view, state: 'done', finished_at: new Date(realNowMs()).toISOString() };
    save(db, view);
  } catch (err) {
    // The app serves again before the failure is written; a pause that failed has resumed itself, and resume() is idempotent
    try {
      quiesce.resume();
    } catch (resumeErr) {
      log.error({ err_class: classOf(resumeErr) }, 'demo reset could not resume');
    }
    const error_code = errorCodeOf(err);
    log.error({ step: view.step, error_code, err_class: classOf(err), total_ms: Math.round(performance.now() - t0) }, 'demo reset failed');
    try {
      view = { ...view, state: 'failed', error_code, finished_at: new Date(realNowMs()).toISOString() };
      save(db, view);
    } catch (saveErr) {
      // The database is gone (shutting down): the boot's markResetInterrupted covers it
      log.error({ err_class: classOf(saveErr) }, 'demo reset state not saved');
    }
  } finally {
    clearResetStep(db);
  }
  log.info({ state: view.state, total_ms: Math.round(performance.now() - t0) }, 'demo reset ended');
}
