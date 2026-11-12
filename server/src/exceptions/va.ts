// VA authorization (FD-55, spec §6.5): a VA patient's community-care authorization must cover each visit (stage 1, before
// the visit), and after the visit the treatment record goes back to the VA (stage 2). Both stages are rows of this one
// check, told apart by their ref (`appt:<id>` and `rec:<appointment id>`) and sharing one `ops_type`, because the engine
// finds a check by its item's `ops_type`. Only a failure or work for a person becomes an item. The VA portal is written
// only by `submit_record`, after the runner's lease, and never again by itself after a lost answer.

import { z } from 'zod';
import { whenLabel } from '../actions/slots.js';
import { PRACTICE_TIME_ZONE, type ChecklistLine, type ExceptionView, type ParamField } from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { VaAuthorization } from '../integrations/contracts/payerPortal.js';
import { LocalTime, type PatientDocument } from '../integrations/contracts/pms.js';
import { realNowMs } from '../lib/clock.js';
import { addDays, localParts, zonedInstant, type LocalDate } from '../lib/time.js';
import type { WorkflowSeed } from '../workflows/types.js';
import { cdtLabel } from './cdt.js';
import { shortDate } from './labels.js';
import { clearException, getCheckById, raiseException, upsertCheck } from './store.js';
import { ConnectorUnavailable, type ActionCtx, type Actor, type CheckRow, type ExceptionActionDef, type ExceptionCheck, type RunCounts } from './types.js';

const KEY = 'va_authorization';
const ENGINE_ACTOR: Actor = { kind: 'workflow', key: KEY };
const FOLLOW_MINUTES = 60;

export const vaSettings = z.strictObject({
  // An existing team's key: checked where the db is at hand (the engine at a tick, params), as a schema holds no db.
  team_key: z.string().trim().min(1).max(48),
  at: LocalTime.default('02:00'),
  record_days: z.number().int().min(3).max(30).default(14),
});
export type VaSettings = z.infer<typeof vaSettings>;

export type VaState = 'authorized' | 'failed' | 'confirmed' | 'to_send' | 'submitting' | 'record_sent' | 'unknown';

export const VA_SEED: WorkflowSeed = {
  key: KEY,
  name: 'VA authorization',
  description: "Before each VA patient's visit the community-care authorization must cover it, and after the visit the treatment record goes back to the VA. Only failures and records to send land here.",
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'billing', at: '02:00', record_days: 14 },
  on_in_atlantic: true,
  banner: null,
};

const LINES = [
  { id: 'found', label: 'Authorization on file', how: "The VA portal is asked for the patient's community-care authorization." },
  { id: 'approved', label: 'Authorization approved', how: 'The authorization is approved: not pending and not expired.' },
  { id: 'dates', label: 'Visit inside the dates', how: "The visit falls between the authorization's start and end dates." },
  { id: 'codes', label: 'Procedures covered', how: "Every procedure on the visit is on the authorization's approved list." },
  { id: 'visits', label: 'A visit left', how: "The authorization has a visit left once the patient's earlier booked visits are counted." },
  { id: 'notes', label: 'Notes document chosen', how: 'After the visit a person picks the chart document that goes to the VA with the treatment record.' },
] as const;
type LineId = (typeof LINES)[number]['id'];

const labelOf = (id: LineId): string => (LINES.find((l) => l.id === id) as (typeof LINES)[number]).label;
const line = (id: LineId, state: ChecklistLine['state'], detail: string | null): ChecklistLine => ({ id, label: labelOf(id), state, detail });

// ───────────── the evaluation (pure) ─────────────

/**
 * Whether the authorization covers one visit, line by line. `visitsAhead` is this patient's earlier future visits that
 * fall inside the authorization's dates: they use its visits first. With no authorization nothing else can be judged.
 */
