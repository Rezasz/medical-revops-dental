// Insurance eligibility (FD-54, spec §6.5): each insured visit is checked at the clearinghouse once it is within the
// horizon (72 hours by default), and only a failure becomes an item. Its one job runs every 15 minutes while the office
// is open, so a visit booked overnight is checked when the office opens. A check never contacts a patient.

import { z } from 'zod';
import { whenLabel } from '../actions/slots.js';
import { PRACTICE_TIME_ZONE, type ChecklistLine, type ExceptionView, type ParamField } from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { EligibilityResult } from '../integrations/contracts/eligibility.js';
import { realNowMs } from '../lib/clock.js';
import { addDays, localParts, zonedInstant } from '../lib/time.js';
import { reasonLabel } from './labels.js';
import { clearException, getCheck, raiseException, upsertCheck } from './store.js';
import { ConnectorUnavailable, type ActionCtx, type Actor, type CheckRow, type ExceptionActionDef, type ExceptionCheck, type RunCounts } from './types.js';

const KEY = 'eligibility';
const ENGINE_ACTOR: Actor = { kind: 'workflow', key: KEY };
const MAX_PER_RUN = 40;
const RETRY_MINUTES = 15;
const MAX_ATTEMPTS = 4;
const HOUR_MS = 3_600_000;
// A row in one of these states is final for the visit: it is not asked about again.
const FINAL_STATES = ['verified', 'failed', 'self_pay'];

export const eligibilitySettings = z.strictObject({
  // An existing team's key: checked where the db is at hand (the engine at a tick, params), as a schema holds no db.
  team_key: z.string().trim().min(1).max(48),
  horizon_hours: z.number().int().min(24).max(168).default(72),
});
export type EligibilitySettings = z.infer<typeof eligibilitySettings>;

// ───────────── the mirror ─────────────

interface Visit {
  id: string;
  patient_id: string;
  date: string;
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

/** Mirror visits `scheduled` or `confirmed` starting after `now` and within the horizon, whose patient has an insurance carrier. */
function candidates(db: Db, now: Date, horizonHours: number): Visit[] {
  const end = new Date(now.getTime() + horizonHours * HOUR_MS);
  const rows = db
    .prepare(
      `SELECT a.id, a.patient_id, a.date, a.start, a.status, a.procedures
       FROM crm_appointments a JOIN crm_patients p ON p.id = a.patient_id
       WHERE a.status IN ('scheduled', 'confirmed') AND a.date >= ? AND a.date <= ?
         AND p.insurance_carrier IS NOT NULL AND p.insurance_carrier != ''`,
    )
    .all(localParts(now, PRACTICE_TIME_ZONE).date, addDays(localParts(end, PRACTICE_TIME_ZONE).date, 1)) as VisitRaw[];
  return rows
    .map(visitOf)
    .filter((v) => v.startAt.getTime() > now.getTime() && v.startAt.getTime() <= end.getTime())
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.id.localeCompare(b.id));
}

// ───────────── the checklist ─────────────

const LINES = [
  { id: 'answered', label: 'The payer answered', how: 'The clearinghouse is asked. A payer that does not answer is asked again after 15 minutes, up to 4 times.' },
  { id: 'subscriber', label: 'Subscriber on file', how: 'The payer finds the member on the plan.' },
  { id: 'active', label: 'Coverage is active', how: 'The plan is in force on the visit date.' },
  { id: 'frequency', label: 'Within frequency limits', how: "No procedure on the visit is past its plan's yearly or three-year limit." },
] as const;

/** What the clearinghouse said, reduced to codes (the stored `data`): never a payer, a member or an amount. */
export interface Evaluation {
  status: 'active' | 'inactive' | 'payer_unavailable';
  subscriber: boolean;
  freq: { code: string; until: string }[];
  /** the first failed line's reason code; null when every line is ok */
  reason: string | null;
  line: (typeof LINES)[number]['id'] | null;
}

