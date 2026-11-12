// AHCCCS prior authorization (FD-55, spec §6.5): a visit of an AHCCCS patient whose procedures the payer must authorize
// becomes an item until a person submits it through the payer portal, with the x-ray and a narrative (an AI draft the
// staff member edits). The decision is then followed. Only work for a person and failures become items. The portal is
// written only by `submit`, after the runner's lease and never on a dry run, and never again by itself after a lost
// answer. The narrative lives only in the submission the portal receives.

import { z } from 'zod';
import { whenLabel } from '../actions/slots.js';
import { PRACTICE_TIME_ZONE, type ChecklistLine, type ExceptionView, type ParamField } from '../contracts.js';
import { addEvent, getConversation } from '../conversations/core.js';
import { listTeams } from '../conversations/teams.js';
import { listPlans } from '../crm/queries.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { AttachedDocumentKind } from '../integrations/contracts/payerPortal.js';
import { LocalTime, type PatientDocument } from '../integrations/contracts/pms.js';
import { realNowMs } from '../lib/clock.js';
import { localParts, zonedInstant, type LocalDate } from '../lib/time.js';
import { addBusinessDays } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import type { WorkflowSeed } from '../workflows/types.js';
import { cdtLabel } from './cdt.js';
import { shortDate } from './labels.js';
import { draftNarrative, narrativeAvailable } from './narrative.js';
import { clearException, getCheckById, raiseException, upsertCheck } from './store.js';
import { ConnectorUnavailable, type ActionCtx, type Actor, type CheckRow, type ExceptionActionDef, type ExceptionCheck, type RunCounts } from './types.js';

const KEY = 'prior_auth_ahcccs';
const ENGINE_ACTOR: Actor = { kind: 'workflow', key: KEY };
/** Visits the payer is asked about in one nightly run; a longer list continues on the next tick. */
const MAX_PER_RUN = 60;
const FOLLOW_MINUTES = 30;

export const ahcccsSettings = z.strictObject({
  // An existing team's key: checked where the db is at hand (the engine at a tick, params), as a schema holds no db.
  team_key: z.string().trim().min(1).max(48),
  at: LocalTime.default('01:30'),
  decision_lead_days: z.number().int().min(1).max(10).default(2),
});
export type AhcccsSettings = z.infer<typeof ahcccsSettings>;

export type AhcccsState = 'not_needed' | 'needed' | 'submitting' | 'submitted' | 'in_review' | 'approved' | 'denied' | 'more_info' | 'unknown' | 'outside';

export const AHCCCS_SEED: WorkflowSeed = {
  key: KEY,
  name: 'AHCCCS prior authorization',
  description: 'A visit whose procedures AHCCCS must authorize waits here until someone submits it through the payer portal; the decision is followed.',
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'billing', at: '01:30', decision_lead_days: 2 },
  on_in_atlantic: true,
  banner: null,
};

const LINES = [
  { id: 'required', label: 'Authorization required', how: 'The payer portal says which procedures on the visit need prior authorization.' },
  { id: 'xray', label: 'Documents on the chart', how: 'The chart holds a document of each kind the payer requires with the request, such as an x-ray.' },
  { id: 'narrative', label: 'Narrative written', how: 'A person writes the narrative, or edits the AI draft, before the request is sent.' },
  { id: 'submitted', label: 'Submitted to the payer', how: 'A person submits the request through the portal. A request whose answer was lost is checked in the portal first.' },
  { id: 'decision', label: 'Payer decision', how: 'The portal is asked every 30 minutes. A request with no decision two business days before the visit is raised again.' },
] as const;
type LineId = (typeof LINES)[number]['id'];
const line = (id: LineId, state: ChecklistLine['state'], detail: string | null): ChecklistLine => ({ id, label: (LINES.find((l) => l.id === id) as (typeof LINES)[number]).label, state, detail });

// ───────────── documents ─────────────

