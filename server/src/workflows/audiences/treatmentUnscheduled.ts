// The treatment_unscheduled audience (spec §6.5 "Seeded workflows", FD-49): active patients with an open treatment plan,
// presented within a window, that still has a proposed item of a chosen priority. Read from the CRM mirror in practice
// dates (never the server's date). A patient is one member: their best plan, so two open plans never start two runs.

import { z } from 'zod';
import { PRACTICE_TIME_ZONE, type CadenceSettings } from '../../contracts.js';
import { parseJson, type Db } from '../../db/core.js';
import { addDays, localParts } from '../../lib/time.js';
import type { AudienceDef, AudienceMember } from '../types.js';

/** The audience is read at most this wide; the engine enrols 200 a tick anyway (types.ts `members`). */
const MEMBERS_MAX = 5000;
const PRIORITIES = ['A', 'B', 'C'] as const;

const paramsSchema = z.strictObject({
  priorities: z.array(z.enum(PRIORITIES)).min(1).max(PRIORITIES.length).default(['A', 'B']),
  presented_within_days: z.number().int().min(7).max(730).default(365),
});

const todayAt = (now: Date): string => localParts(now, PRACTICE_TIME_ZONE).date;
const json = (v: readonly string[]): string => JSON.stringify(v);
const PLAN_REF = /^plan:([^#]+)/;

/** The proposed items of a plan whose priority is one of `:chosen`. */
const CHOSEN_PROPOSED = `EXISTS (
  SELECT 1 FROM json_each(p.items) i
   WHERE json_extract(i.value, '$.status') = 'proposed' AND json_extract(i.value, '$.priority') IN (SELECT value FROM json_each(:chosen)))`;

interface MemberRow {
  patient_id: string;
  first_name: string | null;
  preferred_language: string | null;
  plan_id: string;
  created_on: string;
  rank: number;
}

export const treatmentUnscheduled: AudienceDef = {
  key: 'treatment_unscheduled',
  kind: 'treatment',
  label: 'Treatment not scheduled',
  description: 'Active patients with treatment presented but not scheduled, priority A first.',
  subject: 'patient',
  anchor: 'date',
  goal: 'treatment_scheduled',
  reply_scenario: 'treatment_followup',
  params: [
    { name: 'priorities', label: 'Priority', type: 'multi', options: PRIORITIES.map((p) => ({ value: p, label: p })), default: ['A', 'B'] },
    { name: 'presented_within_days', label: 'Presented within', type: 'int', min: 7, max: 730, unit: 'days', default: 365 },
  ],
  parse: (raw) => paramsSchema.parse(raw),

  members(db: Db, params, now): AudienceMember[] {
    const p = paramsSchema.parse(params);
    const today = todayAt(now);
    // One row per patient: their best plan by the best proposed priority (A, B, C), then the newest, then the id. The rank
    // is that priority as 0, 1 or 2, whichever priorities the workflow chose.
    const rows = db
      .prepare(
        `SELECT patient_id, first_name, preferred_language, plan_id, created_on,
                CASE best WHEN 'A' THEN 0 WHEN 'B' THEN 1 ELSE 2 END AS rank
           FROM (
             SELECT pt.id AS patient_id, pt.first_name, pt.preferred_language, p.id AS plan_id, p.created_on, b.best,
                    ROW_NUMBER() OVER (PARTITION BY pt.id ORDER BY b.best, p.created_on DESC, p.id) AS n
               FROM crm_patients pt
               JOIN crm_treatment_plans p ON p.patient_id = pt.id
               JOIN (SELECT p2.id AS plan_id, (SELECT min(json_extract(i.value, '$.priority')) FROM json_each(p2.items) i WHERE json_extract(i.value, '$.status') = 'proposed') AS best
                       FROM crm_treatment_plans p2) b ON b.plan_id = p.id
              WHERE pt.status = 'active' AND p.status = 'open'
                AND p.created_on >= :from AND p.created_on <= :today
                AND ${CHOSEN_PROPOSED})
          WHERE n = 1
          ORDER BY rank, created_on DESC, patient_id LIMIT :limit`,
      )
      .all({ from: addDays(today, -p.presented_within_days), today, chosen: json(p.priorities), limit: MEMBERS_MAX }) as MemberRow[];
    return rows.map((r) => ({
      subject_id: r.patient_id,
      patient_id: r.patient_id,
      conversation_id: null,
      audience_ref: `plan:${r.plan_id}`,
      anchor: r.created_on,
      rank: r.rank,
      first_name: r.first_name,
      language: r.preferred_language,
    }));
  },

  stillMatches(db, params, run) {
    // A patient who left, a plan closed or gone, or one with nothing of a chosen priority left to schedule ends it. The
    // window is not asked again: a plan already in a run stays in it.
    const p = paramsSchema.parse(params);
    const plan = PLAN_REF.exec(run.audience_ref)?.[1];
    if (plan === undefined) return false;
    const row = db
      .prepare(
        `SELECT 1 FROM crm_patients pt JOIN crm_treatment_plans p ON p.patient_id = pt.id
          WHERE pt.id = :patient AND pt.status = 'active' AND p.id = :plan AND p.status = 'open' AND ${CHOSEN_PROPOSED}`,
      )
      .get({ patient: run.subject_id, plan, chosen: json(p.priorities) });
    return row !== undefined;
  },

  goalMet(db, run, now) {
    // The chosen priorities are the workflow's own params: read from its current settings, the defaults when unreadable.
    const raw = db
      .prepare('SELECT v.settings FROM workflow_versions v JOIN workflows w ON w.id = v.workflow_id AND v.version = w.version WHERE w.id = ?')
      .pluck()
      .get(run.workflow_id) as string | undefined;
    const given = parseJson<Partial<CadenceSettings> | null>(raw ?? '', null)?.audience?.params ?? {};
    const parsed = paramsSchema.safeParse(given);
    const chosen = parsed.success ? parsed.data.priorities : paramsSchema.parse({}).priorities;
    const plan = PLAN_REF.exec(run.audience_ref)?.[1];
    if (plan === undefined) return null;
    // Nothing of a chosen priority is left to schedule, and something on the plan is scheduled or done.
    const row = db
      .prepare(
        `SELECT p.id FROM crm_treatment_plans p
          WHERE p.id = :plan AND p.patient_id = :patient
            AND NOT ${CHOSEN_PROPOSED}
            AND EXISTS (SELECT 1 FROM json_each(p.items) i WHERE json_extract(i.value, '$.status') IN ('scheduled', 'completed'))`,
      )
      .get({ plan, patient: run.subject_id, chosen: json(chosen) }) as { id: string } | undefined;
    return row ? { ref: row.id, at: now.toISOString() } : null;
  },
};
