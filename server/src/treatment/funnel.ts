// The acceptance funnel (FD-49, spec §6.6 "Treatment reasons"): of the plans presented in the last 30, 90 or 180 days,
// how many were contacted, replied, got a reason, were scheduled and were completed. Each plan counts once per stage it
// reached, however many runs, steps or reasons it has: every stage is an EXISTS over the plan, never a join that could
// repeat it. Dates are practice dates. Read from the CRM mirror and the workflow tables; bound parameters only.

import { PRACTICE_TIME_ZONE, type TreatmentFunnel, type TreatmentReason } from '../contracts.js';
import type { Db } from '../db/core.js';
import { addDays, localParts } from '../lib/time.js';

type Stage = TreatmentFunnel['stages'][number]['key'];
const STAGES: readonly Stage[] = ['presented', 'contacted', 'replied', 'reason', 'scheduled', 'completed'];

// A run's plan is its audience_ref, `plan:<id>`; a run that reached its goal has `#<run id>` after it (runs.ts reachGoal).
// A plan's priority is its best item, whatever the item's state: the priority it was presented at.
const PLAN_FLAGS = `
  WITH chosen AS (
    SELECT p.id, p.items FROM crm_treatment_plans p
     WHERE p.created_on >= :from AND p.created_on <= :today
       AND (:priority IS NULL OR (SELECT min(json_extract(i.value, '$.priority')) FROM json_each(p.items) i) = :priority)
  ), runs AS (
    SELECT r.id AS run_id, r.replied_at, r.goal, r.state, r.exit_reason,
           CASE WHEN instr(r.audience_ref, '#') > 0 THEN substr(r.audience_ref, 1, instr(r.audience_ref, '#') - 1) ELSE r.audience_ref END AS plan_ref
      FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
     WHERE w.kind = 'treatment' AND r.audience_ref LIKE 'plan:%'
  ), flags AS (
    SELECT c.id,
      EXISTS (SELECT 1 FROM runs x JOIN workflow_run_steps s ON s.run_id = x.run_id WHERE x.plan_ref = 'plan:' || c.id AND s.outcome = 'sent') AS contacted,
      EXISTS (SELECT 1 FROM runs x WHERE x.plan_ref = 'plan:' || c.id AND x.replied_at IS NOT NULL) AS replied,
      EXISTS (SELECT 1 FROM treatment_reasons tr WHERE tr.plan_id = c.id) AS reason,
      (EXISTS (SELECT 1 FROM runs x WHERE x.plan_ref = 'plan:' || c.id AND x.goal = 'treatment_scheduled')
        OR EXISTS (SELECT 1 FROM json_each(c.items) i WHERE json_extract(i.value, '$.status') IN ('scheduled', 'completed'))) AS scheduled,
      EXISTS (SELECT 1 FROM json_each(c.items) i WHERE json_extract(i.value, '$.status') = 'completed') AS completed,
      (SELECT tr.reason FROM treatment_reasons tr WHERE tr.plan_id = c.id ORDER BY tr.at DESC, tr.id DESC LIMIT 1) AS latest,
      EXISTS (SELECT 1 FROM runs x WHERE x.plan_ref = 'plan:' || c.id AND x.state = 'completed' AND x.exit_reason = 'exhausted') AS exhausted
    FROM chosen c
  )`;

/**
 * The funnel for plans created in the last `days` practice days (the caller allows 30, 90 or 180), of one priority or all.
 * `reasons` is each plan's latest reason, plus `no_response` for a plan whose run ended `exhausted` with no reason row.
 */
export function treatmentFunnel(db: Db, now: Date, o: { days: number; priority: 'A' | 'B' | 'C' | null }): TreatmentFunnel {
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const bound = { from: addDays(today, -o.days), today, priority: o.priority };
  const counted = db
    .prepare(
      `${PLAN_FLAGS}
       SELECT COUNT(*) AS presented, coalesce(SUM(contacted), 0) AS contacted, coalesce(SUM(replied), 0) AS replied, coalesce(SUM(reason), 0) AS reason,
              coalesce(SUM(scheduled), 0) AS scheduled, coalesce(SUM(completed), 0) AS completed FROM flags`,
    )
    .get(bound) as Record<Stage, number>;
  const byReason = db
    .prepare(
      `${PLAN_FLAGS}
       SELECT key, COUNT(*) AS n FROM (SELECT coalesce(latest, CASE WHEN exhausted THEN 'no_response' END) AS key FROM flags) WHERE key IS NOT NULL GROUP BY key`,
    )
    .all(bound) as { key: TreatmentReason; n: number }[];
  return {
    days: o.days,
    priority: o.priority,
    stages: STAGES.map((key) => ({ key, count: counted[key] })),
    reasons: Object.fromEntries(byReason.map((r) => [r.key, r.n])),
  };
}
