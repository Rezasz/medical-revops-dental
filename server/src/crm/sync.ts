// The CRM sync from Dentrix (spec §6.8 "Sync"): fills the local mirror through the `pms` connector. A full sync on
// first connect and nightly, an incremental one from Dentrix's change log every few minutes, and a refresh of one
// patient when a record or conversation opens. Every write goes through crm/store.ts; the three kinds of run share one
// lock. Logs carry the run kind, counts, record ids and error classes, never a name, phone, email or date of birth.

import type { RoleClient } from '../connectors/client.js';
import type { ToolInput, ToolName, ToolOutput } from '../connectors/roles.js';
import { PRACTICE_TIME_ZONE, type SyncCounts, type SyncResult } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { Appointment, Balance, Patient, PmsChange, TreatmentPlan } from '../integrations/contracts/pms.js';
import { now, nowMs, realNowMs } from '../lib/clock.js';
import { addDays, localParts } from '../lib/time.js';
import {
  advanceCursor,
  applyChangesPage,
  applyFull,
  applyPatientOverview,
  applyRereadVisits,
  crmLock,
  CursorMovedError,
  recordRun,
  removePatient,
  syncCursor,
  unlistedLiveVisitIds,
  zeroCounts,
  type ChangesPage,
} from './store.js';

export type { SyncResult } from '../contracts.js';

/** How long a run waits for another to finish before it answers busy. */
const LOCK_WAIT_MS = 10_000;
const PATIENTS_PER_PAGE = 200;
const CHANGES_PER_PAGE = 500;
const IDS_PER_CALL = 100;
/** list_appointments takes at most 62 days from one date to the other; a window of 62 days stays inside that. */
const WINDOW_DAYS = 62;
const HISTORY_DAYS = 1100;
const AHEAD_DAYS = 400;
/** A one-patient refresh sends at most one request in this long (practice time). */
const REFRESH_EVERY_MS = 60_000;
// The run limits (FD-18's review): a Dentrix that pages forever, or answers slowly forever, must not hold the lock for
// days or pass a cut-short listing off as the whole of it. A run that hits one fails `runaway`.
/** A full sync walks at most this many pages of each listing it pages (list_patients). */
export const MAX_LIST_PAGES = 1_000;
/** An incremental sync walks at most this many pages of list_changes. */
export const MAX_CHANGE_PAGES = 10_000;
/** Every run stops after this long (real time). */
export const MAX_RUN_MS = 15 * 60_000;

/** The limits a run keeps. Tests lower them through runFullSync's and runIncrementalSync's last argument; the app never passes it. */
export interface SyncLimits {
  listPages: number;
  changePages: number;
  runMs: number;
}

type Pms = RoleClient<'pms'>;
type Kind = SyncResult['kind'];

/** One run holding the lock: the caller's signal, the run's own deadline, and both joined for every Dentrix call. */
interface RunScope {
  caller: AbortSignal | undefined;
  deadline: AbortSignal;
  signal: AbortSignal;
  limits: SyncLimits;
}

/** A connector call that failed: the run stops, and nothing of what it was fetching is written. */
class FetchFailed extends Error {
  override name = 'FetchFailed';
  constructor(readonly code: string) {
    super(`pms call failed: ${code}`);
  }
}

/** A run that walked more pages than its limit allows. */
class Runaway extends Error {
  override name = 'Runaway';
  constructor() {
    super('crm sync ran past its page limit');
  }
}

/** A run whose caller let go, or whose deadline passed, between two steps. */
class Stopped extends Error {
  override name = 'Stopped';
  constructor() {
    super('crm sync stopped');
  }
}

function checkpoint(signal: AbortSignal): void {
  if (signal.aborted) throw new Stopped();
}

async function fetchOk<N extends ToolName<'pms'>>(pms: Pms, tool: N, args: ToolInput<'pms', N>, signal: AbortSignal): Promise<ToolOutput<'pms', N>> {
  checkpoint(signal);
  const result = await pms.call(tool, args, signal);
  if (!result.ok) throw new FetchFailed(result.code);
  return result.value;
}

/** A patient-scoped call: null when Dentrix no longer has the patient (removed owners, FD-9's review). */
async function fetchUnlessGone<N extends ToolName<'pms'>>(
  pms: Pms,
  tool: N,
  args: ToolInput<'pms', N>,
  signal: AbortSignal,
): Promise<ToolOutput<'pms', N> | null> {
  checkpoint(signal);
  const result = await pms.call(tool, args, signal);
  if (result.ok) return result.value;
  if (result.code === 'not_found') return null;
  throw new FetchFailed(result.code);
}