/** The first failed line is the reason. A visit code is limited when its next eligible date falls after the visit. */
export function evaluate(r: Pick<EligibilityResult, 'status' | 'subscriber_on_file' | 'frequencies'>, visitDate: string, codes: readonly string[]): Evaluation {
  const base = { status: r.status, subscriber: r.subscriber_on_file, freq: [] as Evaluation['freq'] };
  if (r.status === 'payer_unavailable') return { ...base, subscriber: false, reason: 'payer_unavailable', line: 'answered' };
  if (r.status === 'inactive') return { ...base, reason: 'inactive', line: 'active' };
  if (!r.subscriber_on_file) return { ...base, reason: 'no_subscriber', line: 'subscriber' };
  const freq = r.frequencies
    .filter((f) => codes.includes(f.code) && f.next_eligible_on !== null && f.next_eligible_on > visitDate)
    .map((f) => ({ code: f.code, until: f.next_eligible_on as string }));
  const first = freq[0];
  return { ...base, freq, reason: first ? `frequency_${first.code}` : null, line: first ? 'frequency' : null };
}

const dataOf = (e: Evaluation): Record<string, unknown> => ({ status: e.status, subscriber: e.subscriber, freq: e.freq, line: e.line });

/** The checklist as the stored result and the row's state read: states, in line order. */
export function checklistOf(row: CheckRow): ChecklistLine[] {
  const d = row.data;
  const status = d.status === 'active' || d.status === 'inactive' || d.status === 'payer_unavailable' ? d.status : null;
  const freq = Array.isArray(d.freq) ? (d.freq as { code: string; until: string }[]) : [];
  const line = (id: (typeof LINES)[number]['id'], state: ChecklistLine['state'], detail: string | null): ChecklistLine => {
    const l = LINES.find((x) => x.id === id) as (typeof LINES)[number];
    return { id, label: l.label, state, detail };
  };
  if (status === null) return LINES.map((l) => line(l.id, 'todo', null));
  if (status === 'payer_unavailable') {
    const gaveUp = row.state === 'failed';
    return [
      line('answered', gaveUp ? 'failed' : 'pending', gaveUp ? "Payer didn't answer" : `Asking again in ${RETRY_MINUTES} minutes (try ${row.attempts} of ${MAX_ATTEMPTS})`),
      line('subscriber', 'todo', null),
      line('active', 'todo', null),
      line('frequency', 'todo', null),
    ];
  }
  const inactive = status === 'inactive';
  const noSub = !inactive && d.subscriber !== true;
  return [
    line('answered', 'ok', null),
    line('subscriber', inactive ? 'na' : noSub ? 'failed' : 'ok', noSub ? 'Subscriber not found' : null),
    line('active', inactive ? 'failed' : 'ok', inactive ? 'Coverage inactive' : null),
    line('frequency', inactive || noSub ? 'na' : freq.length > 0 ? 'failed' : 'ok', freq.length > 0 ? freq.map((f) => reasonLabel(`frequency_${f.code}`, { until: f.until })).join('; ') : null),
  ];
}

// ───────────── asking ─────────────

/** One answer from the clearinghouse for a visit. A connector that fails throws, so the run stops and says why. */
async function ask(deps: AppDeps, visit: Visit, signal: AbortSignal): Promise<Evaluation> {
  const client = deps.connectors.forRole('eligibility');
  if (!client) throw new ConnectorUnavailable('missing');
  const res = await client.call(
    'check_eligibility',
    { patient_id: visit.patient_id, date_of_service: visit.date, ...(visit.codes.length > 0 ? { procedures: visit.codes } : {}) },
    signal,
  );
  if (!res.ok) throw new ConnectorUnavailable(res.code);
  return evaluate(res.value, visit.date, visit.codes);
}

const titleOf = (reason: string, data: Record<string, unknown>, visit: Visit): string => {
  const until = Array.isArray(data.freq) ? (data.freq as { until?: string }[])[0]?.until : undefined;
  return `${reasonLabel(reason, until ? { until } : {})} · visit ${whenLabel(visit)}`;
};

/** Clears the open failures whose visit was cancelled or has started, read from the mirror. */
function clearGone(deps: AppDeps, now: Date): number {
  const open = deps.db.prepare("SELECT * FROM exception_checks WHERE check_key = ? AND state IN ('failed', 'retry') AND appointment_id IS NOT NULL").all(KEY) as (Omit<CheckRow, 'data'> & { data: string })[];
  let cleared = 0;
  for (const raw of open) {
    const visit = getVisit(deps.db, raw.appointment_id as string);
    let outcome: string | null = null;
    if (!visit || visit.status === 'cancelled' || visit.status === 'no_show') outcome = 'visit_cancelled';
    else if (visit.status === 'completed' || visit.startAt.getTime() <= now.getTime()) outcome = 'visit_passed';
    if (outcome === null) continue;
    clearException(deps.db, { ...raw, data: parseJson<Record<string, unknown>>(raw.data, {}) }, outcome, ENGINE_ACTOR);
    if (raw.state === 'failed') cleared += 1;
  }
  return cleared;
}