const KINDS = ['xray', 'perio_chart', 'treatment_plan'] as const satisfies readonly AttachedDocumentKind[];
// (`narrative` travels as the submission's own text, never as a chart document.)
const KIND_WORDS: Record<AttachedDocumentKind, { one: string; many: string; label: string; required: string; missing: string }> = {
  xray: { one: 'x-ray', many: 'x-rays', label: 'X-ray', required: 'An x-ray is required', missing: 'No x-ray on the chart' },
  perio_chart: { one: 'perio chart', many: 'perio charts', label: 'Perio chart', required: 'A perio chart is required', missing: 'No perio chart on the chart' },
  treatment_plan: { one: 'treatment plan', many: 'treatment plans', label: 'Treatment plan', required: 'A treatment plan is required', missing: 'No treatment plan on the chart' },
};
const isKind = (v: unknown): v is (typeof KINDS)[number] => (KINDS as readonly unknown[]).includes(v);

type ChartDoc = PatientDocument & { kind: (typeof KINDS)[number] };

/** The chart's documents the payer accepts with a request, newest first. */
async function chartDocuments(deps: AppDeps, patientId: string, signal: AbortSignal): Promise<ChartDoc[]> {
  const client = deps.connectors.forRole('pms');
  if (!client) throw new ConnectorUnavailable('missing');
  const res = await client.call('list_documents', { patient_id: patientId }, signal);
  if (!res.ok) throw new ConnectorUnavailable(res.code);
  return res.value.documents.filter((d): d is ChartDoc => isKind(d.kind)).sort((a, b) => b.created_on.localeCompare(a.created_on) || b.id.localeCompare(a.id));
}

const documentLabel = (d: ChartDoc): string => `${KIND_WORDS[d.kind].label} · ${shortDate(d.created_on)}`;

/** The newest document of each kind the payer requires. */
const defaultDocuments = (docs: readonly ChartDoc[], required: readonly (typeof KINDS)[number][]): string[] =>
  required.flatMap((kind) => {
    const newest = docs.find((d) => d.kind === kind);
    return newest ? [newest.id] : [];
  });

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

function getVisit(db: Db, appointmentId: string): Visit | null {
  const r = db.prepare('SELECT id, patient_id, date, start, status, procedures FROM crm_appointments WHERE id = ?').get(appointmentId) as VisitRaw | undefined;
  return r ? visitOf(r) : null;
}