/** A code, never a message: a SQLite message can quote a value. */
function errorClassOf(err: unknown): string {
  if (err instanceof FetchFailed) return err.code;
  if (err instanceof CursorMovedError) return 'cursor_moved';
  return err instanceof Error ? err.name : 'error';
}

/** Why a run stopped early, if it did: its deadline (runaway) or its caller (aborted). A call cut short answers timeout. */
function stopClass(scope: RunScope): 'runaway' | 'aborted' | null {
  if (scope.deadline.aborted) return 'runaway';
  if (scope.caller?.aborted) return 'aborted';
  return null;
}

function runErrorClass(err: unknown, scope: RunScope): string {
  if (err instanceof Runaway) return 'runaway';
  return stopClass(scope) ?? errorClassOf(err);
}

const done = (kind: Kind, counts: SyncCounts, lastSeq: number | null): SyncResult => ({ kind, ok: true, error_class: null, counts, last_seq: lastSeq });
const failed = (kind: Kind, errorClass: string, counts: SyncCounts = zeroCounts(), lastSeq: number | null = null): SyncResult => ({
  kind,
  ok: false,
  error_class: errorClass,
  counts,
  last_seq: lastSeq,
});

const ID_LIKE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** A caller's id goes into a log line only when it looks like one. */
const logId = (id: string): string => (ID_LIKE.test(id) ? id : 'invalid');

function logRun(deps: AppDeps, result: SyncResult, started: number, extra: Record<string, string> = {}): SyncResult {
  const line = { kind: result.kind, ok: result.ok, error_class: result.error_class, counts: result.counts, last_seq: result.last_seq, ms: realNowMs() - started, ...extra };
  if (result.ok) deps.log.info(line, 'crm sync');
  else deps.log.warn(line, 'crm sync');
  return result;
}

/** A failed full or incremental run, recorded for the status; the cursor stays where the last good page left it. */
function failRun(deps: AppDeps, kind: 'full' | 'incremental', code: string, counts: SyncCounts = zeroCounts()): SyncResult {
  try {
    recordRun(deps.db, kind, { ok: false, error_class: code, counts });
  } catch (recordErr) {
    deps.log.error({ kind, err_class: errorClassOf(recordErr) }, 'crm sync state not recorded');
  }
  let lastSeq: number | null = null;
  try {
    lastSeq = syncCursor(deps.db).lastSeq;
  } catch {
    // the database is gone (shutting down): the result says so through its error class already
  }
  return failed(kind, code, counts, lastSeq);
}

/**
 * Runs body holding the lock all three kinds share; busy after waiting LOCK_WAIT_MS, aborted when the caller lets go
 * while it waits. Takes a free lock at once. The run's deadline starts once the lock is held.
 */
async function exclusive(
  deps: AppDeps,
  kind: Kind,
  signal: AbortSignal | undefined,
  limits: Partial<SyncLimits> | undefined,
  body: (scope: RunScope) => Promise<SyncResult>,
): Promise<SyncResult> {
  const lock = crmLock(deps.db);
  if (!(await lock.acquire(LOCK_WAIT_MS, signal))) return failed(kind, signal?.aborted ? 'aborted' : 'busy');
  const resolved: SyncLimits = {
    listPages: limits?.listPages ?? MAX_LIST_PAGES,
    changePages: limits?.changePages ?? MAX_CHANGE_PAGES,
    runMs: limits?.runMs ?? MAX_RUN_MS,
  };
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), resolved.runMs);
  timer.unref?.();
  const joined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  try {
    return await body({ caller: signal, deadline: deadline.signal, signal: joined, limits: resolved });
  } finally {
    clearTimeout(timer);
    lock.release();
  }
}

function noPms(deps: AppDeps, kind: Kind): SyncResult {
  return logRun(deps, failed(kind, 'no_pms'), realNowMs());
}

// ------------------------------------------------------------------------------------------------ full

export async function runFullSync(deps: AppDeps, signal?: AbortSignal, limits?: Partial<SyncLimits>): Promise<SyncResult> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return noPms(deps, 'full');
  return exclusive(deps, 'full', signal, limits, (scope) => fullLocked(deps, pms, scope));
}