async function run(deps: AppDeps, wf: { settings: EligibilitySettings }, _job: string, now: Date, budget: { deadlineMs: number }, signal: AbortSignal): Promise<RunCounts> {
  const counts: RunCounts = { checked: 0, failed: 0, cleared: clearGone(deps, now), more: false };
  if (!deps.connectors.forRole('eligibility')) return counts; // "Eligibility isn't connected": nothing is checked
  const rows = new Map(
    (deps.db.prepare('SELECT ref, state, next_check_at FROM exception_checks WHERE check_key = ?').all(KEY) as { ref: string; state: string; next_check_at: string | null }[]).map((r) => [r.ref, r]),
  );
  const todo = candidates(deps.db, now, wf.settings.horizon_hours).filter((v) => {
    const row = rows.get(`appt:${v.id}`);
    if (!row) return true;
    if (FINAL_STATES.includes(row.state)) return false;
    return row.state !== 'retry' || row.next_check_at === null || row.next_check_at <= now.toISOString();
  });
  counts.more = todo.length > MAX_PER_RUN;
  for (const visit of todo.slice(0, MAX_PER_RUN)) {
    if (signal.aborted || realNowMs() >= budget.deadlineMs) {
      counts.more = true;
      break;
    }
    const ev = await ask(deps, visit, signal);
    counts.checked += 1;
    const prev = getCheck(deps.db, KEY, `appt:${visit.id}`);
    const attempts = ev.status === 'payer_unavailable' ? (prev?.attempts ?? 0) + 1 : (prev?.attempts ?? 0);
    const base = { check_key: KEY, ref: `appt:${visit.id}`, patient_id: visit.patient_id, appointment_id: visit.id, due_at: visit.startAt.toISOString(), checked_at: now.toISOString(), attempts, data: dataOf(ev) };
    if (ev.reason === null) {
      upsertCheck(deps.db, { ...base, state: 'verified', reason: null, next_check_at: null });
    } else if (ev.status === 'payer_unavailable' && attempts < MAX_ATTEMPTS) {
      upsertCheck(deps.db, { ...base, state: 'retry', reason: null, next_check_at: new Date(now.getTime() + RETRY_MINUTES * 60_000).toISOString() });
    } else {
      const row = upsertCheck(deps.db, { ...base, state: 'failed', reason: ev.reason, next_check_at: null });
      raiseException(deps.db, eligibilityCheck, row, { title: titleOf(ev.reason, row.data, visit), team_key: wf.settings.team_key, visitStart: visit.startAt }, ENGINE_ACTOR, now);
      counts.failed += 1;
    }
  }
  return counts;
}

// ───────────── the card ─────────────

const STATE_LABELS: Record<string, string> = {
  failed: 'Needs attention',
  retry: 'Waiting for the payer',
  verified: 'Verified',
  self_pay: 'Self-pay',
};

async function view(deps: AppDeps, row: CheckRow): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>> {
  const facts: { label: string; value: string }[] = [];
  const p = row.patient_id
    ? (deps.db.prepare('SELECT insurance_carrier, insurance_plan_type, insurance_member_last4 FROM crm_patients WHERE id = ?').get(row.patient_id) as
        | { insurance_carrier: string | null; insurance_plan_type: string | null; insurance_member_last4: string | null }
        | undefined)
    : undefined;
  if (p?.insurance_carrier) facts.push({ label: 'Carrier', value: p.insurance_carrier });
  if (p?.insurance_plan_type) facts.push({ label: 'Plan type', value: p.insurance_plan_type.toUpperCase() });
  if (p?.insurance_member_last4) facts.push({ label: 'Member ID', value: `ending ${p.insurance_member_last4}` });
  if (row.checked_at) {
    const local = localParts(new Date(row.checked_at), PRACTICE_TIME_ZONE);
    facts.push({ label: 'Last checked', value: whenLabel({ date: local.date, start: local.time }) });
  }
  return { checklist: checklistOf(row), facts, state_label: STATE_LABELS[row.state] ?? 'Closed' };
}