export function evaluateVaVisit(auth: VaAuthorization | null, visit: { date: LocalDate; procedures: readonly string[] }, visitsAhead: number): ChecklistLine[] {
  if (auth === null) {
    return [line('found', 'failed', 'No VA authorization on file'), line('approved', 'na', null), line('dates', 'na', null), line('codes', 'na', null), line('visits', 'na', null)];
  }
  const uncovered = visit.procedures.filter((code) => !auth.approved_codes.includes(code));
  const dates =
    visit.date > auth.valid_until
      ? `Visit is after the authorization ends ${shortDate(auth.valid_until)}`
      : visit.date < auth.valid_from
        ? `Visit is before the authorization starts ${shortDate(auth.valid_from)}`
        : null;
  return [
    line('found', 'ok', null),
    auth.status === 'approved' ? line('approved', 'ok', null) : line('approved', 'failed', `VA authorization ${auth.status}`),
    line('dates', dates === null ? 'ok' : 'failed', dates),
    line('codes', uncovered.length === 0 ? 'ok' : 'failed', uncovered.length === 0 ? null : `Not covered: ${uncovered.map(cdtLabel).join(', ')}`),
    auth.visits_used + visitsAhead < auth.visits_allowed ? line('visits', 'ok', null) : line('visits', 'failed', 'No VA visits left'),
  ];
}

const firstFailed = (lines: readonly ChecklistLine[]): ChecklistLine | null => lines.find((l) => l.state === 'failed') ?? null;

/** The reason code of a failing line, and the words the item's title says of it. */
function reasonOf(lineId: string, auth: VaAuthorization | null): { code: string; words: string } {
  switch (lineId) {
    case 'found':
      return { code: 'no_authorization', words: 'not on file' };
    case 'approved':
      return auth?.status === 'expired' ? { code: 'authorization_expired', words: 'expired' } : { code: 'authorization_pending', words: 'pending' };
    case 'dates':
      return { code: 'outside_dates', words: 'does not cover the visit date' };
    case 'codes':
      return { code: 'not_covered', words: 'does not cover the procedures' };
    default:
      return { code: 'no_visits_left', words: 'has no visits left' };
  }
}

// ───────────── the mirror ─────────────

interface Visit {
  id: string;
  patient_id: string;
  date: LocalDate;
  start: string;
  status: string;
  codes: string[];
  startAt: Date;
}

interface VisitRaw {
  id: string;
  patient_id: string;
  date: string;
  start: string;
  status: string;
  procedures: string;
}

const CDT = /^D\d{4}$/;
const visitOf = (r: VisitRaw): Visit => ({
  id: r.id,
  patient_id: r.patient_id,
  date: r.date,
  start: r.start,
  status: r.status,
  codes: parseJson<unknown[]>(r.procedures, []).filter((c): c is string => typeof c === 'string' && CDT.test(c)).slice(0, 50),
  startAt: zonedInstant(r.date, r.start, PRACTICE_TIME_ZONE),
});

const byTime = (a: Visit, b: Visit): number => a.startAt.getTime() - b.startAt.getTime() || a.id.localeCompare(b.id);

function getVisit(db: Db, appointmentId: string): Visit | null {
  const r = db.prepare('SELECT id, patient_id, date, start, status, procedures FROM crm_appointments WHERE id = ?').get(appointmentId) as VisitRaw | undefined;
  return r ? visitOf(r) : null;
}

/** Visits of VA patients, `scheduled` or `confirmed`, starting after `now`, soonest first. */
function futureVisits(db: Db, now: Date): Visit[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.patient_id, a.date, a.start, a.status, a.procedures
       FROM crm_appointments a JOIN crm_patients p ON p.id = a.patient_id
       WHERE p.insurance_plan_type = 'va' AND a.status IN ('scheduled', 'confirmed') AND a.date >= ?`,
    )
    .all(localParts(now, PRACTICE_TIME_ZONE).date) as VisitRaw[];
  return rows
    .map(visitOf)
    .filter((v) => v.startAt.getTime() > now.getTime())
    .sort(byTime);
}

/** Visits of VA patients completed on or after `from` (a practice date) and not after `to`, oldest first. */
function completedVisits(db: Db, from: LocalDate, to: LocalDate): Visit[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.patient_id, a.date, a.start, a.status, a.procedures
       FROM crm_appointments a JOIN crm_patients p ON p.id = a.patient_id
       WHERE p.insurance_plan_type = 'va' AND a.status = 'completed' AND a.date >= ? AND a.date <= ?`,
    )
    .all(from, to) as VisitRaw[];
  return rows.map(visitOf).sort(byTime);
}

/** This patient's earlier future visits that fall inside the authorization's dates: they use its visits first. */
function visitsAheadOf(visit: Visit, all: readonly Visit[], auth: VaAuthorization | null): number {
  if (auth === null) return 0;
  return all.filter((v) => v.patient_id === visit.patient_id && v.id !== visit.id && byTime(v, visit) < 0 && v.date >= auth.valid_from && v.date <= auth.valid_until).length;
}

