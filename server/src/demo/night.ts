import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { recordAudit, type AuditInput } from '../audit/index.js';
import { inboundIdle } from '../channels/inbound.js';
import type { NightBlock, NightPipKind, NightView } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { runningHistory } from './history/live.js';
import { resetStepOf } from './resetLock.js';
import { outreachPaused } from '../gate/gate.js';
import { now, realNowMs } from '../lib/clock.js';
import { MAX_OFFSET_MS, saveDemoOffset } from '../practice/demoTime.js';
import { getPracticeProfile } from '../practice/profile.js';
import { createMocksAdmin, type MocksAdmin } from './mocksAdmin.js';
import { nightSteps, nightWindow } from './nightPlan.js';

// Play the night (FD-48): demo time runs from closing to 07:00 in 15-minute steps. At each step the app moves its own
// clock and the mocks', ticks the real scheduler, asks the mocks' script for the replies now due (they arrive through
// the real signed webhooks), waits for the real assistant to answer them, and counts what the step added. Nothing is
// undone; FD-87's Reset demo is the way back. Logs carry the night id, the step time, counts and error classes only.

const KEY = 'demo_night';
export const MAX_PIPS = 200;
/** Real time, not demo time: the night's own limit. */
export const NIGHT_LIMIT_MS = 20 * 60_000;
export const MESSAGE_POLL_MS = 100;
export const MESSAGE_WAIT_MS = 10_000;
/** What one step may wait for the inbound chain and the assistant to go idle. */
export const SETTLE_MS = 90_000;

const KINDS = ['sent', 'reply', 'booked', 'handoff', 'opt_out', 'job'] as const satisfies readonly NightPipKind[];

// ───────────── the stored night ─────────────

const isoTime = z.iso.datetime();
const count = z.number().int().nonnegative();
const nightSchema = z.strictObject({
  id: z.string().regex(/^night_[a-z]{8}$/),
  state: z.enum(['running', 'done', 'failed', 'interrupted']),
  from: isoTime,
  to: isoTime,
  at: isoTime,
  started_at: isoTime,
  finished_at: isoTime.nullable(),
  error: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).nullable(),
  counts: z.strictObject({ sent: count, reply: count, booked: count, handoff: count, opt_out: count, job: count }),
  pips: z.array(z.strictObject({ at: isoTime, kind: z.enum(KINDS), n: z.number().int().positive() })).max(MAX_PIPS),
});

/** The last night, from the raw settings row `demo_night` (outside AppSettings and the settings API, as `demo_offset_ms` is). An unreadable row reads as no night. */
export function readNight(db: Db): NightView | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return null;
  const parsed = nightSchema.safeParse(parseJson<unknown>(row.value, null));
  return parsed.success ? parsed.data : null;
}

function saveNight(db: Db, view: NightView): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(view));
}

/** At boot: a night that was running when the process ended did not finish. */
export function markInterrupted(db: Db): void {
  const night = readNight(db);
  if (night?.state !== 'running') return;
  saveNight(db, { ...night, state: 'interrupted', finished_at: new Date(realNowMs()).toISOString() });
}

/**
 * Adds a step's counts as pips, one per kind with something in it. Past 200, a step's pips add to the last pip of the
 * same kind; a kind with none yet takes the place of the oldest pip of the commonest kind, so a rare event (an
 * opt-out) is never lost to a long night.
 */
export function addPips(pips: NightView['pips'], at: string, added: Record<NightPipKind, number>): NightView['pips'] {
  const out = [...pips];
  for (const kind of KINDS) {
    const n = added[kind];
    if (n <= 0) continue;
    if (out.length < MAX_PIPS) {
      out.push({ at, kind, n });
      continue;
    }
    const lastSame = out.findLastIndex((p) => p.kind === kind);
    if (lastSame >= 0) {
      out[lastSame] = { ...(out[lastSame] as NightView['pips'][number]), n: (out[lastSame] as NightView['pips'][number]).n + n };
      continue;
    }
    const tally = new Map<NightPipKind, number>();
    for (const p of out) tally.set(p.kind, (tally.get(p.kind) ?? 0) + 1);
    const commonest = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const drop = out.findIndex((p) => p.kind === commonest);
    out.splice(drop, 1);
    out.push({ at, kind, n });
  }
  return out;
}

// ───────────── who may start it ─────────────

// One night per process, held here and not on `deps`: it is the night's own handle (its abort and its promise), and a
// test that builds several apps in one process gets one holder each, keyed by the app's database.
interface Running {
  id: string;
  stop: AbortController;
  done: Promise<NightView>;
}
const running = new WeakMap<Db, Running>();