// ───────────── the actions ─────────────

const noInput = z.strictObject({});
const mark = (label: string, value: string): { label: string; value: string }[] => [{ label, value }];

export const markVerified: ExceptionActionDef = {
  name: 'mark_verified',
  label: 'Mark verified',
  checks: [KEY],
  primary: true,
  confirm: "You confirmed this patient's coverage by phone or portal?",
  input: noInput,
  when: (row) => row.state === 'failed',
  async run() {
    return { outcome: 'verified', resolve: true, preview: mark('The item', 'Closes as verified') };
  },
};

export const selfPay: ExceptionActionDef = {
  name: 'self_pay',
  label: 'Patient will pay themselves',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: noInput,
  when: (row) => row.state === 'failed',
  async run() {
    return { outcome: 'self_pay', resolve: true, preview: mark('The item', 'Closes as self-pay') };
  },
};

export const recheck: ExceptionActionDef = {
  name: 'recheck',
  label: 'Check again',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: noInput,
  when: (row) => row.state === 'failed',
  async run(ctx: ActionCtx) {
    const visit = ctx.row.appointment_id ? getVisit(ctx.deps.db, ctx.row.appointment_id) : null;
    if (!visit || !['scheduled', 'confirmed'].includes(visit.status)) return { outcome: 'visit_cancelled', resolve: true };
    const ev = await ask(ctx.deps, visit, ctx.signal);
    const next = { ...ctx.row, data: dataOf(ev), attempts: ctx.row.attempts };
    const preview = checklistOf({ ...next, state: ev.reason === null ? 'verified' : 'failed' }).map((l) => ({ label: l.label, value: l.detail ?? { ok: 'OK', failed: 'Failed', pending: 'Waiting', todo: 'Not checked', na: 'Not applicable' }[l.state] }));
    if (ev.reason === null) return { outcome: 'rechecked_ok', resolve: true, preview };
    if (!ctx.dryRun) {
      upsertCheck(ctx.deps.db, { check_key: KEY, ref: ctx.row.ref, patient_id: ctx.row.patient_id, state: 'failed', reason: ev.reason, checked_at: ctx.now.toISOString(), data: dataOf(ev) });
    }
    return { outcome: 'still_failing', resolve: false, preview };
  },
};

// ───────────── the check ─────────────

export const eligibilityCheck: ExceptionCheck<EligibilitySettings> = {
  key: KEY,
  ops_type: 'exc_eligibility',
  label: 'Insurance eligibility',
  roles: ['eligibility'],
  settings: eligibilitySettings,
  params(db): readonly ParamField[] {
    return [
      { name: 'team_key', label: 'Team that works failures', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: 'billing' },
      { name: 'horizon_hours', label: 'Check this long before each visit', type: 'int', min: 24, max: 168, unit: 'hours', default: 72 },
    ];
  },
  schedule: () => [{ job: 'scan', kind: 'open_hours', every_minutes: 15 }],
  lines: LINES,
  run,
  view,
};

/** Each visit's eligibility as the schedule shows it (FD-51's huddle): `unchecked` for a visit this check has no answer for. */
export function eligibilityForVisits(db: Db, appointmentIds: readonly string[]): Map<string, 'verified' | 'failed' | 'unchecked' | 'pending' | 'self_pay'> {
  const rows = db
    .prepare('SELECT appointment_id, state FROM exception_checks WHERE check_key = ? AND appointment_id IN (SELECT value FROM json_each(?))')
    .all(KEY, JSON.stringify(appointmentIds)) as { appointment_id: string; state: string }[];
  const byId = new Map(rows.map((r) => [r.appointment_id, r.state]));
  const out = new Map<string, 'verified' | 'failed' | 'unchecked' | 'pending' | 'self_pay'>();
  for (const id of appointmentIds) {
    const s = byId.get(id);
    out.set(id, s === 'verified' || s === 'failed' || s === 'self_pay' ? s : s === 'retry' ? 'pending' : 'unchecked');
  }
  return out;
}
