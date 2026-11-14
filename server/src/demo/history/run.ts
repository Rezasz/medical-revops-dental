import { z } from 'zod';
import { recordAudit, type AuditInput } from '../../audit/index.js';
import type { DemoHistoryView, HistoryBlock } from '../../contracts.js';
import { parseJson, type Db } from '../../db/core.js';
import type { AppDeps } from '../../deps.js';
import { now, realNowMs } from '../../lib/clock.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { syncState } from '../../visibility/store.js';
import { syncVisibility } from '../../visibility/sync.js';
import { readNight } from '../night.js';
import { resetStepOf } from '../resetLock.js';
import { buildHistoryContext, historyWindow } from './context.js';
import { executeDay, type DayCounts } from './execute.js';
import { replay } from './growth.js';
import { runningHistory, type RunningHistory } from './live.js';
import { MAX_DAYS, MIN_DAYS } from './mix.js';
import { HISTORY_PARTS } from './parts.js';
import type { HistoryAction, HistoryContext } from './types.js';

// The history run (FD-78): the window's days, oldest first, each one transaction that writes the day and moves
// `done_through`, so a run that stops anywhere resumes on the next day and ends as an uninterrupted one does. The run
// yields to the event loop between days. Its state is the setting `demo_history`; a `running` state that no process
// holds reads as `interrupted`. Logs carry days, counts, milliseconds and error classes: never a name, a number or text.

const KEY = 'demo_history';

/** The refusal, with its reason: the route answers 409 with it, the CLI prints it. */
export class HistoryBlockedError extends Error {
  override name = 'HistoryBlockedError';
  constructor(readonly reason: HistoryBlock) {
    super(`demo history is blocked: ${reason}`);
  }
}

// ───────────── the stored state ─────────────

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoTime = z.iso.datetime();
const storedSchema = z.strictObject({
  state: z.enum(['running', 'done', 'interrupted', 'failed']),
  seed: z.number().int().min(0).max(4_294_967_295),
  days: z.number().int().min(MIN_DAYS).max(MAX_DAYS),
  anchor: isoTime,
  from: day,
  to: day,
  done_through: day.nullable(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  generated_at: isoTime.nullable(),
  error_class: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).nullable(),
});
type Stored = z.infer<typeof storedSchema>;

/** The setting `demo_history` (outside AppSettings and the settings API, as `demo_night` is). An unreadable row reads as none. */
function readStored(db: Db): Stored | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return null;
  const parsed = storedSchema.safeParse(parseJson<unknown>(row.value, null));
  return parsed.success ? parsed.data : null;
}

function saveStored(db: Db, s: Stored): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(s));
}

/** The run as the view shows it: counts and dates only. A `running` state nobody holds is an `interrupted` one. */
export function historyState(db: Db): DemoHistoryView {
  const s = readStored(db);
  if (!s) return { state: 'none', seed: null, days: null, from: null, to: null, done_through: null, counts: {}, generated_at: null, error_class: null };
  const state = s.state === 'running' && !runningHistory.has(db) ? 'interrupted' : s.state;
  return { state, seed: s.seed, days: s.days, from: s.from, to: s.to, done_through: s.done_through, counts: s.counts, generated_at: s.generated_at, error_class: s.error_class };
}

// ───────────── who may start it ─────────────

/**
 * The first block that holds, in the order of HistoryBlock; else ok. `reset_running` is FD-87's, and comes last: a reset at any step but its own history one.
 * `disabled` is DEMO_HISTORY=off: the install says it wants no generated history, from the route and the CLI as well as at boot.
 */
export function historyAvailability(deps: AppDeps): { ok: true } | { ok: false; reason: HistoryBlock } {
  const { db } = deps;
  if (deps.env.DATA_MODE !== 'fictional') return { ok: false, reason: 'not_fictional' };
  if (deps.env.DEMO_HISTORY === 'off') return { ok: false, reason: 'disabled' };
  if (deps.connectors.forRole('pms') === null) return { ok: false, reason: 'no_pms' };
  if (db.prepare('SELECT 1 FROM crm_patients LIMIT 1').get() === undefined) return { ok: false, reason: 'mirror_empty' };
  if (readStored(db)?.state === 'done') return { ok: false, reason: 'generated' };
  if (runningHistory.has(db)) return { ok: false, reason: 'running' };
  if (readNight(db)?.state === 'running') return { ok: false, reason: 'night_running' };
  // FD-87: a reset at any step but its own `history` one; that step is the reset starting this run
  const reset = resetStepOf(db);
  if (reset !== undefined && reset !== 'history') return { ok: false, reason: 'reset_running' };
  return { ok: true };
}

// ───────────── the days ─────────────

/**
 * One part's plan for one day: `growth.ts`'s `replay`, the one way a part is planned (the generator its seed, the day and its key
 * give). `planDay` uses it, and so does a part that needs what an earlier part plans: a replay works on the same episode ids.
 */
export const planPart = replay;

/** One day's actions, every part's, in time order (parts that tie keep their order). Each part draws from its own seeded generator. */
export function planDay(ctx: HistoryContext, d: LocalDate): HistoryAction[] {
  return HISTORY_PARTS.flatMap((part) => planPart(ctx, d, part)).sort((a, b) => a.at.getTime() - b.at.getTime());
}

const addCounts = (a: Record<string, number>, b: DayCounts): Record<string, number> => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
};

