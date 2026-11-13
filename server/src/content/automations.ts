// The content automations' runner (FD-76, spec §6.9 Content > Automations). An automation only ever makes drafts: each
// item is made with FD-75's createItem as the system actor, and FD-75's submitItem then puts it in review (or in needs
// consent). Nothing here approves, schedules or publishes. Every automation is off until an admin switches it on, and
// nothing older than `on_since` is a source, so switching on never back-fills.
//
// The claim is the guard: `content_automation_runs (automation, source_ref)` is the primary key, so a source is made once,
// ever, even with two runners on one database. Logs carry automation keys, source refs (ids), counts and error codes:
// never a review's, article's or patient's words or name.
//
// This file merges with git's union driver (.gitattributes): a new automation adds one import line after the last import
// and one entry at CONTENT_AUTOMATIONS' end, with a trailing comma.

import { recordAudit } from '../audit/index.js';
import { AUTOMATION_ERRORS, type AutomationError, type AutomationErrorCode, type AutomationView, type ContentItem, type IsoTime, type PracticeProfile } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { Actor } from '../exceptions/types.js';
import { now as clockNow, nowIso, realNowMs } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { blogToSeries } from './auto/blogToSeries.js';
import { closureNotice } from './auto/closureNotice.js';
import { consentReel } from './auto/consentReel.js';
import { reviewToPost } from './auto/reviewToPost.js';
import { weeklyTip } from './auto/weeklyTip.js';
import { auditActor, ContentError } from './core.js';
import { submitItem } from './store.js';
import { topAdsAutomation } from '../ads/contentAutomation.js';
import { submitOrphanDrafts, takeOrphanDrafts } from './reapDrafts.js';

const SYSTEM: Actor = { kind: 'system' };
const DEADLINE_MS = 60_000;
const DAY_MS = 86_400_000;
const RUN_NOW_EVERY_MS = 60_000;
export const CONTENT_AUTOMATIONS_EVERY_MS = 5 * 60_000;

export interface AutomationContext {
  /** the practice clock's now */
  now: Date;
  /** when the automation was switched on, practice time: nothing older is a source */
  on_since: IsoTime;
  profile: PracticeProfile;
  /** Run now: the time-of-day conditions are ignored; a claim, `on_since` and a closure's 7 days never are */
  manual: boolean;
  /** whether the source is already claimed: ask the model nothing for one that is */
  claimed(sourceRef: string): boolean;
  /**
   * INSERT OR IGNORE of the claim, then `make`, in one IMMEDIATE transaction. The item made is returned, null when another
   * runner or an earlier tick already holds the source. `make` returns null to claim a source with nothing made, so
   * that no later tick asks the model again. A `make` that throws leaves no claim.
   */
  claim(sourceRef: string, make: () => ContentItem | null): ContentItem | null;
  /** inside `make`: one more item of the same source (a series' 2nd and 3rd post), claimed under its own ref */
  alsoMade(sourceRef: string, item: ContentItem): void;
  /** FD-75's submitItem as the system, once per item made, after the claim's transaction has committed */
  submit(item: ContentItem): Promise<void>;
  /** the run's last_error: the first one noted stays; a run that ends without one clears it */
  note(code: AutomationError): void;
  /** the items this run has made so far */
  made(): number;
}

export interface ContentAutomation {
  key: string;
  label: string;
  trigger: string;
  order: number;
  /** returns the items made, as `ctx.made()` counts them */
  run(deps: AppDeps, ctx: AutomationContext, signal: AbortSignal): Promise<number>;
}

/** One automation per line, in `order`. */
export const CONTENT_AUTOMATIONS: readonly ContentAutomation[] = [
  reviewToPost,
  blogToSeries,
  weeklyTip,
  closureNotice,
  consentReel,
  topAdsAutomation,
];

// ───────────── the state ─────────────

interface StateRow {
  key: string;
  enabled: number;
  on_since: IsoTime | null;
  last_run_at: IsoTime | null;
  last_error: string | null;
  made_total: number;
}

function stateOf(db: Db, key: string): StateRow {
  return (db.prepare('SELECT * FROM content_automations WHERE key = ?').get(key) as StateRow | undefined) ?? { key, enabled: 0, on_since: null, last_run_at: null, last_error: null, made_total: 0 };
}

function viewOf(db: Db, a: ContentAutomation, now: Date): AutomationView {
  const s = stateOf(db, a.key);
  const since = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const made30 = db.prepare('SELECT COUNT(*) FROM content_automation_runs WHERE automation = ? AND item_id IS NOT NULL AND created_at >= ?').pluck().get(a.key, since) as number;
  return {
    key: a.key,
    label: a.label,
    trigger: a.trigger,
    enabled: s.enabled === 1,
    on_since: s.enabled === 1 ? s.on_since : null,
    last_run_at: s.last_run_at,
    made_total: s.made_total,
    made_30d: made30,
    last_error: (AUTOMATION_ERRORS as readonly string[]).includes(s.last_error ?? '') ? (s.last_error as AutomationError) : null,
  };
}

