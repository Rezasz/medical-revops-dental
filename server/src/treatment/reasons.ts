// Treatment reasons (FD-49, spec §6.6 "Treatment reasons"): why a patient has not scheduled their treatment, and what
// happens next for each reason. A reason is one append-only row; the next action (a task for the right team, the run
// handed off, or the run's next step moved to the date the patient gave) and FD-14's `treatment_reason` event are
// written in the same transaction, so nothing is half done. The assistant records through the `record_treatment_reason`
// action and staff through the route; both come here. Nothing here messages the patient. Dates are practice dates.
// Logs carry ids and reason keys only: never a name, a date the patient gave or a word they wrote.

import { PRACTICE_TIME_ZONE, TREATMENT_REASONS, type CadenceSettings, type RecordedTreatmentReason, type TreatmentOpenItem, type TreatmentReason } from '../contracts.js';
import { addEvent, openOperationsItem, updateConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { addDays, localParts, zonedInstant } from '../lib/time.js';
import { activeRunFor, deferRun, exitRun, getRun, type RunRaw } from '../workflows/runs.js';
import type { RunRecord } from '../workflows/types.js';

export type NextAction = 'billing_task' | 'clinical_task' | 'front_office_task' | 'defer' | 'continue';

/** `no_plan`: not the patient's plan, or nothing left to schedule on it. `invalid_date`: a date missing, not a date, or out of range. */
export class TreatmentReasonError extends Error {
  override name = 'TreatmentReasonError';
  constructor(readonly code: 'no_plan' | 'invalid_date') {
    super(code);
  }
}

/** The task a reason opens: its team and its fixed title (never a name or an amount). */
const TASKS: Partial<Record<RecordedTreatmentReason, { team: string; title: string; next: NextAction }>> = {
  cost: { team: 'billing', title: 'Treatment follow-up: cost question', next: 'billing_task' },
  fear: { team: 'clinical', title: 'Treatment follow-up: patient is anxious', next: 'clinical_task' },
  insurance: { team: 'billing', title: 'Treatment follow-up: check benefits', next: 'billing_task' },
  second_opinion: { team: 'front_office', title: 'Treatment follow-up: second opinion', next: 'front_office_task' },
};
/** The reasons that hand the run to a person. */
const HANDS_OFF: ReadonlySet<RecordedTreatmentReason> = new Set(['cost', 'insurance', 'second_opinion']);
/** A deferred step goes out at this time of day on the date the patient gave. */
const FOLLOW_UP_AT = '10:00';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PLAN_REF = /^plan:([^#]+)/;
const planOfRun = (run: Pick<RunRecord, 'audience_ref'>): string | null => PLAN_REF.exec(run.audience_ref)?.[1] ?? null;

interface PlanRow {
  id: string;
  patient_id: string;
  created_on: string;
  status: string;
  items: string;
}
interface PlanItem {
  priority: string;
  status: string;
}
const itemsOf = (plan: Pick<PlanRow, 'items'>): PlanItem[] => parseJson<PlanItem[]>(plan.items, []);
const hasProposed = (plan: Pick<PlanRow, 'items'>): boolean => itemsOf(plan).some((i) => i.status === 'proposed');

/** The patient's plan when it is theirs, still open and has something left to schedule. */
function usablePlan(db: Db, patientId: string, planId: string): PlanRow | null {
  const plan = db.prepare('SELECT id, patient_id, created_on, status, items FROM crm_treatment_plans WHERE id = ? AND patient_id = ?').get(planId, patientId) as PlanRow | undefined;
  return plan && plan.status === 'open' && hasProposed(plan) ? plan : null;
}

/**
 * The plan a patient's reason is about: their active treatment run's plan; else their newest open plan with a proposed
 * item; else none. Another patient's plan is never returned.
 */
export function planFor(db: Db, patientId: string): string | null {
  const run = activeRunFor(db, patientId, 'treatment');
  const ofRun = run ? planOfRun(run) : null;
  if (ofRun !== null && usablePlan(db, patientId, ofRun)) return ofRun;
  const open = db.prepare("SELECT id, items FROM crm_treatment_plans WHERE patient_id = ? AND status = 'open' ORDER BY created_on DESC, id DESC").all(patientId) as Pick<PlanRow, 'id' | 'items'>[];
  return open.find(hasProposed)?.id ?? null;
}

/** The follow-up date a reason needs, checked against the practice's calendar; null for a reason that takes none. */
function followUpDate(reason: RecordedTreatmentReason, raw: string | undefined, now: Date): string | null {
  const def = TREATMENT_REASONS.find((r) => r.key === reason);
  if (!def || !def.needs_date || def.max_days === null) return null;
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  // A real calendar date (2027-02-30 is not one), from tomorrow to `max_days` ahead of the practice's today.
  if (raw === undefined || !DATE.test(raw) || addDays(raw, 0) !== raw || raw <= today || raw > addDays(today, def.max_days)) throw new TreatmentReasonError('invalid_date');
  return raw;
}

export interface RecordInput {
  patient_id: string;
  plan_id: string;
  reason: RecordedTreatmentReason;
  follow_up_on?: string;
  source: 'assistant' | 'staff';
  actor: Actor;
  conversation_id?: number;
  dryRun?: boolean;
}

/**
 * Records a reason and does its next action, in one transaction. Throws TreatmentReasonError for a plan that is not the
 * patient's (or has nothing proposed) and for a missing or out-of-range date, and writes nothing then. A dry run checks
 * the same and writes nothing at all. `next` is `defer` only when a run of that plan was actually moved.
 */
export function recordTreatmentReason(deps: AppDeps, r: RecordInput): { id: number | null; next: NextAction } {
  const { db } = deps;
  const date = followUpDate(r.reason, r.follow_up_on, clockNow());
  const out = db
    .transaction((): { id: number | null; next: NextAction; plan: string } => {
      if (usablePlan(db, r.patient_id, r.plan_id) === null) throw new TreatmentReasonError('no_plan');
      // Only the run that is on this plan is the reason's to end or move.
      const found = activeRunFor(db, r.patient_id, 'treatment');
      const run = found && planOfRun(found) === r.plan_id ? found : null;
      const task = TASKS[r.reason];
      const next: NextAction = task ? task.next : date !== null && run ? 'defer' : 'continue';
      if (r.dryRun) return { id: null, next, plan: r.plan_id };

      // The writer lock is held from here to the commit, so the next id is this row's (and its task's ops_ref).
      const id = db.prepare('SELECT coalesce(max(id), 0) + 1 FROM treatment_reasons').pluck().get() as number;
      let taskId: number | null = null;
      if (task) {
        const item = openOperationsItem(
          db,
          {
            ops_type: 'treatment_reason',
            ops_ref: `treason:${id}`,
            title: task.title,
            payload: { patient_id: r.patient_id, plan_id: r.plan_id, reason: r.reason, run_id: run?.id ?? null },
            team_key: task.team,
          },
          r.actor,
        );
        taskId = item.conversation.id;
        if (item.conversation.patient_id !== r.patient_id) updateConversation(db, taskId, { patient_id: r.patient_id }, r.actor);
      }
      db.prepare(
        `INSERT INTO treatment_reasons (id, patient_id, plan_id, reason, follow_up_on, source, actor_kind, actor_id, conversation_id, run_id, task_conversation_id, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, r.patient_id, r.plan_id, r.reason, date, r.source, r.actor.kind, r.actor.kind === 'staff' ? r.actor.id : null, r.conversation_id ?? null, run?.id ?? null, taskId, nowIso());

      // The thread it came in on, else its task, else the patient's newest thread; with none of them the row is the record.
      const where =
        r.conversation_id ??
        taskId ??
        (db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND patient_id = ? ORDER BY last_activity_at DESC, id DESC LIMIT 1").pluck().get(r.patient_id) as number | undefined);
      if (where !== undefined) addEvent(db, where, 'treatment_reason', { reason: r.reason }, r.actor);

      if (run && HANDS_OFF.has(r.reason)) exitRun(db, run.id, 'handed_off', r.actor);
      else if (run && date !== null) deferRun(db, run.id, zonedInstant(date, FOLLOW_UP_AT, PRACTICE_TIME_ZONE), r.reason, r.actor);
      return { id, next, plan: r.plan_id };
    })
    .immediate();
  if (out.id !== null) deps.log.info({ reason_id: out.id, plan_id: out.plan, reason: r.reason, source: r.source, next: out.next }, 'treatment reason');
  return { id: out.id, next: out.next };
}

// ───────────── the open list ─────────────

interface ItemSource {
  patient_id: string;
  plan_id: string;
  run: Pick<RunRaw, 'id' | 'workflow_id' | 'next_step_id'> | null;
}

/** "Objection question", or "Day 7": where the run is. A step the settings no longer have reads nothing. */
function stepLabel(db: Db, run: NonNullable<ItemSource['run']>): string | null {
  if (run.next_step_id === null) return null;
  const raw = db
    .prepare('SELECT v.settings FROM workflow_versions v JOIN workflows w ON w.id = v.workflow_id AND v.version = w.version WHERE w.id = ?')
    .pluck()
    .get(run.workflow_id) as string | undefined;
  const step = parseJson<Partial<CadenceSettings> | null>(raw ?? '', null)?.steps?.find((s) => s.id === run.next_step_id);
  if (!step) return null;
  if (step.label) return step.label;
  return 'day' in step.timing ? `Day ${step.timing.day}` : `After ${step.timing.hours} hours`;
}

function itemOf(db: Db, s: ItemSource): TreatmentOpenItem | null {
  const plan = db.prepare('SELECT id, patient_id, created_on, status, items FROM crm_treatment_plans WHERE id = ? AND patient_id = ?').get(s.plan_id, s.patient_id) as PlanRow | undefined;
  if (!plan) return null;
  const items = itemsOf(plan);
  // The plan's priority is its best item still to schedule, else its best item.
  const best = (list: PlanItem[]): 'A' | 'B' | 'C' | null => (['A', 'B', 'C'] as const).find((p) => list.some((i) => i.priority === p)) ?? null;
  const priority = best(items.filter((i) => i.status === 'proposed')) ?? best(items) ?? 'C';
  const patient = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(s.patient_id) as { first_name: string; last_name: string } | undefined;
  const latest = db.prepare('SELECT reason, at, follow_up_on FROM treatment_reasons WHERE plan_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(s.plan_id) as
    | { reason: TreatmentReason; at: string; follow_up_on: string | null }
    | undefined;
  return {
    run_id: s.run?.id ?? null,
    patient_id: s.patient_id,
    name: patient ? `${patient.first_name} ${patient.last_name}`.trim() || null : null,
    plan_id: s.plan_id,
    priority,
    step_label: s.run ? stepLabel(db, s.run) : null,
    reason: latest?.reason ?? null,
    reason_at: latest?.at ?? null,
    follow_up_on: latest?.follow_up_on ?? null,
  };
}

/** One plan's row as the panel shows it, or null when the plan is not that patient's. */
export function openItemFor(db: Db, patientId: string, planId: string): TreatmentOpenItem | null {
  const found = activeRunFor(db, patientId, 'treatment');
  const run = found && planOfRun(found) === planId ? getRun(db, found.id) : null;
  return itemOf(db, { patient_id: patientId, plan_id: planId, run });
}

/** The treatment runs still going, best priority first and then soonest due, at most 50. */
export function openItems(db: Db): TreatmentOpenItem[] {
  const runs = db
    .prepare(
      `SELECT r.id, r.workflow_id, r.next_step_id, r.patient_id, r.audience_ref FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
        WHERE w.kind = 'treatment' AND r.state IN ('active', 'paused') AND r.patient_id IS NOT NULL AND r.audience_ref LIKE 'plan:%'
        ORDER BY r.rank, r.next_due_at IS NULL, r.next_due_at, r.id LIMIT 50`,
    )
    .all() as (Pick<RunRaw, 'id' | 'workflow_id' | 'next_step_id' | 'audience_ref'> & { patient_id: string })[];
  return runs.flatMap((r) => {
    const plan = planOfRun(r);
    const item = plan === null ? null : itemOf(db, { patient_id: r.patient_id, plan_id: plan, run: r });
    return item ? [item] : [];
  });
}

// ───────────── the scenario ─────────────

// FD-33's seeded steps, word for word (reasons.test.ts checks them against the seed): the upgrade replaces them only
// while they are still exactly these.
const SEEDED_STEPS = [
  '1. Use @get_patient_overview to see the treatment that is waiting.',
  '2. Ask whether they would like to schedule it.',
  '3. If yes, use @find_slots for that visit type and offer at most three times, using the labels word for word. When they pick one, use @book_slot and confirm the booked time in one sentence.',
  '4. If they say cost or insurance is the reason they are waiting, do not discuss it. Use @hand_off to `billing` with a one-line summary.',
].join('\n');

const UPGRADED_STEPS = [
  '1. Use @get_patient_overview to see the treatment that is waiting.',
  '2. Offer to schedule it: use @find_slots for that visit type and offer at most three times, using the labels word for word. When they pick one, use @book_slot and confirm the booked time in one sentence.',
  '3. If they hesitate, ask what is holding them back, then use @record_treatment_reason with the reason they give. For family or waiting, ask which date to follow up on first.',
  '4. If the reason is cost or insurance, do not discuss it: @record_treatment_reason hands them to billing, so tell them a team member will follow up.',
].join('\n');

/**
 * Boot, under the Atlantic profile: the seeded Treatment follow-up scenario learns `record_treatment_reason`. It is one
 * conditional UPDATE on the steps still being FD-33's seeded text, so an edited scenario is never touched and a second
 * run changes nothing.
 */
export function upgradeTreatmentScenario(db: Db): void {
  db.prepare("UPDATE scenarios SET steps = ?, updated_at = ? WHERE key = 'treatment_followup' AND steps = ?").run(UPGRADED_STEPS, nowIso(), SEEDED_STEPS);
}