/** A full sync that fails, for any cause, writes nothing but the failure to the status. */
async function fullLocked(deps: AppDeps, pms: Pms, scope: RunScope): Promise<SyncResult> {
  const started = realNowMs();
  const { signal } = scope;
  try {
    // The head first: anything that changes while the rest is read comes again in the next incremental sync.
    const head = (await fetchOk(pms, 'list_changes', { since: 0, limit: 1 }, signal)).last_seq;
    const { providers } = await fetchOk(pms, 'list_providers', {}, signal);

    const patients = new Map<string, Patient>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      // A list cut short is not the whole list: applied, it would delete every patient past the cut.
      if (pages++ >= scope.limits.listPages) throw new Runaway();
      const page: ToolOutput<'pms', 'list_patients'> = await fetchOk(pms, 'list_patients', { limit: PATIENTS_PER_PAGE, ...(cursor ? { cursor } : {}) }, signal);
      for (const p of page.patients) patients.set(p.id, p);
      cursor = page.next_cursor;
    } while (cursor);

    const today = localParts(now(), PRACTICE_TIME_ZONE).date;
    const range = { from: addDays(today, -HISTORY_DAYS), to: addDays(today, AHEAD_DAYS) };
    const appointments = new Map<string, Appointment>();
    for (let from = range.from; from <= range.to; from = addDays(from, WINDOW_DAYS)) {
      const last = addDays(from, WINDOW_DAYS - 1);
      const to = last < range.to ? last : range.to;
      const { appointments: found } = await fetchOk(pms, 'list_appointments', { from, to }, signal);
      for (const a of found) appointments.set(a.id, a);
    }
    const { plans } = await fetchOk(pms, 'list_treatment_plans', {}, signal);
    const { balances } = await fetchOk(pms, 'list_balances', {}, signal);

    // The apply is synchronous: once past this check, nothing can stop the run halfway through it.
    checkpoint(signal);
    const counts = applyFull(deps.db, { head, providers, patients: [...patients.values()], appointments: [...appointments.values()], plans, balances, range });
    return logRun(deps, done('full', counts, head), started);
  } catch (err) {
    return logRun(deps, failRun(deps, 'full', runErrorClass(err, scope)), started);
  }
}

// ------------------------------------------------------------------------------------------------ incremental

/** A full sync when the mirror was never fully synced. */
export async function runIncrementalSync(deps: AppDeps, signal?: AbortSignal, limits?: Partial<SyncLimits>): Promise<SyncResult> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return noPms(deps, 'incremental');
  return exclusive(deps, 'incremental', signal, limits, async (scope) => {
    const { lastSeq, fullSyncedAt } = syncCursor(deps.db);
    if (lastSeq === null || fullSyncedAt === null) return fullLocked(deps, pms, scope);
    return incrementalLocked(deps, pms, lastSeq, scope);
  });
}

const unique = (values: Iterable<string>): string[] => [...new Set(values)];

function addCounts(into: SyncCounts, more: SyncCounts): void {
  into.patients += more.patients;
  into.appointments += more.appointments;
  into.plans += more.plans;
  into.balances += more.balances;
  into.removed += more.removed;
}

/**
 * Everything one page of changes needs, fetched before anything is written. `balancesAfter` is the change-log head
 * at the last balances fetch of this run: a balance change at or before it is already in that fetch.
 */
async function fetchPage(
  pms: Pms,
  changes: readonly PmsChange[],
  balancesAfter: number | null,
  signal: AbortSignal,
): Promise<Omit<ChangesPage, 'from' | 'to'>> {
  const of = (kind: PmsChange['kind']) => changes.filter((c) => c.kind === kind);

  const patients: Patient[] = [];
  const gone = new Set<string>();
  for (const id of unique(of('patient').map((c) => c.id))) {
    const found = await fetchUnlessGone(pms, 'get_patient', { patient_id: id }, signal);
    if (found) patients.push(found.patient);
    else gone.add(id);
  }

  const appointments: Appointment[] = [];
  const removedAppointments: string[] = [];
  const visitIds = unique(of('appointment').map((c) => c.id));
  for (let i = 0; i < visitIds.length; i += IDS_PER_CALL) {
    const found = await fetchOk(pms, 'get_appointments', { ids: visitIds.slice(i, i + IDS_PER_CALL) }, signal);
    appointments.push(...found.appointments);
    removedAppointments.push(...found.missing);
  }

  const planOwners: { patientId: string; plans: TreatmentPlan[] }[] = [];
  const planChanges = of('treatment_plan');
  for (const owner of unique(planChanges.flatMap((c) => (c.patient_id === null ? [] : [c.patient_id])))) {
    if (gone.has(owner)) continue;
    const found = await fetchUnlessGone(pms, 'list_treatment_plans', { patient_id: owner }, signal);
    if (found) planOwners.push({ patientId: owner, plans: found.plans });
    else gone.add(owner);
  }
  // An owner no longer known (removed before FD-10 kept owners): removed by kind and id.
  const removedPlans = unique(planChanges.filter((c) => c.patient_id === null).map((c) => c.id));

  let balances: Balance[] | null = null;
  if (of('balance').some((c) => balancesAfter === null || c.seq > balancesAfter)) {
    balances = (await fetchOk(pms, 'list_balances', {}, signal)).balances;
  }
  return { patients, removedPatients: [...gone], appointments, removedAppointments, planOwners, removedPlans, balances };
}