const classOf = (err: unknown): string => {
  const name = err instanceof Error ? err.constructor.name : 'Error';
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'Error';
};

const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Starts the history and answers with its last state when it ends: `done`, `interrupted` (the signal, or `stopHistory`)
 * or `failed`. Everything up to the first await is synchronous, so `historyState` already reads `running` when the call
 * returns. Rejects, changing nothing, with HistoryBlockedError when it cannot start, and RangeError for a window outside
 * 28 to 91 whole days. A run that was interrupted or failed after writing days resumes after `done_through`, with its own
 * seed and window whatever it is asked for.
 */
export async function generateHistory(deps: AppDeps, o: { seed: number; days: number; actor: AuditInput['actor']; signal?: AbortSignal }): Promise<DemoHistoryView> {
  const { db } = deps;
  const available = historyAvailability(deps);
  if (!available.ok) throw new HistoryBlockedError(available.reason);

  const prior = readStored(db);
  const resume = prior !== null && prior.done_through !== null ? prior : null;
  if (resume === null && (!Number.isInteger(o.days) || o.days < MIN_DAYS || o.days > MAX_DAYS)) throw new RangeError(`days must be a whole number from ${MIN_DAYS} to ${MAX_DAYS}`);
  const base: Stored =
    resume ??
    (() => {
      const anchor = now();
      const w = historyWindow(anchor, o.days);
      return { state: 'running', seed: o.seed, days: o.days, anchor: anchor.toISOString(), from: w.from, to: w.to, done_through: null, counts: {}, generated_at: null, error_class: null };
    })();
  db.transaction(() => {
    saveStored(db, { ...base, state: 'running', generated_at: null, error_class: null });
    recordAudit(db, { actor: o.actor, action: 'demo.history', target: { kind: 'demo', id: 'history' }, detail: { days: base.days } });
  }).immediate();

  const stop = new AbortController();
  const signal = o.signal ? AbortSignal.any([stop.signal, o.signal]) : stop.signal;
  const holder: RunningHistory = { stop, done: Promise.resolve(historyState(db)) };
  runningHistory.set(db, holder);
  holder.done = write(deps, base, resume !== null, signal).finally(() => {
    if (runningHistory.get(db) === holder) runningHistory.delete(db);
  });
  return holder.done;
}

/** The app is closing: a running history stops between days and is saved `interrupted`. */
export async function stopHistory(db: Db): Promise<void> {
  const held = runningHistory.get(db);
  if (!held) return;
  held.stop.abort();
  await held.done;
}

/**
 * The one sync history makes (FD-102): FD-74's visibility sync, when the install has a `visibility` connector and no snapshot is
 * stored yet, so the Search visibility page is not empty beside a history. It never throws for the connector (syncVisibility
 * records and logs the class itself); anything else that goes wrong here is logged by its class too, and the history goes on.
 * The reputation and social parts read what FD-70's and FD-77's own syncs stored, and never sync.
 */
async function firstVisibilitySync(deps: AppDeps, signal: AbortSignal): Promise<void> {
  if (deps.connectors.forRole('visibility') === null || syncState(deps.db).as_of !== null) return;
  try {
    await syncVisibility(deps, signal);
  } catch (err) {
    // noqa: BLE001 — the history does not depend on it; the class only is logged
    deps.log.warn({ err_class: classOf(err) }, 'demo history visibility sync failed');
  }
}

async function write(deps: AppDeps, base: Stored, resumed: boolean, signal: AbortSignal): Promise<DemoHistoryView> {
  const { db, log } = deps;
  const t0 = performance.now();
  let counts = base.counts;
  let doneThrough = base.done_through;
  const finish = (state: Stored['state'], error: string | null): DemoHistoryView => {
    saveStored(db, { ...base, state, counts, done_through: doneThrough, generated_at: state === 'done' ? new Date(realNowMs()).toISOString() : null, error_class: error });
    log.info({ state, days: base.days, counts, ms: Math.round(performance.now() - t0), ...(error ? { err_class: error } : {}) }, 'demo history ended');
    return historyState(db);
  };
  try {
    log.info({ days: base.days, resumed, parts: HISTORY_PARTS.map((p) => p.key) }, 'demo history started');
    await firstVisibilitySync(deps, signal);
    const ctx = await buildHistoryContext(deps, { seed: base.seed, anchor: new Date(base.anchor), days: base.days }, signal);
    for (let d = doneThrough === null ? ctx.from : addDays(doneThrough, 1); d <= ctx.to; d = addDays(d, 1)) {
      if (signal.aborted) return finish('interrupted', null);
      const started = performance.now();
      const actions = planDay(ctx, d);
      const { added, merged } = db
        .transaction(() => {
          const added = executeDay(db, ctx, d, actions);
          const merged = addCounts(counts, added);
          saveStored(db, { ...base, state: 'running', counts: merged, done_through: d, generated_at: null, error_class: null });
          return { added, merged };
        })
        .immediate();
      counts = merged;
      doneThrough = d;
      log.debug({ day: d, ms: Math.round(performance.now() - started), actions: actions.length, ...added }, 'demo history day');
      await yieldToLoop();
    }
    return finish('done', null);
  } catch (err) {
    // A signal that fired while the context was being read stops the run, it did not fail
    return signal.aborted ? finish('interrupted', null) : finish('failed', classOf(err));
  }
}
