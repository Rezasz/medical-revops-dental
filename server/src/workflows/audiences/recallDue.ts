// The recall_due audience (spec §6.5 "Seeded workflows", FD-47): active patients whose recall is due from
// `before_due_days` ahead to `overdue_max_days` behind, with no hygiene visit still to come. Read from the CRM mirror
// in practice dates (never the server's date). A moved due date is a new episode: audience_ref carries the date.

import { z } from 'zod';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import type { AppointmentType } from '../../integrations/contracts/pms.js';
import { addDays, localParts } from '../../lib/time.js';
import type { AudienceDef, AudienceMember } from '../types.js';

/** The visit types a recall asks for: the cleaning and the periodontal maintenance (Dentrix's `recall_type`s). */
export const HYGIENE_TYPES: readonly AppointmentType[] = ['prophy', 'perio_maint'];

/** A visit that is still on the books. */
const LIVE_STATUSES = ['scheduled', 'confirmed'];
/** A visit that counts as the patient having booked: live, or already done. */
const BOOKED_STATUSES = ['scheduled', 'confirmed', 'completed'];
/** The audience is read at most this wide; the engine enrols 200 a tick anyway (types.ts `members`). */
const MEMBERS_MAX = 5000;

const paramsSchema = z.strictObject({
  before_due_days: z.number().int().min(0).max(60).default(30),
  overdue_max_days: z.number().int().min(0).max(730).default(365),
});

const todayAt = (now: Date): string => localParts(now, PRACTICE_TIME_ZONE).date;
const json = (v: readonly string[]): string => JSON.stringify(v);

interface MemberRow {
  id: string;
  first_name: string | null;
  preferred_language: string | null;
  recall_due: string;
}

export const recallDue: AudienceDef = {
  key: 'recall_due',
  kind: 'recall',
  label: 'Recall due',
  description: 'Active patients due or overdue for a cleaning, with no cleaning booked.',
  subject: 'patient',
  anchor: 'date',
  goal: 'booked',
  reply_scenario: 'recall_reply',
  params: [
    { name: 'before_due_days', label: 'Start before the due date', type: 'int', min: 0, max: 60, unit: 'days', default: 30 },
    { name: 'overdue_max_days', label: 'Stop after overdue by', type: 'int', min: 0, max: 730, unit: 'days', default: 365 },
  ],
  parse: (raw) => paramsSchema.parse(raw),

  members(db: Db, params, now): AudienceMember[] {
    const p = paramsSchema.parse(params);
    const today = todayAt(now);
    const rows = db
      .prepare(
        `SELECT pt.id, pt.first_name, pt.preferred_language, pt.recall_due
           FROM crm_patients pt
          WHERE pt.status = 'active'
            AND pt.recall_due IS NOT NULL AND pt.recall_due >= :from AND pt.recall_due <= :to
            AND NOT EXISTS (
              SELECT 1 FROM crm_appointments a
               WHERE a.patient_id = pt.id AND a.date >= :today
                 AND a.status IN (SELECT value FROM json_each(:live))
                 AND a.type IN (SELECT value FROM json_each(:types)))
          ORDER BY pt.id LIMIT :limit`,
      )
      .all({
        from: addDays(today, -p.overdue_max_days),
        to: addDays(today, p.before_due_days),
        today,
        live: json(LIVE_STATUSES),
        types: json(HYGIENE_TYPES),
        limit: MEMBERS_MAX,
      }) as MemberRow[];
    return rows.map((r) => ({
      subject_id: r.id,
      patient_id: r.id,
      conversation_id: null,
      audience_ref: `recall:${r.recall_due}`,
      anchor: r.recall_due,
      rank: 0,
      first_name: r.first_name,
      language: r.preferred_language,
    }));
  },

  stillMatches(db, _params, run, now) {
    // A patient who left, a moved due date (the new date is a new episode) or a hygiene visit still to come ends it.
    const row = db
      .prepare(
        `SELECT 1 FROM crm_patients pt
          WHERE pt.id = :patient AND pt.status = 'active' AND pt.recall_due = :anchor
            AND NOT EXISTS (
              SELECT 1 FROM crm_appointments a
               WHERE a.patient_id = pt.id AND a.date >= :today
                 AND a.status IN (SELECT value FROM json_each(:live))
                 AND a.type IN (SELECT value FROM json_each(:types)))`,
      )
      .get({ patient: run.subject_id, anchor: run.anchor, today: todayAt(now), live: json(LIVE_STATUSES), types: json(HYGIENE_TYPES) });
    return row !== undefined;
  },

  goalMet(db, run) {
    // Booked since the run began: dated on or after its start day, and written by Dentrix no earlier than the run.
    // strftime puts both timestamps in one form, so "…:00Z" and "…:00.000Z" compare as the instants they are.
    const row = db
      .prepare(
        `SELECT id, pms_updated_at FROM crm_appointments
          WHERE patient_id = :patient AND date >= :start
            AND status IN (SELECT value FROM json_each(:booked))
            AND type IN (SELECT value FROM json_each(:types))
            AND strftime('%Y-%m-%dT%H:%M:%fZ', pms_updated_at) >= strftime('%Y-%m-%dT%H:%M:%fZ', :created)
          ORDER BY pms_updated_at, id LIMIT 1`,
      )
      .get({ patient: run.subject_id, start: todayAt(new Date(run.created_at)), booked: json(BOOKED_STATUSES), types: json(HYGIENE_TYPES), created: run.created_at }) as
      | { id: string; pms_updated_at: string }
      | undefined;
    return row ? { ref: row.id, at: row.pms_updated_at } : null;
  },
};