/** A failed incremental keeps the pages it committed; the cursor stays at the last of them. */
async function incrementalLocked(deps: AppDeps, pms: Pms, start: number, scope: RunScope): Promise<SyncResult> {
  const started = realNowMs();
  const { signal } = scope;
  const counts = zeroCounts();
  let cursor = start;
  let balancesAfter: number | null = null;
  try {
    for (let pages = 0; ; pages++) {
      if (pages >= scope.limits.changePages) throw new Runaway();
      const answer = await fetchOk(pms, 'list_changes', { since: cursor, limit: CHANGES_PER_PAGE }, signal);
      // A log that starts below our cursor was replaced wholesale: only a full sync can tell what changed.
      if (answer.last_seq < cursor) return fullLocked(deps, pms, scope);
      // A full page ends at its last change; a short one at the head, since Dentrix's own bookkeeping changes sit
      // after the last listed one (FD-10's review, M1).
      const lastListed = answer.changes.at(-1);
      const next = answer.changes.length === CHANGES_PER_PAGE && lastListed ? lastListed.seq : answer.last_seq;
      if (answer.changes.length === 0) {
        if (next !== cursor) advanceCursor(deps.db, cursor, next);
        cursor = next;
        break;
      }
      const page = await fetchPage(pms, answer.changes, balancesAfter, signal);
      if (page.balances) balancesAfter = answer.last_seq;
      checkpoint(signal);
      addCounts(counts, applyChangesPage(deps.db, { from: cursor, to: next, ...page }));
      cursor = next;
    }
    recordRun(deps.db, 'incremental', { ok: true, error_class: null, counts });
    return logRun(deps, done('incremental', counts, cursor), started);
  } catch (err) {
    return logRun(deps, failRun(deps, 'incremental', runErrorClass(err, scope), counts), started);
  }
}

// ------------------------------------------------------------------------------------------------ one patient

// The last refresh of each patient, per database: what it answered and when it asked (practice time).
const recentRefreshes = new WeakMap<Db, Map<string, { at: number; result: SyncResult }>>();

function refreshesOf(db: Db): Map<string, { at: number; result: SyncResult }> {
  let seen = recentRefreshes.get(db);
  if (!seen) {
    seen = new Map();
    recentRefreshes.set(db, seen);
  }
  return seen;
}

/** Under a minute old. One stamped in the future (the demo clock moved back since) has expired. */
const fresh = (at: number): boolean => {
  const age = nowMs() - at;
  return age >= 0 && age < REFRESH_EVERY_MS;
};

/** The last result for the patient while it is under a minute old, else null. */
function throttled(seen: Map<string, { at: number; result: SyncResult }>, patientId: string): SyncResult | null {
  const last = seen.get(patientId);
  if (last && fresh(last.at)) return last.result;
  return null;
}

function remember(seen: Map<string, { at: number; result: SyncResult }>, patientId: string, at: number, result: SyncResult): void {
  if (seen.size >= 1_000) {
    for (const [id, entry] of seen) if (!fresh(entry.at)) seen.delete(id);
  }
  seen.set(patientId, { at, result });
}

/** Only what Dentrix answered is kept for the minute; a run that never heard back (busy, aborted, timeout, …) is not. */
const dentrixAnswered = (result: SyncResult): boolean => result.ok || result.error_class === 'bad_output';