/** 'Tue, Nov 3' from 2026-11-03. */
const dayLabel = (date: LocalDate): string => whenLabel({ date, start: '00:00' }).split(' at ')[0] as string;

// ───────────── what a row keeps ─────────────

/** Ids, codes, counts and dates only: the authorization as the portal last said it, reduced, and the visit's codes. */
interface VaData {
  stage: 1 | 2;
  visit_date: LocalDate;
  codes: string[];
  auth: VaAuthorization | null;
  visits_ahead: number;
  /** the first failing line, so the live view can count the open items failing it */
  line: string | null;
  /** stage 2: what came of the last send, when it did not go through */
  problem: 'conflict' | 'refused' | null;
  record_id: string | null;
}

const stageOf = (row: CheckRow): 1 | 2 => (row.ref.startsWith('rec:') ? 2 : 1);

function dataOf(row: CheckRow): VaData {
  const d = row.data;
  const auth = VaAuthorization.safeParse(d.auth);
  return {
    stage: stageOf(row),
    visit_date: typeof d.visit_date === 'string' ? d.visit_date : '',
    codes: Array.isArray(d.codes) ? d.codes.filter((c): c is string => typeof c === 'string') : [],
    auth: auth.success ? auth.data : null,
    visits_ahead: typeof d.visits_ahead === 'number' ? d.visits_ahead : 0,
    line: typeof d.line === 'string' ? d.line : null,
    problem: d.problem === 'conflict' || d.problem === 'refused' ? d.problem : null,
    record_id: typeof d.record_id === 'string' ? d.record_id : null,
  };
}

const dataFor = (stage: 1 | 2, visit: Visit, auth: VaAuthorization | null, ahead: number, lineId: string | null, extra: Partial<VaData> = {}): VaData => ({
  stage,
  visit_date: visit.date,
  codes: visit.codes,
  auth,
  visits_ahead: ahead,
  line: lineId,
  problem: null,
  record_id: null,
  ...extra,
});

/**
 * Resolves the row's item as `outcome` and sets the row's state, in one step: the runner's own clearing would set the
 * state to `cleared`, and these states are what the follow-ups and the card read.
 */
function closeAs(db: Db, row: CheckRow, outcome: string, state: VaState, actor: Actor, now: Date, data?: object): void {
  db.transaction(() => {
    clearException(db, row, outcome, actor);
    upsertCheck(db, {
      check_key: row.check_key,
      ref: row.ref,
      patient_id: row.patient_id,
      state,
      ...(state === 'authorized' ? { reason: null } : {}),
      checked_at: now.toISOString(),
      ...(data !== undefined ? { data } : {}),
    });
  }).immediate();
}

// ───────────── asking the portal ─────────────

async function readAuth(deps: AppDeps, patientId: string, signal: AbortSignal): Promise<VaAuthorization | null> {
  const client = deps.connectors.forRole('payer_portal');
  if (!client) throw new ConnectorUnavailable('missing');
  const res = await client.call('get_va_authorization', { patient_id: patientId }, signal);
  if (!res.ok) throw new ConnectorUnavailable(res.code);
  return res.value.authorization;
}

/** The patient's chart documents, newest first. */
async function chartDocuments(deps: AppDeps, patientId: string, signal: AbortSignal): Promise<PatientDocument[]> {
  const client = deps.connectors.forRole('pms');
  if (!client) throw new ConnectorUnavailable('missing');
  const res = await client.call('list_documents', { patient_id: patientId }, signal);
  if (!res.ok) throw new ConnectorUnavailable(res.code);
  return [...res.value.documents].sort((a, b) => b.created_on.localeCompare(a.created_on) || b.id.localeCompare(a.id));
}

const KIND_WORDS: Record<PatientDocument['kind'], string> = {
  xray: 'X-ray',
  perio_chart: 'Perio chart',
  consent: 'Consent form',
  treatment_plan: 'Treatment plan',
  insurance_card: 'Insurance card',
  referral_letter: 'Referral letter',
};
const documentLabel = (d: PatientDocument): string => `${KIND_WORDS[d.kind]} · ${shortDate(d.created_on)}`;