/** Visits of AHCCCS patients, `scheduled` or `confirmed`, starting after `now`, soonest first. */
function futureVisits(db: Db, now: Date): Visit[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.patient_id, a.date, a.start, a.status, a.procedures
       FROM crm_appointments a JOIN crm_patients p ON p.id = a.patient_id
       WHERE p.insurance_plan_type = 'ahcccs' AND a.status IN ('scheduled', 'confirmed') AND a.date >= ?`,
    )
    .all(localParts(now, PRACTICE_TIME_ZONE).date) as VisitRaw[];
  return rows
    .map(visitOf)
    .filter((v) => v.startAt.getTime() > now.getTime())
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.id.localeCompare(b.id));
}

// ───────────── what a row keeps ─────────────

/** Ids, codes, states and dates only: never a name, and never the narrative. */
interface AhcccsData {
  /** the codes that need authorization */
  codes: string[];
  /** the document kinds the payer requires with them */
  documents: string[];
  authorization_id: string | null;
  submitted_at: string | null;
  decided_at: string | null;
  submissions: number;
  /** the line the open item fails, so the live view can count the open items failing it */
  line: string | null;
  /** the pending-decision item was raised for this submission */
  pending_raised: boolean;
  /** the state to go back to when a submission whose answer was lost turns out not to have gone through */
  before: 'needed' | 'more_info';
  /** the portal refused the last submission */
  problem: 'refused' | null;
}

function dataOf(row: CheckRow): AhcccsData {
  const d = row.data;
  return {
    codes: Array.isArray(d.codes) ? d.codes.filter((c): c is string => typeof c === 'string') : [],
    documents: Array.isArray(d.documents) ? d.documents.filter((c): c is string => typeof c === 'string') : [],
    authorization_id: typeof d.authorization_id === 'string' ? d.authorization_id : null,
    submitted_at: typeof d.submitted_at === 'string' ? d.submitted_at : null,
    decided_at: typeof d.decided_at === 'string' ? d.decided_at : null,
    submissions: typeof d.submissions === 'number' ? d.submissions : 0,
    line: typeof d.line === 'string' ? d.line : null,
    pending_raised: d.pending_raised === true,
    before: d.before === 'more_info' ? 'more_info' : 'needed',
    problem: d.problem === 'refused' ? 'refused' : null,
  };
}

const requiredKinds = (d: AhcccsData): (typeof KINDS)[number][] => d.documents.filter(isKind);

/** The item that is open for a row, if any. */
function openItem(db: Db, row: CheckRow): number | null {
  const id = getCheckById(db, row.id)?.conversation_id ?? null;
  return id !== null && getConversation(db, id)?.status !== 'resolved' ? id : null;
}

/**
 * Resolves the row's item as `outcome` and sets the row's state, in one step: the runner's own clearing would set the
 * state to `cleared`, and these states are what the follow-up and the card read.
 */
function closeAs(db: Db, row: CheckRow, outcome: string, state: AhcccsState, actor: Actor, now: Date, data?: object): void {
  db.transaction(() => {
    clearException(db, row, outcome, actor);
    upsertCheck(db, {
      check_key: row.check_key,
      ref: row.ref,
      patient_id: row.patient_id,
      state,
      reason: null,
      checked_at: now.toISOString(),
      ...(data !== undefined ? { data } : {}),
    });
  }).immediate();
}

const teamKeyOf = (db: Db, teamId: number | null): string =>
  teamId === null ? 'billing' : ((db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(teamId) as string | undefined) ?? 'billing');

// ───────────── the portal's decisions ─────────────

type Decision = { status: 'submitted' | 'in_review' | 'approved' | 'denied' | 'more_info'; decided_at: string | null };

/** The payer's answer about a submission. A connector that does not answer throws, so the run stops and says why. */
async function askStatus(deps: AppDeps, authorizationId: string, signal: AbortSignal): Promise<Decision | 'not_found'> {
  const client = deps.connectors.forRole('payer_portal');
  if (!client) throw new ConnectorUnavailable('missing');
  const res = await client.call('get_authorization_status', { authorization_id: authorizationId }, signal);
  if (res.ok) return { status: res.value.status, decided_at: res.value.decided_at };
  if (res.code === 'not_found') return 'not_found';
  throw new ConnectorUnavailable(res.code);
}

const ITEM_TITLES = { denied: 'AHCCCS denied', more_info: 'AHCCCS asks for more information', decision_pending: 'AHCCCS decision still pending' } as const;

/** Raises a follow-up item for the row: its reason and the line it fails are written first, then the item. */
function raiseFor(db: Db, row: CheckRow, reason: keyof typeof ITEM_TITLES, visit: Visit, teamKey: string, actor: Actor, now: Date, data: object): void {
  const written = upsertCheck(db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: row.state, reason, checked_at: now.toISOString(), data });
  raiseException(db, ahcccsCheck, written, { title: `${ITEM_TITLES[reason]} · visit ${whenLabel(visit)}`, team_key: teamKey, visitStart: visit.startAt }, actor, now);
}

/**
 * A decision arrives. Approved: the row is approved and the item, if one is still open, closes; a resolved item gets the
 * outcome as an event. Denied or more information: any open item closes and a new one is raised. All in one transaction.
 * Returns whether an item was raised.
 */
function decide(db: Db, row: CheckRow, st: Decision & { status: 'approved' | 'denied' | 'more_info' }, visit: Visit, teamKey: string, actor: Actor, now: Date): boolean {
  const data = { ...row.data, decided_at: st.decided_at, pending_raised: false, line: st.status === 'approved' ? null : 'decision' };
  return db
    .transaction(() => {
      const open = openItem(db, row);
      if (st.status === 'approved') {
        if (open !== null) closeAs(db, row, 'approved', 'approved', actor, now, data);
        else {
          const last = getCheckById(db, row.id)?.conversation_id ?? null;
          if (last !== null) addEvent(db, last, 'exception', { check: KEY, outcome: 'approved' }, actor, now.toISOString());
          upsertCheck(db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'approved', reason: null, checked_at: now.toISOString(), data });
        }
        return false;
      }
      if (open !== null) clearException(db, row, st.status, actor);
      const next = { ...row, state: st.status };
      raiseFor(db, next, st.status, visit, teamKey, actor, now, data);
      upsertCheck(db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: st.status });
      return true;
    })
    .immediate();
}

// ───────────── the runs ─────────────

/** Open failures and followed rows whose visit was cancelled or has started: their items clear, read from the mirror. */
function clearGone(deps: AppDeps, now: Date): number {
  const ids = deps.db
    .prepare("SELECT id FROM exception_checks WHERE check_key = ? AND state IN ('needed', 'more_info', 'denied', 'unknown', 'submitting', 'submitted', 'in_review') AND appointment_id IS NOT NULL")
    .pluck()
    .all(KEY) as number[];
  let cleared = 0;
  for (const id of ids) {
    const row = getCheckById(deps.db, id) as CheckRow;
    const visit = getVisit(deps.db, row.appointment_id as string);
    let outcome: string | null = null;
    if (!visit || visit.status === 'cancelled' || visit.status === 'no_show') outcome = 'visit_cancelled';
    else if (visit.status === 'completed' || visit.startAt.getTime() <= now.getTime()) outcome = 'visit_passed';
    if (outcome === null) continue;
    if (openItem(deps.db, row) !== null) {
      clearException(deps.db, row, outcome, ENGINE_ACTOR);
      cleared += 1;
    } else {
      upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: outcome === 'visit_cancelled' ? 'cancelled' : 'passed' });
    }
  }
  return cleared;
}

/** Whether `decision_lead_days` business days before the visit have come. */
function leadReached(db: Db, now: Date, visit: Visit, leadDays: number): boolean {
  try {
    return addBusinessDays(now, leadDays, getPracticeProfile(db)).getTime() >= visit.startAt.getTime();
  } catch {
    return false; // a profile that never opens has no business days
  }
}

/** The portal asked about each submitted row. */
async function follow(deps: AppDeps, wf: { settings: AhcccsSettings }, now: Date, counts: RunCounts, stop: () => boolean, signal: AbortSignal): Promise<void> {
  const ids = deps.db.prepare("SELECT id FROM exception_checks WHERE check_key = ? AND state IN ('submitted', 'in_review') AND appointment_id IS NOT NULL ORDER BY id").pluck().all(KEY) as number[];
  for (const id of ids) {
    if (stop()) return;
    const row = getCheckById(deps.db, id) as CheckRow;
    const d = dataOf(row);
    const visit = getVisit(deps.db, row.appointment_id as string);
    if (!visit || d.authorization_id === null) continue;
    counts.checked += 1;
    const st = await askStatus(deps, d.authorization_id, signal);
    if (st === 'not_found') {
      // A number a person typed that the portal does not know: there is nothing to follow.
      upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'outside', checked_at: now.toISOString() });
      continue;
    }
    if (st.status === 'submitted' || st.status === 'in_review') {
      const seen = upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: st.status, checked_at: now.toISOString() });
      if (!d.pending_raised && leadReached(deps.db, now, visit, wf.settings.decision_lead_days)) {
        raiseFor(deps.db, seen, 'decision_pending', visit, wf.settings.team_key, ENGINE_ACTOR, now, { ...row.data, pending_raised: true, line: 'decision' });
        counts.failed += 1;
      }
      continue;
    }
    if (decide(deps.db, row, { ...st, status: st.status }, visit, wf.settings.team_key, ENGINE_ACTOR, now)) counts.failed += 1;
    else counts.cleared += 1;
  }
}

async function run(deps: AppDeps, wf: { settings: AhcccsSettings }, job: string, now: Date, budget: { deadlineMs: number }, signal: AbortSignal): Promise<RunCounts> {
  const counts: RunCounts = { checked: 0, failed: 0, cleared: clearGone(deps, now), more: false };
  const client = deps.connectors.forRole('payer_portal');
  if (!client) return counts; // the live view says the payer portal isn't connected
  const stop = (): boolean => {
    if (!signal.aborted && realNowMs() < budget.deadlineMs) return false;
    counts.more = true;
    return true;
  };
  if (job === 'follow') {
    await follow(deps, wf, now, counts, stop, signal);
    return counts;
  }

  const known = new Set(deps.db.prepare('SELECT ref FROM exception_checks WHERE check_key = ?').pluck().all(KEY) as string[]);
  const todo = futureVisits(deps.db, now).filter((v) => !known.has(`appt:${v.id}`));
  counts.more = todo.length > MAX_PER_RUN;
  for (const visit of todo.slice(0, MAX_PER_RUN)) {
    if (stop()) break;
    counts.checked += 1;
    const base = { check_key: KEY, ref: `appt:${visit.id}`, patient_id: visit.patient_id, appointment_id: visit.id, due_at: visit.startAt.toISOString(), checked_at: now.toISOString() };
    // A visit with nothing booked has nothing to ask about.
    let needing: { code: string; documents: string[] }[] = [];
    if (visit.codes.length > 0) {
      const res = await client.call('get_authorization_requirements', { payer: 'ahcccs', procedures: visit.codes }, signal);
      if (!res.ok) throw new ConnectorUnavailable(res.code);
      needing = res.value.requirements.filter((r) => r.needs_authorization);
    }
    const first = needing[0];
    if (!first) {
      upsertCheck(deps.db, { ...base, state: 'not_needed', reason: null, data: {} });
      continue;
    }
    const documents = [...new Set(needing.flatMap((r) => r.documents))];
    const row = upsertCheck(deps.db, {
      ...base,
      state: 'needed',
      reason: 'prior_auth_needed',
      data: { codes: needing.map((r) => r.code), documents, submissions: 0, line: 'submitted', pending_raised: false },
    });
    raiseException(
      deps.db,
      ahcccsCheck,
      row,
      { title: `AHCCCS prior auth needed · ${cdtLabel(first.code)} · visit ${whenLabel(visit)}`, team_key: wf.settings.team_key, visitStart: visit.startAt },
      ENGINE_ACTOR,
      now,
    );
    counts.failed += 1;
  }
  return counts;
}

// ───────────── the card ─────────────

const STATE_LABELS: Record<string, string> = {
  needed: 'Needs submitting',
  submitting: 'Submitting',
  submitted: 'Submitted',
  in_review: 'In review',
  approved: 'Approved',
  denied: 'Denied',
  more_info: 'More information needed',
  unknown: 'Not confirmed',
  outside: 'Submitted outside the portal',
  not_needed: 'Not needed',
};

const NOT_CONFIRMED = "We couldn't confirm it went through. Check the portal before you try again.";
/** States in which a request is still to be made: the chart is read live for these. */
const TO_SUBMIT = ['needed', 'more_info', 'unknown', 'submitting'];
/** States in which a request has gone to the payer (or a person says it has). */
const WITH_PAYER = ['submitted', 'in_review', 'approved', 'denied', 'outside'];

async function checklistOf(deps: AppDeps, row: CheckRow, signal: AbortSignal): Promise<ChecklistLine[]> {
  const d = dataOf(row);
  const required = requiredKinds(d);
  const sent = WITH_PAYER.includes(row.state);
  let xray: ChecklistLine;
  if (required.length === 0) xray = line('xray', 'na', null);
  else if (sent) xray = line('xray', 'ok', null);
  else {
    let missing: (typeof KINDS)[number] | undefined;
    let known = true;
    try {
      const docs = row.patient_id ? await chartDocuments(deps, row.patient_id, signal) : [];
      missing = required.find((kind) => !docs.some((x) => x.kind === kind));
    } catch {
      known = false;
    }
    xray = !known ? line('xray', 'todo', 'The chart could not be read just now') : missing ? line('xray', 'todo', KIND_WORDS[missing].missing) : line('xray', 'ok', null);
  }
  const when = d.submitted_at ? shortDate(localParts(new Date(d.submitted_at), PRACTICE_TIME_ZONE).date) : null;
  const submitted =
    row.state === 'outside'
      ? line('submitted', 'ok', 'Submitted outside the portal')
      : row.state === 'unknown'
        ? line('submitted', 'failed', NOT_CONFIRMED)
        : row.state === 'submitting'
          ? line('submitted', 'pending', 'Sending to the portal')
          : d.problem === 'refused' && TO_SUBMIT.includes(row.state)
            ? line('submitted', 'failed', 'The portal refused the request. Check the documents and try again.')
            : sent
              ? line('submitted', 'ok', when ? `Sent ${when}` : null)
              : row.state === 'more_info'
                ? line('submitted', 'ok', `Sent ${d.submissions} ${d.submissions === 1 ? 'time' : 'times'}`)
                : line('submitted', 'todo', null);
  const decision =
    row.state === 'submitted' || row.state === 'in_review'
      ? line('decision', 'pending', 'Waiting for the payer')
      : row.state === 'approved'
        ? line('decision', 'ok', 'Approved')
        : row.state === 'denied'
          ? line('decision', 'failed', 'Denied')
          : row.state === 'more_info'
            ? line('decision', 'failed', 'The payer asks for more information')
            : row.state === 'outside'
              ? line('decision', 'na', null)
              : line('decision', 'todo', null);
  return [line('required', 'ok', d.codes.map(cdtLabel).join(', ') || null), xray, line('narrative', sent ? 'ok' : 'todo', null), submitted, decision];
}

async function view(deps: AppDeps, row: CheckRow, signal: AbortSignal): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>> {
  const d = dataOf(row);
  const facts: { label: string; value: string }[] = [{ label: 'Payer', value: 'AHCCCS' }];
  if (d.codes.length > 0) facts.push({ label: 'Procedures', value: d.codes.map(cdtLabel).join(', ') });
  if (d.authorization_id) facts.push({ label: 'Authorization', value: d.authorization_id });
  const day = (iso: string): string => shortDate(localParts(new Date(iso), PRACTICE_TIME_ZONE).date);
  if (d.submitted_at) facts.push({ label: 'Submitted', value: day(d.submitted_at) });
  if (d.decided_at) facts.push({ label: 'Decided', value: day(d.decided_at) });
  if (d.submissions > 1) facts.push({ label: 'Submissions', value: String(d.submissions) });
  return { checklist: await checklistOf(deps, row, signal), facts, state_label: STATE_LABELS[row.state] ?? 'Closed' };
}

// ───────────── the actions ─────────────

const noInput = z.strictObject({});
const mark = (label: string, value: string): { label: string; value: string }[] => [{ label, value }];
const canSubmit = (row: CheckRow): boolean => row.state === 'needed' || row.state === 'more_info';

const submitInput = z.strictObject({
  narrative: z.string().trim().min(20).max(2000),
  documents: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
});

/** What the portal's answer to the write means: it took it, refused it for a reason, or it may have taken it. */
type Sent = { kind: 'ok'; authorization_id: string } | { kind: 'refused' } | { kind: 'lost' };

async function sendAuthorization(
  deps: AppDeps,
  args: { patient_id: string; procedures: string[]; documents: { kind: AttachedDocumentKind; document_id: string }[]; narrative: string },
  signal: AbortSignal,
): Promise<Sent> {
  const client = deps.connectors.forRole('payer_portal');
  if (!client) return { kind: 'refused' };
  try {
    const res = await client.call('submit_authorization', { payer: 'ahcccs', ...args }, signal);
    if (res.ok) return { kind: 'ok', authorization_id: res.value.authorization_id };
    // A refusal before the write: the portal said what was wrong with the request. Anything else may have been written.
    if (['not_found', 'invalid_args', 'not_allowed', 'conflict'].includes(res.code)) return { kind: 'refused' };
    return { kind: 'lost' };
  } catch {
    return { kind: 'lost' };
  }
}

export const ahcccsSubmit: ExceptionActionDef<typeof submitInput> = {
  name: 'submit',
  label: 'Submit to AHCCCS',
  checks: [KEY],
  primary: true,
  confirm: null,
  input: submitInput,
  when: canSubmit,
  async fields(deps, row, signal) {
    const docs = row.patient_id ? await chartDocuments(deps, row.patient_id, signal).catch(() => []) : [];
    const chosen = defaultDocuments(docs, requiredKinds(dataOf(row)));
    return [
      { name: 'narrative', label: 'Narrative', type: 'text', min: 20, max: 2000, ...(narrativeAvailable(deps) ? { draft_action: 'draft_narrative' } : {}) },
      { name: 'documents', label: 'Documents', type: 'multi', options: docs.map((x) => ({ value: x.id, label: documentLabel(x) })), default: chosen },
    ];
  },
  async run(ctx: ActionCtx, input) {
    const { deps, row } = ctx;
    const d = dataOf(row);
    if (row.patient_id === null) return { outcome: 'patient_not_found', resolve: false, preview: mark('Patient', 'Not linked') };
    const docs = await chartDocuments(deps, row.patient_id, ctx.signal);
    const required = requiredKinds(d);
    const chosenIds = input.documents ?? defaultDocuments(docs, required);
    const chosen = chosenIds.map((id) => docs.find((x) => x.id === id));
    if (chosen.some((x) => x === undefined)) return { outcome: 'document_not_found', resolve: false, preview: mark('Documents', 'One is not on the patient chart') };
    const picked = chosen as ChartDoc[];
    // Input is refused when a kind the payer requires is missing, before anything is sent or written.
    const lacking = required.find((kind) => !picked.some((x) => x.kind === kind));
    if (lacking) return { outcome: `${lacking}_required`, resolve: false, preview: mark('Documents', KIND_WORDS[lacking].required) };
    const narrative = input.narrative;
    const counted = KINDS.flatMap((kind) => {
      const n = picked.filter((x) => x.kind === kind).length;
      return n > 0 ? [`${n} ${n === 1 ? KIND_WORDS[kind].one : KIND_WORDS[kind].many}`] : [];
    });
    const preview = [
      { label: 'Payer', value: 'AHCCCS' },
      { label: 'Procedures', value: d.codes.map(cdtLabel).join(', ') },
      { label: 'Documents', value: counted.length > 0 ? counted.join(', ') : 'None' },
      { label: 'Narrative', value: `${narrative.length} characters` },
    ];
    if (ctx.dryRun) return { outcome: 'submitted', resolve: false, preview };
    if (!deps.connectors.forRole('payer_portal')) throw new ConnectorUnavailable('missing');

    // From here the portal may have the request: the row says so first, and a lost answer is never retried.
    const before = row.state === 'more_info' ? 'more_info' : 'needed';
    upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'submitting', checked_at: ctx.now.toISOString(), data: { ...row.data, before, problem: null } });
    const sent = await sendAuthorization(deps, { patient_id: row.patient_id, procedures: d.codes, documents: picked.map((x) => ({ kind: x.kind, document_id: x.id })), narrative }, ctx.signal);
    if (sent.kind === 'ok') {
      const data = { ...row.data, authorization_id: sent.authorization_id, submitted_at: ctx.now.toISOString(), decided_at: null, submissions: d.submissions + 1, pending_raised: false, line: 'decision', before: null, problem: null };
      closeAs(deps.db, row, 'submitted', 'submitted', ctx.actor, ctx.now, data);
      return { outcome: 'submitted', resolve: false, preview };
    }
    if (sent.kind === 'lost') {
      upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: 'unknown' });
      return { outcome: 'unknown', resolve: false, preview };
    }
    // The portal answered and kept nothing: the item stays, and the card says so.
    upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: before, data: { ...row.data, before, problem: 'refused' } });
    return { outcome: 'portal_refused', resolve: false, preview };
  },
};

const markInput = z.strictObject({ authorization_id: z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,64}$/).optional() });

export const ahcccsMarkSubmitted: ExceptionActionDef<typeof markInput> = {
  name: 'mark_submitted',
  label: 'Submitted outside the portal',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: markInput,
  when: (row) => TO_SUBMIT.includes(row.state),
  async fields() {
    return [{ name: 'authorization_id', label: "The payer's request number, if you have it", type: 'text', max: 64 }];
  },
  async run(ctx: ActionCtx, input) {
    const { deps, row } = ctx;
    const id = input.authorization_id ?? null;
    const preview = mark('The item', id ? 'Closes; the decision is followed' : 'Closes; the decision is not followed');
    if (!ctx.dryRun) {
      const d = dataOf(row);
      const data = { ...row.data, authorization_id: id, submitted_at: ctx.now.toISOString(), decided_at: null, submissions: d.submissions + 1, pending_raised: false, line: 'decision', before: null, problem: null };
      closeAs(deps.db, row, 'submitted_outside', id ? 'submitted' : 'outside', ctx.actor, ctx.now, data);
    }
    return { outcome: 'submitted_outside', resolve: false, preview };
  },
};

export const ahcccsDraftNarrative: ExceptionActionDef = {
  name: 'draft_narrative',
  label: 'Draft with AI',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: noInput,
  when: canSubmit,
  async run(ctx: ActionCtx) {
    const { deps, row } = ctx;
    if (!narrativeAvailable(deps)) return { outcome: 'not_available', resolve: false, preview: mark('Draft', 'No AI key is set') };
    const d = dataOf(row);
    // Procedure labels, plan item descriptions for those procedures, and the kinds of document on the chart: nothing else.
    const plan = row.patient_id
      ? listPlans(deps.db, row.patient_id)
          .filter((p) => p.status === 'open')
          .flatMap((p) => p.items)
          .filter((i) => (i.status === 'proposed' || i.status === 'scheduled') && d.codes.includes(i.cdt_code))
          .map((i) => i.description)
      : [];
    const docs = row.patient_id ? await chartDocuments(deps, row.patient_id, ctx.signal).catch(() => []) : [];
    const draft = await draftNarrative(
      deps,
      { procedures: d.codes.map((code) => ({ code, label: cdtLabel(code) })), plan_items: plan, documents: [...new Set(docs.map((x) => x.kind))] },
      ctx.signal,
    );
    if (draft === null) return { outcome: 'no_draft', resolve: false, preview: mark('Draft', 'No draft could be written; write the narrative by hand') };
    return { outcome: 'drafted', resolve: false, fill: { narrative: draft }, preview: mark('Narrative', `${draft.length} characters`) };
  },
};

export const ahcccsClose: ExceptionActionDef = {
  name: 'close',
  label: 'Patient told; nothing more to do',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: noInput,
  when: (row) => row.state === 'denied',
  async run() {
    return { outcome: 'denied_closed', resolve: true, preview: mark('The item', 'Closes as denied; the patient has been told') };
  },
};

export const ahcccsRecheck: ExceptionActionDef = {
  name: 'recheck',
  label: 'Check again',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: noInput,
  // A request waiting on the payer: ask now. A request whose answer was lost: a person has looked at the portal, and it
  // did not go through, so the form opens again.
  when: (row) => ['submitted', 'in_review', 'unknown', 'submitting'].includes(row.state),
  async run(ctx: ActionCtx) {
    const { deps, row } = ctx;
    const d = dataOf(row);
    if (row.state === 'unknown' || row.state === 'submitting') {
      if (!ctx.dryRun) upsertCheck(deps.db, { check_key: KEY, ref: row.ref, patient_id: row.patient_id, state: d.before, checked_at: ctx.now.toISOString() });
      return { outcome: 'reopened', resolve: false, preview: mark('The request', 'Can be submitted again') };
    }
    const visit = row.appointment_id ? getVisit(deps.db, row.appointment_id) : null;
    if (!visit || !['scheduled', 'confirmed'].includes(visit.status)) return { outcome: 'visit_cancelled', resolve: true, preview: mark('The item', 'Closes; the visit is cancelled') };
    if (d.authorization_id === null) return { outcome: 'still_pending', resolve: false, preview: mark('Status', 'No request number to ask about') };
    const st = await askStatus(deps, d.authorization_id, ctx.signal);
    if (st === 'not_found') return { outcome: 'still_pending', resolve: false, preview: mark('Status', 'The portal does not know this request number') };
    if (st.status === 'submitted' || st.status === 'in_review') return { outcome: 'still_pending', resolve: false, preview: mark('Status', 'Still waiting for the payer') };
    const words = { approved: 'Approved', denied: 'Denied', more_info: 'The payer asks for more information' } as const;
    const preview = mark('Status', words[st.status]);
    if (!ctx.dryRun) decide(deps.db, row, { ...st, status: st.status }, visit, teamKeyOf(deps.db, ctx.item.team_id), ctx.actor, ctx.now);
    return { outcome: st.status, resolve: false, preview };
  },
};

// ───────────── the check ─────────────

const TIMES = Array.from({ length: 48 }, (_, i) => {
  const t = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`;
  return { value: t, label: t };
});

export const ahcccsCheck: ExceptionCheck<AhcccsSettings> = {
  key: KEY,
  ops_type: 'exc_prior_auth_ahcccs',
  label: 'AHCCCS prior authorization',
  // pms: the chart's documents; payer_portal: the requirements, the submission and its decision
  roles: ['pms', 'payer_portal'],
  settings: ahcccsSettings,
  params(db): readonly ParamField[] {
    return [
      { name: 'team_key', label: 'Team that submits authorizations', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: 'billing' },
      { name: 'at', label: 'Look for visits needing authorization at', type: 'enum', options: TIMES, default: '01:30' },
      { name: 'decision_lead_days', label: 'Raise a request with no decision this long before the visit', type: 'int', min: 1, max: 10, unit: 'days', default: 2 },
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