/** Every part of the chart belongs to the patient asked for: a write never lands on someone else. */
function answersFor(ov: ToolOutput<'pms', 'get_patient_overview'>, patientId: string): boolean {
  return (
    ov.patient.id === patientId &&
    [...ov.upcoming, ...ov.recent].every((a) => a.patient_id === patientId) &&
    ov.open_plans.every((p) => p.patient_id === patientId) &&
    (ov.balance === null || ov.balance.patient_id === patientId)
  );
}

/**
 * The overview leaves out a visit cancelled in Dentrix (and any past the ten upcoming and twenty recent it lists), so
 * the patient's mirrored scheduled and confirmed visits it did not list are read again by id and stored as Dentrix
 * answers, with their status and updated time. A cancel is never inferred from a visit's absence: only an id Dentrix
 * lists as missing is removed. Every batch is fetched before anything is written, so a failed call leaves those rows
 * as they are; the result is then failed with the call's code, the overview's own rows (already applied) counted.
 */
async function rereadUnlisted(deps: AppDeps, pms: Pms, patientId: string, listed: readonly Appointment[], counts: SyncCounts, scope: RunScope): Promise<SyncResult> {
  try {
    const ids = unlistedLiveVisitIds(deps.db, patientId, listed.map((a) => a.id));
    const asked = new Set(ids);
    const visits: Appointment[] = [];
    const missing: string[] = [];
    for (let i = 0; i < ids.length; i += IDS_PER_CALL) {
      const found = await fetchOk(pms, 'get_appointments', { ids: ids.slice(i, i + IDS_PER_CALL) }, scope.signal);
      visits.push(...found.appointments);
      missing.push(...found.missing);
    }
    // Only the visits asked for, and only this patient's: a write never lands on another row or another patient.
    if (visits.some((a) => !asked.has(a.id) || a.patient_id !== patientId) || missing.some((id) => !asked.has(id))) {
      return failed('patient', 'bad_output', counts);
    }
    checkpoint(scope.signal);
    addCounts(counts, applyRereadVisits(deps.db, patientId, visits, missing));
    return done('patient', counts, null);
  } catch (err) {
    return failed('patient', runErrorClass(err, scope), counts);
  }
}

/**
 * One patient's chart from Dentrix (get_patient_overview): the patient, upcoming and recent visits, open plans and
 * balance, then the mirrored live visits the overview left out, read again by id (rereadUnlisted); older history is
 * left as it is. A patient Dentrix no longer has is removed. At most one request a minute per patient: a second call
 * inside the minute answers the last result and sends nothing. `force` skips that minute (still under the lock); only
 * a caller that has just written to Dentrix passes it.
 */
export async function refreshPatient(deps: AppDeps, patientId: string, signal?: AbortSignal, opts: { force?: boolean } = {}): Promise<SyncResult> {
  const seen = refreshesOf(deps.db);
  const force = opts.force === true;
  const recent = force ? null : throttled(seen, patientId);
  if (recent) return recent;
  const pms = deps.connectors.forRole('pms');
  if (!pms) return noPms(deps, 'patient');
  return exclusive(deps, 'patient', signal, undefined, async (scope) => {
    // Another call for the same patient may have run while this one waited for the lock.
    const meanwhile = force ? null : throttled(seen, patientId);
    if (meanwhile) return meanwhile;
    const started = realNowMs();
    const at = nowMs();
    let result: SyncResult;
    try {
      checkpoint(scope.signal);
      const answer = await pms.call('get_patient_overview', { patient_id: patientId }, scope.signal);
      if (answer.ok && !answersFor(answer.value, patientId)) {
        result = failed('patient', 'bad_output');
      } else if (answer.ok) {
        const ov = answer.value;
        const listed = [...ov.upcoming, ...ov.recent];
        const counts = applyPatientOverview(deps.db, { patient: ov.patient, visits: listed, openPlans: ov.open_plans, balance: ov.balance });
        result = await rereadUnlisted(deps, pms, patientId, listed, counts, scope);
      } else if (answer.code === 'not_found') {
        result = done('patient', { ...zeroCounts(), removed: removePatient(deps.db, patientId) }, null);
      } else {
        result = failed('patient', stopClass(scope) ?? answer.code);
      }
    } catch (err) {
      result = failed('patient', runErrorClass(err, scope));
    }
    if (dentrixAnswered(result)) remember(seen, patientId, at, result);
    return logRun(deps, result, started, { patient_id: logId(patientId) });
  });
}