/** One answer per patient per run. */
class Auths {
  private readonly seen = new Map<string, VaAuthorization | null>();
  constructor(
    private readonly deps: AppDeps,
    private readonly signal: AbortSignal,
  ) {}
  async of(patientId: string): Promise<VaAuthorization | null> {
    if (!this.seen.has(patientId)) this.seen.set(patientId, await readAuth(this.deps, patientId, this.signal));
    return this.seen.get(patientId) ?? null;
  }
}

// ───────────── the runs ─────────────

const stage1Title = (reasonWords: string, visit: Visit): string => `VA authorization ${reasonWords} · visit ${whenLabel(visit)}`;

/** Clears the open stage-1 failures whose visit was cancelled or has started, read from the mirror. */
function clearGone(deps: AppDeps, now: Date): number {
  const ids = deps.db.prepare("SELECT id FROM exception_checks WHERE check_key = ? AND state = 'failed' AND ref LIKE 'appt:%' AND appointment_id IS NOT NULL").pluck().all(KEY) as number[];
  let cleared = 0;
  for (const id of ids) {
    const row = getCheckById(deps.db, id) as CheckRow;
    const visit = getVisit(deps.db, row.appointment_id as string);
    let outcome: string | null = null;
    if (!visit || visit.status === 'cancelled' || visit.status === 'no_show') outcome = 'visit_cancelled';
    else if (visit.status === 'completed' || visit.startAt.getTime() <= now.getTime()) outcome = 'visit_passed';
    if (outcome === null) continue;
    clearException(deps.db, row, outcome, ENGINE_ACTOR);
    cleared += 1;
  }
  return cleared;
}

interface RunCtx {
  deps: AppDeps;
  wf: { settings: VaSettings };
  now: Date;
  auths: Auths;
  /** every VA patient's future visits, soonest first */
  future: Visit[];
}

/** An open stage-1 failure looked at again: all lines ok clears it, anything else keeps it with the new answer. True when cleared. */
async function reevaluate(c: RunCtx, row: CheckRow): Promise<boolean> {
  const visit = getVisit(c.deps.db, row.appointment_id as string);
  if (!visit) return false;
  const auth = await c.auths.of(visit.patient_id);
  const ahead = visitsAheadOf(visit, c.future, auth);
  const first = firstFailed(evaluateVaVisit(auth, { date: visit.date, procedures: visit.codes }, ahead));
  if (first === null) {
    closeAs(c.deps.db, row, 'authorized', 'authorized', ENGINE_ACTOR, c.now, dataFor(1, visit, auth, ahead, null));
    return true;
  }
  upsertCheck(c.deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'failed', reason: reasonOf(first.id, auth).code, checked_at: c.now.toISOString(), data: dataFor(1, visit, auth, ahead, first.id) });
  return false;
}

/** A future visit nothing has looked at yet. True when it raised an item. */
async function scanVisit(c: RunCtx, visit: Visit): Promise<boolean> {
  const auth = await c.auths.of(visit.patient_id);
  const ahead = visitsAheadOf(visit, c.future, auth);
  const first = firstFailed(evaluateVaVisit(auth, { date: visit.date, procedures: visit.codes }, ahead));
  const base = { check_key: KEY, ref: `appt:${visit.id}`, patient_id: visit.patient_id, appointment_id: visit.id, due_at: visit.startAt.toISOString(), checked_at: c.now.toISOString() };
  if (first === null) {
    upsertCheck(c.deps.db, { ...base, state: 'authorized', reason: null, data: dataFor(1, visit, auth, ahead, null) });
    return false;
  }
  const reason = reasonOf(first.id, auth);
  const row = upsertCheck(c.deps.db, { ...base, state: 'failed', reason: reason.code, data: dataFor(1, visit, auth, ahead, first.id) });
  raiseException(c.deps.db, vaCheck, row, { title: stage1Title(reason.words, visit), team_key: c.wf.settings.team_key, visitStart: visit.startAt }, ENGINE_ACTOR, c.now);
  return true;
}

/** A completed visit whose record has not gone back. True when it raised an item. */
async function scanRecord(c: RunCtx, visit: Visit): Promise<boolean> {
  const auth = await c.auths.of(visit.patient_id);
  const first = firstFailed(evaluateVaVisit(auth, { date: visit.date, procedures: visit.codes }, 0));
  const row = upsertCheck(c.deps.db, {
    check_key: KEY,
    ref: `rec:${visit.id}`,
    patient_id: visit.patient_id,
    appointment_id: visit.id,
    state: 'to_send',
    reason: 'send_record',
    due_at: null,
    checked_at: c.now.toISOString(),
    data: dataFor(2, visit, auth, 0, first?.id ?? 'notes'),
  });
  raiseException(c.deps.db, vaCheck, row, { title: `Send VA treatment record · visit ${dayLabel(visit.date)}`, team_key: c.wf.settings.team_key, visitStart: null }, ENGINE_ACTOR, c.now);
  return true;
}