/** Every automation in `order`, with its switch, its last run and the drafts it made in the last 30 days. */
export function automationViews(db: Db, now: Date, list: readonly ContentAutomation[] = CONTENT_AUTOMATIONS): AutomationView[] {
  return [...list].sort((a, b) => a.order - b.order).map((a) => viewOf(db, a, now));
}

export function automationView(db: Db, key: string, now: Date, list: readonly ContentAutomation[] = CONTENT_AUTOMATIONS): AutomationView | null {
  const a = list.find((x) => x.key === key);
  return a ? viewOf(db, a, now) : null;
}

/**
 * Switches an automation on or off. On sets `on_since` to the practice clock's now; off clears it, so a later switch-on
 * never back-fills the time it was off. A switch to the state it is already in changes nothing and is not audited.
 * Null for a key that is not an automation.
 */
export function switchAutomation(db: Db, key: string, enabled: boolean, actor: Actor, list: readonly ContentAutomation[] = CONTENT_AUTOMATIONS): AutomationView | null {
  if (!list.some((a) => a.key === key)) return null;
  const at = clockNow();
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO content_automations (key) VALUES (?)').run(key);
    const cur = stateOf(db, key);
    if ((cur.enabled === 1) === enabled) return;
    db.prepare('UPDATE content_automations SET enabled = ?, on_since = ? WHERE key = ?').run(enabled ? 1 : 0, enabled ? at.toISOString() : null, key);
    auditAutomation(db, actor, enabled ? 'content.automation_on' : 'content.automation_off', key, { automation: key });
  }).immediate();
  return automationView(db, key, at, list);
}

// ───────────── the runner ─────────────

/** A Run now or switch refusal the routes answer as `{ error: code }`. Its message is the code. */
export class AutomationRefusal extends Error {
  override name = 'AutomationRefusal';
  constructor(
    readonly code: AutomationErrorCode | 'not_found',
    readonly status: number,
  ) {
    super(code);
  }
}

function auditAutomation(db: Db, actor: Actor, action: 'content.automation_on' | 'content.automation_off' | 'content.automation_run', key: string, detail: Record<string, string | number>): void {
  recordAudit(db, { actor: auditActor(actor), action, target: { kind: 'content_automation', id: key }, detail });
}

const errClass = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

/** The practice's claim for one run: the context an automation sees. */
function contextFor(deps: AppDeps, a: ContentAutomation, now: Date, onSince: IsoTime, manual: boolean, signal: AbortSignal, state: { made: number; code: AutomationError | null }): AutomationContext {
  const { db } = deps;
  const insert = db.prepare('INSERT OR IGNORE INTO content_automation_runs (automation, source_ref, item_id, created_at) VALUES (?, ?, NULL, ?)');
  return {
    now,
    on_since: onSince,
    profile: getPracticeProfile(db, deps.log),
    manual,
    claimed: (ref) => db.prepare('SELECT 1 FROM content_automation_runs WHERE automation = ? AND source_ref = ?').get(a.key, ref) !== undefined,
    claim(ref, make) {
      const item = db
        .transaction(() => {
          if (insert.run(a.key, ref, nowIso()).changes === 0) return null;
          const made = make();
          if (made) db.prepare('UPDATE content_automation_runs SET item_id = ? WHERE automation = ? AND source_ref = ?').run(made.id, a.key, ref);
          return made;
        })
        .immediate();
      if (item) state.made += 1;
      return item;
    },
    alsoMade(ref, item) {
      insert.run(a.key, ref, nowIso());
      db.prepare('UPDATE content_automation_runs SET item_id = ? WHERE automation = ? AND source_ref = ?').run(item.id, a.key, ref);
      state.made += 1;
    },
    async submit(item) {
      try {
        await submitItem(deps, item.id, SYSTEM, signal);
      } catch (err) {
        // A draft that cannot go to review stays a draft for staff to read; the run goes on.
        if (!(err instanceof ContentError)) throw err;
        deps.log.warn({ automation: a.key, item: item.id, code: err.code }, 'content automation draft not submitted');
      }
    },
    note(code) {
      state.code ??= code;
    },
    made: () => state.made,
  };
}

/** One automation, with its 60-second deadline (real time): its count, and the code the run ended with. */
async function runOne(deps: AppDeps, a: ContentAutomation, row: StateRow, now: Date, manual: boolean, parent: AbortSignal): Promise<number> {
  const ctrl = new AbortController();
  const onAbort = (): void => ctrl.abort();
  parent.addEventListener('abort', onAbort);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, DEADLINE_MS);
  timer.unref();
  const state: { made: number; code: AutomationError | null } = { made: 0, code: null };
  let failed = false;
  try {
    await a.run(deps, contextFor(deps, a, now, row.on_since as IsoTime, manual, ctrl.signal, state), ctrl.signal);
  } catch (err) {
    failed = true;
    // The class only: an error's message can carry what it was reading.
    if (!timedOut && !parent.aborted) deps.log.warn({ automation: a.key, err_class: errClass(err) }, 'content automation failed');
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onAbort);
  }
  const code: AutomationError | null = timedOut ? 'timeout' : failed ? 'failed' : state.code;
  // A shutdown is not an error: the last code stays as it was.
  const stopped = parent.aborted && !timedOut;
  if (stopped) deps.db.prepare('UPDATE content_automations SET last_run_at = ?, made_total = made_total + ? WHERE key = ?').run(nowIso(), state.made, a.key);
  else deps.db.prepare('UPDATE content_automations SET last_run_at = ?, made_total = made_total + ?, last_error = ? WHERE key = ?').run(nowIso(), state.made, code, a.key);
  if (state.made > 0 || code !== null) deps.log.info({ automation: a.key, made: state.made, error: code }, 'content automation ran');
  return state.made;
}

