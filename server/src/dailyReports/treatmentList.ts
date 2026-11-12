// The treatment list (FD-52, spec §6.5 pattern 4): nightly, for Front Office, the open treatment plans that still have a
// proposed item, best first, with what happened to each one. Read from the CRM mirror and the workflow tables; it contacts no
// one. The stored body holds ids, times and counts: `named` fills the names when the report is read.

import { PRACTICE_TIME_ZONE, type ReportSourceState, type TreatmentFunnel, type TreatmentListBody, type TreatmentListRow, type TreatmentReason } from '../contracts.js';
import { daysBetween } from '../crm/labels.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { localParts, type LocalDate } from '../lib/time.js';
import { treatmentFunnel } from '../treatment/funnel.js';
import { activeRunFor } from '../workflows/runs.js';
import type { ReportKind } from './types.js';

/** The list shows this many rows; `by_priority` still counts every plan. */
const CAP = 50;
const FUNNEL_DAYS = 90;
const PRIORITIES = ['A', 'B', 'C'] as const;
type Priority = (typeof PRIORITIES)[number];

const SOURCES = { plans: 'Treatment plans', funnel: 'Acceptance funnel' } as const;
type SourceId = keyof typeof SOURCES;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);
const isPriority = (v: unknown): v is Priority => (PRIORITIES as readonly unknown[]).includes(v);

interface Planned {
  plan_id: string;
  patient_id: string;
  created_on: LocalDate;
  priority: Priority;
  items: number;
  value_cents: number;
}

/**
 * Every open plan with at least one proposed item, ranked: priority A to C (the plan's best proposed item's), then value
 * (the proposed items' fees, highest first), then the oldest plan, then the id.
 */
function rankedPlans(db: Db): Planned[] {
  const rows = db.prepare("SELECT id, patient_id, created_on, items FROM crm_treatment_plans WHERE status = 'open'").all() as {
    id: string;
    patient_id: string;
    created_on: LocalDate;
    items: string;
  }[];
  const out: Planned[] = [];
  for (const r of rows) {
    const items = parseJson<{ priority?: unknown; status?: unknown; fee_cents?: unknown }[]>(r.items, []);
    const proposed = items.filter((i) => i.status === 'proposed' && isPriority(i.priority));
    const best = PRIORITIES.find((p) => proposed.some((i) => i.priority === p));
    if (best === undefined) continue;
    out.push({
      plan_id: r.id,
      patient_id: r.patient_id,
      created_on: r.created_on,
      priority: best,
      items: proposed.length,
      value_cents: proposed.reduce((sum, i) => sum + (typeof i.fee_cents === 'number' ? i.fee_cents : 0), 0),
    });
  }
  return out.sort(
    (a, b) =>
      PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) ||
      b.value_cents - a.value_cents ||
      (a.created_on < b.created_on ? -1 : a.created_on > b.created_on ? 1 : 0) ||
      (a.plan_id < b.plan_id ? -1 : a.plan_id > b.plan_id ? 1 : 0),
  );
}

/** What the listed rows carry beyond the plan itself, each read for one plan or patient. */
function rowsOf(db: Db, listed: readonly Planned[], today: LocalDate): TreatmentListRow[] {
  const reason = db.prepare('SELECT reason FROM treatment_reasons WHERE plan_id = ? ORDER BY at DESC, id DESC LIMIT 1').pluck();
  const visit = db.prepare("SELECT MIN(date) FROM crm_appointments WHERE patient_id = ? AND date >= ? AND status IN ('scheduled', 'confirmed')").pluck();
  // A message the gate blocked, or that failed to send, never reached the patient.
  const contact = db
    .prepare(
      `SELECT MAX(m.created_at) FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.patient_id = ? AND m.direction = 'out' AND (m.delivery IS NULL OR m.delivery NOT IN ('blocked', 'failed'))`,
    )
    .pluck();
  return listed.map((p) => ({
    patient_id: p.patient_id,
    patient_name: null,
    plan_id: p.plan_id,
    priority: p.priority,
    items: p.items,
    value_cents: p.value_cents,
    plan_age_days: Math.max(0, daysBetween(p.created_on, today)),
    next_visit: (visit.get(p.patient_id, today) as LocalDate | null | undefined) ?? null,
    reason: (reason.get(p.plan_id) as TreatmentReason | undefined) ?? null,
    in_workflow: activeRunFor(db, p.patient_id, 'treatment') !== null,
    last_contact_at: (contact.get(p.patient_id) as string | null | undefined) ?? null,
  }));
}

const emptyFunnel = (): TreatmentFunnel => ({
  days: FUNNEL_DAYS,
  priority: null,
  stages: (['presented', 'contacted', 'replied', 'reason', 'scheduled', 'completed'] as const).map((key) => ({ key, count: 0 })),
  reasons: {},
});

async function build(deps: AppDeps, now: Date): Promise<{ body: TreatmentListBody; sources: ReportSourceState[] }> {
  const { db } = deps;
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const body: TreatmentListBody = { rows: [], by_priority: { A: { plans: 0, value_cents: 0 }, B: { plans: 0, value_cents: 0 }, C: { plans: 0, value_cents: 0 } }, funnel: emptyFunnel() };
  const ok: Record<SourceId, boolean> = { plans: true, funnel: true };
  /** Runs one source; a throw marks it and leaves its lines as they were. */
  const source = (id: SourceId, run: () => void): void => {
    try {
      run();
    } catch (err) {
      ok[id] = false;
      deps.log.warn({ workflow: 'treatment_list', source: id, err_class: classOf(err) }, 'treatment list source failed');
    }
  };

  let total = 0;
  source('plans', () => {
    const all = rankedPlans(db);
    const by: TreatmentListBody['by_priority'] = { A: { plans: 0, value_cents: 0 }, B: { plans: 0, value_cents: 0 }, C: { plans: 0, value_cents: 0 } };
    for (const p of all) {
      by[p.priority].plans += 1;
      by[p.priority].value_cents += p.value_cents;
    }
    body.rows = rowsOf(db, all.slice(0, CAP), today);
    body.by_priority = by;
    total = all.length;
  });
  source('funnel', () => {
    body.funnel = treatmentFunnel(db, now, { days: FUNNEL_DAYS, priority: null });
  });

  deps.log.info({ workflow: 'treatment_list', day: today, plans: total, listed: body.rows.length, priority_a: body.by_priority.A.plans }, 'treatment list built');
  return { body, sources: (Object.keys(SOURCES) as SourceId[]).map((id) => ({ id, label: SOURCES[id], ok: ok[id] })) };
}

/** The body with its names filled from the mirror: null where the row is gone. The stored body is left as it is. */
function named(db: Db, stored: TreatmentListBody): TreatmentListBody {
  const patient = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?');
  return {
    ...stored,
    rows: stored.rows.map((r) => {
      const p = patient.get(r.patient_id) as { first_name: string; last_name: string } | undefined;
      return { ...r, patient_name: p ? `${p.first_name} ${p.last_name}`.trim() : null };
    }),
  };
}

export const treatmentListReport: ReportKind<TreatmentListBody> = {
  key: 'treatment_list',
  label: 'Treatment list',
  audience: 'team',
  // An admin may move the nightly run to the evening (19:00-23:45).
  evening: true,
  build: (deps, now) => build(deps, now),
  named,
  // Counts only: no amount and no name reaches a push.
  pushLine: (b) => `Treatment list: ${b.by_priority.A.plans + b.by_priority.B.plans + b.by_priority.C.plans} plans, ${b.by_priority.A.plans} priority A`,
};