async function run(deps: AppDeps, wf: { settings: VaSettings }, job: string, now: Date, budget: { deadlineMs: number }, signal: AbortSignal): Promise<RunCounts> {
  const counts: RunCounts = { checked: 0, failed: 0, cleared: clearGone(deps, now), more: false };
  if (!deps.connectors.forRole('payer_portal')) return counts; // the live view says the portal isn't connected
  const c: RunCtx = { deps, wf, now, auths: new Auths(deps, signal), future: futureVisits(deps.db, now) };
  const stop = (): boolean => {
    if (!signal.aborted && realNowMs() < budget.deadlineMs) return false;
    counts.more = true;
    return true;
  };

  // Every run looks again at the open failures: the VA may have approved since.
  const open = deps.db
    .prepare(
      `SELECT e.id FROM exception_checks e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.check_key = ? AND e.state = 'failed' AND e.ref LIKE 'appt:%' AND e.appointment_id IS NOT NULL AND c.status != 'resolved' ORDER BY e.id`,
    )
    .pluck()
    .all(KEY) as number[];
  for (const id of open) {
    if (stop()) return counts;
    counts.checked += 1;
    if (await reevaluate(c, getCheckById(deps.db, id) as CheckRow)) counts.cleared += 1;
  }
  if (job !== 'scan') return counts;

  const known = new Set((deps.db.prepare('SELECT ref FROM exception_checks WHERE check_key = ?').pluck().all(KEY) as string[]));
  for (const visit of c.future.filter((v) => !known.has(`appt:${v.id}`))) {
    if (stop()) return counts;
    counts.checked += 1;
    if (await scanVisit(c, visit)) counts.failed += 1;
  }
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  for (const visit of completedVisits(deps.db, addDays(today, -wf.settings.record_days), today).filter((v) => !known.has(`rec:${v.id}`))) {
    if (stop()) return counts;
    counts.checked += 1;
    if (await scanRecord(c, visit)) counts.failed += 1;
  }
  return counts;
}

// ───────────── the card ─────────────

const STATE_LABELS: Record<string, string> = {
  failed: 'Needs attention',
  authorized: 'Authorized',
  confirmed: 'Confirmed by phone',
  to_send: 'To send',
  submitting: 'Sending',
  record_sent: 'Record sent',
  unknown: 'Not confirmed',
};

const NOT_CONFIRMED = "We couldn't confirm it went through. Check the portal before you try again.";

function checklistOf(row: CheckRow): ChecklistLine[] {
  const d = dataOf(row);
  const lines = evaluateVaVisit(d.auth, { date: d.visit_date, procedures: d.codes }, d.visits_ahead);
  if (d.stage === 1) return lines;
  const accepted = firstFailed(lines) === null;
  const notes =
    row.state === 'record_sent'
      ? line('notes', 'ok', 'Record sent')
      : row.state === 'unknown'
        ? line('notes', 'failed', NOT_CONFIRMED)
        : row.state === 'submitting'
          ? line('notes', 'pending', 'Sending to the VA portal')
          : d.problem === 'refused'
            ? line('notes', 'failed', 'The VA portal refused the record. Check the document and try again.')
            : d.problem === 'conflict' && accepted
              ? line('notes', 'failed', 'The VA did not accept the record. Check the authorization.')
              : line('notes', 'todo', null);
  return [...lines, notes];
}

async function view(_deps: AppDeps, row: CheckRow): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>> {
  const d = dataOf(row);
  const facts: { label: string; value: string }[] = [{ label: 'Plan type', value: 'VA' }];
  if (d.auth) {
    facts.push({ label: 'Authorization', value: d.auth.id });
    facts.push({ label: 'Valid', value: `${shortDate(d.auth.valid_from)} to ${shortDate(d.auth.valid_until)}` });
    facts.push({ label: 'Visits used', value: `${d.auth.visits_used} of ${d.auth.visits_allowed}` });
  }
  if (d.codes.length > 0) facts.push({ label: 'Procedures', value: d.codes.map(cdtLabel).join(', ') });
  return { checklist: checklistOf(row), facts, state_label: STATE_LABELS[row.state] ?? 'Closed' };
}

