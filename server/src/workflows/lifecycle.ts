// The patient lifecycle map (FD-104, spec §6.5 "Lifecycle map"): the nine stages of a patient's journey, the workflows
// that sit on each, and how many people are at the stage now, read from FD-18's mirror at the clock's `now`. Reads only.
// Visits count visits (confirmation, pre-visit, appointment, post-visit, review); the other stages count patients. The
// workflow figures are FD-44's own (`workflowCounts`, `workflowSummary`): nothing is counted by hand here.

import { LIFECYCLE_STAGES, PRACTICE_TIME_ZONE, type CadenceSettings, type LifecycleStage, type LifecycleStageView } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { addDays, localParts } from '../lib/time.js';
import { dormant } from './audiences/dormant.js';
import { recallDue } from './audiences/recallDue.js';
import { workflowCounts, workflowSummary } from './live.js';
import { STAGE_OF_KIND, STAGE_OF_WORKFLOW } from './stages.js';
import { getWorkflow, listWorkflows } from './store.js';
import type { AudienceDef } from './types.js';

const DAY_MS = 86_400_000;

const STAGE_LABELS: Readonly<Record<LifecycleStage, string>> = {
  confirmation: 'Confirmation',
  pre_visit: 'Pre-visit',
  appointment: 'Appointment',
  post_visit: 'Post-visit',
  treatment: 'Treatment',
  recall: 'Recall',
  reactivation: 'Reactivation',
  review: 'Review',
  ar: 'AR',
};

const PRIORITIES: readonly unknown[] = ['A', 'B', 'C'];

/** The stage a workflow sits on: its seed's entry (null is off the journey), else a copy's kind, else none. */
function stageOf(key: string, kind: keyof typeof STAGE_OF_KIND | null): LifecycleStage | null {
  if (Object.hasOwn(STAGE_OF_WORKFLOW, key)) return STAGE_OF_WORKFLOW[key] ?? null;
  return kind === null ? null : STAGE_OF_KIND[kind];
}

/** An audience's members now, with the parameters stored on the workflow that has `key`, else the audience's defaults. */
export function membersOf(db: Db, audience: AudienceDef, key: string, now: Date): number {
  const wf = getWorkflow(db, key);
  const stored = wf && wf.status !== 'archived' && wf.pattern === 'cadence' ? (wf.settings as CadenceSettings).audience.params : {};
  return audience.members(db, audience.parse(stored), now).length;
}

/** Patients with an open plan that holds a proposed item (FD-52's rule: the item's priority is one of A to C). */
function treatmentPatients(db: Db): number {
  const rows = db.prepare("SELECT patient_id, items FROM crm_treatment_plans WHERE status = 'open'").all() as { patient_id: string; items: string }[];
  const patients = new Set<string>();
  for (const r of rows) {
    const items = parseJson<{ priority?: unknown; status?: unknown }[]>(r.items, []);
    if (items.some((i) => i.status === 'proposed' && PRIORITIES.includes(i.priority))) patients.add(r.patient_id);
  }
  return patients.size;
}

function populations(db: Db, now: Date): Record<LifecycleStage, number | null> {
  if ((db.prepare('SELECT COUNT(*) FROM crm_patients').pluck().get() as number) === 0) {
    return Object.fromEntries(LIFECYCLE_STAGES.map((s) => [s, null])) as Record<LifecycleStage, null>;
  }
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const visits = (statuses: readonly string[], from: number, to: number): number =>
    db
      .prepare(`SELECT COUNT(*) FROM crm_appointments WHERE date >= ? AND date <= ? AND status IN (${statuses.map(() => '?').join(', ')})`)
      .pluck()
      .get(addDays(today, from), addDays(today, to), ...statuses) as number;
  const todays = db.prepare("SELECT COUNT(*) FROM crm_appointments WHERE date = ? AND status != 'cancelled'").pluck().get(today) as number;
  return {
    confirmation: visits(['scheduled'], 1, 2),
    pre_visit: visits(['scheduled', 'confirmed'], 1, 7),
    appointment: todays,
    post_visit: visits(['completed'], -2, 0),
    treatment: treatmentPatients(db),
    recall: membersOf(db, recallDue, 'recall', now),
    reactivation: membersOf(db, dormant, 'reactivation', now),
    review: visits(['completed'], -7, 0),
    ar: db.prepare('SELECT COUNT(*) FROM crm_balances WHERE d31_60 + d61_90 + d90_plus > 0').pluck().get() as number,
  };
}

export function lifecycle(db: Db, now: Date): LifecycleStageView[] {
  const people = populations(db, now);
  const results = new Map(workflowSummary(db, new Date(now.getTime() - 7 * DAY_MS)).map((r) => [r.key, r]));
  const stages = new Map<LifecycleStage, LifecycleStageView>(
    LIFECYCLE_STAGES.map((key) => [key, { key, label: STAGE_LABELS[key], patients: people[key], workflows: [], covered: false }]),
  );
  for (const wf of listWorkflows(db)) {
    const stage = stageOf(wf.key, wf.kind);
    const view = stage === null ? undefined : stages.get(stage);
    if (!view || wf.status === 'archived') continue;
    // Only a cadence has runs; an exception or a report has no sends or bookings to count.
    const r = wf.pattern === 'cadence' ? results.get(wf.key) : undefined;
    view.workflows.push({
      key: wf.key,
      name: wf.name,
      pattern: wf.pattern,
      status: wf.status,
      active: wf.pattern === 'cadence' ? workflowCounts(db, wf).active_runs : 0,
      sent_7d: r?.sent ?? 0,
      booked_7d: r?.booked ?? 0,
    });
    if (wf.status === 'on') view.covered = true;
  }
  return [...stages.values()];
}