/** The first block that holds, in the order the panel reads them; else the window the night would play. */
export function nightAvailability(deps: AppDeps, at: Date): { ok: true; from: Date; to: Date } | { ok: false; reason: NightBlock } {
  // The night's patients are answered by the assistant: the patient chat's model (FD-83).
  if (!deps.chatModel.ready('patient_chat')) return { ok: false, reason: 'no_llm' };
  if (createMocksAdmin(deps.env) === null) return { ok: false, reason: 'no_mocks' };
  if (running.has(deps.db)) return { ok: false, reason: 'running' };
  // FD-78: the history writes days of rows under the same clock; the night waits for it
  if (runningHistory.has(deps.db)) return { ok: false, reason: 'history_running' };
  // FD-87: a reset clears and reseeds under the same clock; the night waits for it
  if (resetStepOf(deps.db) !== undefined) return { ok: false, reason: 'reset_running' };
  if (outreachPaused(deps.db)) return { ok: false, reason: 'outreach_paused' };
  const window = nightWindow(at, getPracticeProfile(deps.db, deps.log));
  // The cap is on the offset the last step will set, which is measured from real time: not from demo time.
  if (window.to.getTime() - realNowMs() > MAX_OFFSET_MS) return { ok: false, reason: 'demo_time_limit' };
  return { ok: true, ...window };
}

export class NightBlockedError extends Error {
  override name = 'NightBlockedError';
  constructor(readonly reason: NightBlock) {
    super(`the night is blocked: ${reason}`);
  }
}

class NightTimeout extends Error {
  override name = 'NightTimeout';
}

const classOf = (err: unknown): string => {
  const name = err instanceof Error ? err.constructor.name : 'Error';
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'Error';
};

// ───────────── counting ─────────────

interface Mark {
  steps: number;
  messages: number;
  events: number;
  optOuts: number;
  daily: Map<string, string>;
}

const maxOf = (db: Db, sql: string): number => (db.prepare(sql).pluck().get() as number | null) ?? 0;

/** Where each table stood when the step began: the step counts what has a higher id. */
function markTables(db: Db): Mark {
  return {
    steps: maxOf(db, 'SELECT MAX(id) FROM workflow_run_steps'),
    messages: maxOf(db, 'SELECT MAX(id) FROM conversation_messages'),
    events: maxOf(db, 'SELECT MAX(id) FROM conversation_events'),
    optOuts: maxOf(db, 'SELECT MAX(rowid) FROM channel_opt_outs'),
    daily: new Map((db.prepare('SELECT key, day FROM workflow_daily').all() as { key: string; day: string }[]).map((r) => [r.key, r.day])),
  };
}

/** What the step added, by new row ids. A daily job keeps one row and moves its day, so it is counted by the day that moved. */
function countSince(db: Db, m: Mark): Record<NightPipKind, number> {
  const n = (sql: string, id: number): number => db.prepare(sql).pluck().get(id) as number;
  const daily = (db.prepare('SELECT key, day FROM workflow_daily').all() as { key: string; day: string }[]).filter((r) => m.daily.get(r.key) !== r.day).length;
  return {
    sent: n("SELECT COUNT(*) FROM workflow_run_steps WHERE id > ? AND outcome = 'sent'", m.steps),
    reply: n("SELECT COUNT(*) FROM conversation_messages WHERE id > ? AND direction = 'in' AND kind = 'message'", m.messages),
    booked: n("SELECT COUNT(*) FROM conversation_events WHERE id > ? AND type = 'visit_booked'", m.events),
    handoff: n("SELECT COUNT(*) FROM conversation_events WHERE id > ? AND type = 'handoff'", m.events),
    opt_out: n('SELECT COUNT(*) FROM channel_opt_outs WHERE rowid > ?', m.optOuts),
    job: daily,
  };
}

// ───────────── waiting (real time: timers, never the demo clock) ─────────────

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Settles with `work`, or false once `ms` of real time or `signal` has passed first. */
async function within(work: Promise<unknown>, ms: number, signal: AbortSignal): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const cut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    onAbort = () => resolve(false);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work.then(() => true), cut]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** True once every fired text is a recorded message; false after 10 s (the night goes on). Polls every 100 ms. */
async function waitForMessages(db: Db, ids: readonly string[], signal: AbortSignal): Promise<boolean> {
  const has = db.prepare('SELECT 1 FROM conversation_messages WHERE provider_message_id = ? LIMIT 1');
  for (let waited = 0; ; waited += MESSAGE_POLL_MS) {
    if (ids.every((id) => has.get(id) !== undefined)) return true;
    if (waited >= MESSAGE_WAIT_MS || signal.aborted) return false;
    await sleep(MESSAGE_POLL_MS);
  }
}

// ───────────── the night ─────────────

const newId = (): string => `night_${Array.from({ length: 8 }, () => String.fromCharCode(97 + randomInt(26))).join('')}`;

/**
 * Starts a night and answers at once; it runs in the background and `done` settles with its last state (it never
 * rejects). Throws NightBlockedError, changing nothing, when the night cannot start.
 */