// ───────────── the actions ─────────────

const noInput = z.strictObject({});
const mark = (label: string, value: string): { label: string; value: string }[] => [{ label, value }];
const plain = (l: ChecklistLine): { label: string; value: string } => ({ label: l.label, value: l.detail ?? { ok: 'OK', failed: 'Failed', pending: 'Waiting', todo: 'Not checked', na: 'Not applicable' }[l.state] });

const stage1Failed = (row: CheckRow): boolean => stageOf(row) === 1 && row.state === 'failed';

export const vaRecheck: ExceptionActionDef = {
  name: 'recheck',
  label: 'Check again',
  checks: [KEY],
  primary: true,
  confirm: null,
  input: noInput,
  // Stage 1: ask the VA again. Stage 2 after a lost answer: a person has looked at the portal, so the record may be sent again.
  when: (row) => stage1Failed(row) || (stageOf(row) === 2 && ['unknown', 'submitting'].includes(row.state)),
  async run(ctx: ActionCtx) {
    const { deps, row } = ctx;
    if (stageOf(row) === 2) {
      if (!ctx.dryRun) upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'to_send', checked_at: ctx.now.toISOString() });
      return { outcome: 'reopened', resolve: false, preview: mark('The record', 'Can be sent again') };
    }
    const visit = row.appointment_id ? getVisit(deps.db, row.appointment_id) : null;
    if (!visit || !['scheduled', 'confirmed'].includes(visit.status)) return { outcome: 'visit_cancelled', resolve: true, preview: mark('The item', 'Closes; the visit is cancelled') };
    const auth = await readAuth(deps, visit.patient_id, ctx.signal);
    const ahead = visitsAheadOf(visit, futureVisits(deps.db, ctx.now), auth);
    const lines = evaluateVaVisit(auth, { date: visit.date, procedures: visit.codes }, ahead);
    const first = firstFailed(lines);
    const preview = lines.map(plain);
    if (first === null) {
      if (!ctx.dryRun) {
        closeAs(deps.db, row, 'authorized', 'authorized', ctx.actor, ctx.now, dataFor(1, visit, auth, ahead, null));
      }
      return { outcome: 'authorized', resolve: false, preview };
    }
    if (!ctx.dryRun) {
      upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'failed', reason: reasonOf(first.id, auth).code, checked_at: ctx.now.toISOString(), data: dataFor(1, visit, auth, ahead, first.id) });
    }
    return { outcome: 'still_failing', resolve: false, preview };
  },
};

export const vaConfirmedByPhone: ExceptionActionDef = {
  name: 'confirmed_by_phone',
  label: 'VA confirmed coverage by phone',
  checks: [KEY],
  primary: false,
  confirm: 'You confirmed this visit with the VA by phone?',
  input: noInput,
  when: stage1Failed,
  async run(ctx: ActionCtx) {
    if (!ctx.dryRun) closeAs(ctx.deps.db, ctx.row, 'confirmed', 'confirmed', ctx.actor, ctx.now);
    return { outcome: 'confirmed', resolve: false, preview: mark('The item', 'Closes as confirmed; this visit is not raised again') };
  },
};

/** What the portal's answer to the write means: it took it, refused it for a reason, or it may have taken it. */
type Sent = { kind: 'ok'; record_id: string } | { kind: 'conflict' } | { kind: 'refused' } | { kind: 'lost' };

async function sendRecord(deps: AppDeps, args: { authorization_id: string; appointment_id: string; procedures: string[]; notes_document_id: string }, signal: AbortSignal): Promise<Sent> {
  const client = deps.connectors.forRole('payer_portal');
  if (!client) return { kind: 'refused' };
  try {
    const res = await client.call('submit_va_treatment_record', args, signal);
    if (res.ok) return { kind: 'ok', record_id: res.value.record_id };
    if (res.code === 'conflict') return { kind: 'conflict' };
    // A refusal before the write: the portal said what was wrong with the request. Anything else may have been written.
    if (['not_found', 'invalid_args', 'not_allowed'].includes(res.code)) return { kind: 'refused' };
    return { kind: 'lost' };
  } catch {
    return { kind: 'lost' };
  }
}