/**
 * Runs the enabled automations, in `order`, one after another, each held to a 60-second deadline. An error records its
 * code (`failed`, or `timeout`) and the next automation goes on. `only` names one (Run now): that one only, when it is
 * on, with the time-of-day conditions ignored. Answers each automation that ran with the items it made.
 */
export async function runAutomations(deps: AppDeps, now: Date, signal: AbortSignal, only?: string, list: readonly ContentAutomation[] = CONTENT_AUTOMATIONS): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const a of [...list].sort((x, y) => x.order - y.order)) {
    if (signal.aborted) break;
    if (only !== undefined && a.key !== only) continue;
    deps.db.prepare('INSERT OR IGNORE INTO content_automations (key) VALUES (?)').run(a.key);
    const row = stateOf(deps.db, a.key);
    if (row.enabled !== 1 || row.on_since === null) continue;
    out[a.key] = await runOne(deps, a, row, now, only !== undefined, signal);
  }
  return out;
}

// ───────────── Run now ─────────────

/** Per database, automation key → real ms of its last Run now. A restart forgets, which is accepted. */
const ranNowIn = new WeakMap<Db, Map<string, number>>();

/**
 * Run now: an admin's one run of one automation. 404 for an unknown key, 409 automation_off when it is off, and at most
 * once a minute per automation, real time (429 rate_limited). Audited with the count made.
 */
export async function runAutomationNow(deps: AppDeps, key: string, actor: Actor, signal: AbortSignal, list: readonly ContentAutomation[] = CONTENT_AUTOMATIONS): Promise<{ automation: AutomationView; made: number }> {
  if (!list.some((a) => a.key === key)) throw new AutomationRefusal('not_found', 404);
  const row = stateOf(deps.db, key);
  if (row.enabled !== 1) throw new AutomationRefusal('automation_off', 409);
  let ranNow = ranNowIn.get(deps.db);
  if (!ranNow) ranNowIn.set(deps.db, (ranNow = new Map()));
  const at = realNowMs();
  const last = ranNow.get(key);
  if (last !== undefined && at - last < RUN_NOW_EVERY_MS) throw new AutomationRefusal('rate_limited', 429);
  ranNow.set(key, at);
  for (const [k, v] of ranNow) if (at - v >= RUN_NOW_EVERY_MS) ranNow.delete(k);
  const now = clockNow();
  const out = await runAutomations(deps, now, signal, key, list);
  const made = out[key] ?? 0;
  auditAutomation(deps.db, actor, 'content.automation_run', key, { automation: key, count: made });
  return { automation: viewOf(deps.db, list.find((a) => a.key === key)!, now), made };
}

// ───────────── the timed job ─────────────

/**
 * The job (started and stopped by jobs.ts): a timer every `everyMs` of real time (unref'd) runs the enabled automations
 * against the practice clock, so a demo-time jump runs whatever came due. A run is single-flight: a tick during one joins
 * it. `stop()` clears the timer, aborts the run in flight and waits for it, so the database outlives it.
 */
export function startContentAutomations(deps: AppDeps, everyMs = CONTENT_AUTOMATIONS_EVERY_MS, list: readonly ContentAutomation[] = CONTENT_AUTOMATIONS): { stop(): Promise<void> } {
  const ctrl = new AbortController();
  let current: Promise<void> | null = null;
  // FD-145: the drafts a dead process left unsubmitted, taken before any round of this process can make one, and
  // submitted as the first part of the first round, inside its single flight, so stop() waits for them too.
  let orphans: readonly number[] = takeOrphanDrafts(deps.db);
  const tick = (): void => {
    if (current || ctrl.signal.aborted) return;
    const reap = orphans;
    orphans = [];
    current = (reap.length > 0 ? submitOrphanDrafts(deps, reap, ctrl.signal) : Promise.resolve(0))
      .catch((err: unknown) => deps.log.warn({ err_class: errClass(err) }, 'content orphan drafts failed'))
      .then(() => runAutomations(deps, clockNow(), ctrl.signal, undefined, list))
      .then(() => undefined)
      .catch((err: unknown) => deps.log.warn({ err_class: errClass(err) }, 'content automations round failed'))
      .finally(() => {
        current = null;
      });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      ctrl.abort();
      await current;
    },
  };
}