export function startNight(deps: AppDeps, actor: AuditInput['actor'], opts: { mocks?: MocksAdmin } = {}): { night: NightView; done: Promise<NightView> } {
  const { db, log } = deps;
  const availability = nightAvailability(deps, now());
  // `opts.mocks` is for tests: a stand-in that records what each step passes.
  const mocks = opts.mocks ?? createMocksAdmin(deps.env);
  if (!availability.ok) throw new NightBlockedError(availability.reason);
  if (mocks === null) throw new NightBlockedError('no_mocks');

  const startedAt = realNowMs();
  const view: NightView = {
    id: newId(),
    state: 'running',
    from: availability.from.toISOString(),
    to: availability.to.toISOString(),
    at: availability.from.toISOString(),
    started_at: new Date(startedAt).toISOString(),
    finished_at: null,
    error: null,
    counts: { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 },
    pips: [],
  };
  db.transaction(() => {
    saveNight(db, view);
    recordAudit(db, { actor, action: 'demo.play_night', target: { kind: 'night', id: view.id }, detail: { from: view.from, to: view.to } });
    // The demo offset is the setting the night moves (FD-58's controls write the same entry).
    recordAudit(db, { actor, action: 'settings.change', detail: { key: 'demo_offset' } });
  }).immediate();

  const stop = new AbortController();
  const holder: Running = { id: view.id, stop, done: Promise.resolve(view) };
  running.set(db, holder);
  holder.done = play(deps, mocks, view, startedAt, stop.signal).finally(() => {
    if (running.get(db) === holder) running.delete(db);
  });
  log.info({ night: view.id }, 'night started');
  return { night: structuredClone(view), done: holder.done };
}

/** The app is closing: a running night stops between steps and is saved `interrupted`. */
export async function stopNight(db: Db): Promise<void> {
  const held = running.get(db);
  if (!held) return;
  held.stop.abort();
  await held.done;
}

/**
 * The provider refs (`send_<send_log id>`, gate.ts) of the texts Recall sent since the night began, in id order. Only
 * a workflow of kind `recall` counts, and only a text that went out: the mocks' recall rules answer these and no
 * other workflow's.
 */
function recallRefs(db: Db, from: string): string[] {
  const ids = db
    .prepare(
      `SELECT s.id FROM send_log s JOIN workflows w ON w.key = s.workflow_key
       WHERE s.outcome = 'sent' AND s.at >= ? AND w.kind = 'recall' ORDER BY s.id`,
    )
    .pluck()
    .all(from) as number[];
  return ids.map((id) => `send_${id}`);
}

async function play(deps: AppDeps, mocks: MocksAdmin, view: NightView, startedAt: number, signal: AbortSignal): Promise<NightView> {
  const { db, log } = deps;
  let stepAt = view.from;
  const finish = (state: NightView['state'], error: string | null): NightView => {
    view.state = state;
    view.error = error;
    view.finished_at = new Date(realNowMs()).toISOString();
    try {
      saveNight(db, view);
    } catch {
      // The database is already closed (shutdown): there is nowhere left to write it.
    }
    return structuredClone(view);
  };

  try {
    await mocks.nightStart();
    for (const t of nightSteps(new Date(view.from), new Date(view.to))) {
      if (signal.aborted) return finish('interrupted', null);
      if (realNowMs() - startedAt > NIGHT_LIMIT_MS) throw new NightTimeout();
      stepAt = t.toISOString();

      const offset = t.getTime() - realNowMs();
      saveDemoOffset(db, offset);
      await mocks.setClock(offset);
      const mark = markTables(db);
      await deps.scheduler.tick();
      const { fired } = await mocks.nightStep({ recall_refs: recallRefs(db, view.from) });
      if (!(await waitForMessages(db, fired.map((f) => f.id), signal))) log.warn({ night: view.id, step: stepAt, fired: fired.length }, 'night wait timed out');
      // The inbound chain and the assistant's turns (their quiet period included): a reply and its booking are one step's.
      if (!(await within(Promise.all([inboundIdle(), deps.assistantTrigger.idle()]), SETTLE_MS, signal)) && !signal.aborted) {
        log.warn({ night: view.id, step: stepAt }, 'night settle timed out');
      }

      const added = countSince(db, mark);
      for (const kind of KINDS) view.counts[kind] += added[kind];
      view.pips = addPips(view.pips, stepAt, added);
      view.at = stepAt;
      saveNight(db, view);
      log.info({ night: view.id, step: stepAt, counts: added }, 'night step');
    }
    return finish('done', null);
  } catch (err) {
    const errClass = classOf(err);
    log.error({ night: view.id, step: stepAt, err_class: errClass }, 'night failed');
    return finish('failed', errClass);
  }
}