export const vaSubmitRecord: ExceptionActionDef = {
  name: 'submit_record',
  label: 'Send the treatment record',
  checks: [KEY],
  primary: true,
  confirm: null,
  input: z.strictObject({ notes_document_id: z.string().trim().min(1).max(64) }),
  when: (row) => stageOf(row) === 2 && row.state === 'to_send',
  async fields(deps, row, signal) {
    const docs = row.patient_id ? await chartDocuments(deps, row.patient_id, signal).catch(() => []) : [];
    const newest = docs[0];
    return [
      {
        name: 'notes_document_id',
        label: 'Notes document',
        type: 'enum',
        options: docs.map((d) => ({ value: d.id, label: documentLabel(d) })),
        ...(newest ? { default: newest.id } : {}),
      },
    ];
  },
  async run(ctx: ActionCtx, input) {
    const { deps, row } = ctx;
    const visit = row.appointment_id ? getVisit(deps.db, row.appointment_id) : null;
    if (!visit || row.patient_id === null) return { outcome: 'visit_not_found', resolve: false, preview: mark('Visit', 'Not in the schedule') };
    const docs = await chartDocuments(deps, row.patient_id, ctx.signal);
    const picked = docs.find((d) => d.id === input.notes_document_id);
    if (!picked) return { outcome: 'document_not_found', resolve: false, preview: mark('Document', 'Not on the patient chart') };
    const auth = await readAuth(deps, row.patient_id, ctx.signal);
    if (auth === null) return { outcome: 'no_authorization', resolve: false, preview: mark('Authorization', 'None on file') };
    if (visit.codes.length === 0) return { outcome: 'no_procedures', resolve: false, preview: mark('Procedures', 'The visit has none to send') };
    const preview = [
      { label: 'Authorization', value: auth.id },
      { label: 'Visit', value: dayLabel(visit.date) },
      { label: 'Codes', value: visit.codes.map(cdtLabel).join(', ') },
      { label: 'Document', value: documentLabel(picked) },
    ];
    if (ctx.dryRun) return { outcome: 'record_sent', resolve: false, preview };
    if (!deps.connectors.forRole('payer_portal')) throw new ConnectorUnavailable('missing');

    // From here the portal may have the record: the row says so first, and a lost answer is never retried.
    upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'submitting', checked_at: ctx.now.toISOString() });
    const sent = await sendRecord(deps, { authorization_id: auth.id, appointment_id: visit.id, procedures: visit.codes, notes_document_id: picked.id }, ctx.signal);
    const lines = evaluateVaVisit(auth, { date: visit.date, procedures: visit.codes }, 0);
    const failing = firstFailed(lines)?.id ?? 'notes';
    if (sent.kind === 'ok') {
      closeAs(deps.db, row, 'record_sent', 'record_sent', ctx.actor, ctx.now, dataFor(2, visit, auth, 0, null, { record_id: sent.record_id }));
      return { outcome: 'record_sent', resolve: false, preview };
    }
    if (sent.kind === 'lost') {
      upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'unknown' });
      return { outcome: 'unknown', resolve: false, preview };
    }
    // The portal answered and kept nothing: the item stays, and the card shows the line that explains it.
    const problem = sent.kind;
    upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'to_send', data: dataFor(2, visit, auth, 0, failing, { problem }) });
    return { outcome: problem, resolve: false, preview };
  },
};

// ───────────── the check ─────────────

const TIMES = Array.from({ length: 48 }, (_, i) => {
  const t = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`;
  return { value: t, label: t };
});

export const vaCheck: ExceptionCheck<VaSettings> = {
  key: KEY,
  ops_type: 'exc_va_authorization',
  label: 'VA authorization',
  // pms: the chart's documents; payer_portal: the authorization and the record
  roles: ['pms', 'payer_portal'],
  settings: vaSettings,
  params(db): readonly ParamField[] {
    return [
      { name: 'team_key', label: 'Team that works VA authorizations', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: 'billing' },
      { name: 'at', label: 'Check VA authorizations at', type: 'enum', options: TIMES, default: '02:00' },
      { name: 'record_days', label: 'Send the record within', type: 'int', min: 3, max: 30, unit: 'days', default: 14 },
    ];
  },
  schedule: (s) => [
    { job: 'scan', kind: 'nightly', at: s.at },
    { job: 'follow', kind: 'open_hours', every_minutes: FOLLOW_MINUTES },
  ],
  lines: LINES,
  run,
  view,
};
