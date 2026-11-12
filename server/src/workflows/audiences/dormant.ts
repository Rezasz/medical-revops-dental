// The dormant audience (spec §6.5 "Seeded workflows", FD-61): active patients whose last visit is `months` or more
// behind, with nothing booked, who are not in an active recall run. Read from the CRM mirror in practice dates (never
// the server's date). Also home to the "booked since the run began" goal that no_show shares.

import { z } from 'zod';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import { localParts } from '../../lib/time.js';
import type { AudienceDef, AudienceMember, RunRecord } from '../types.js';

/** A visit that is still on the books. */
const LIVE_STATUSES = ['scheduled', 'confirmed'];
/** A visit that counts as the patient having booked: live, or already done. */
const BOOKED_STATUSES = ['scheduled', 'confirmed', 'completed'];
/** The audience is read at most this wide; the engine enrols 200 a tick anyway (types.ts `members`). */
const MEMBERS_MAX = 5000;

const paramsSchema = z.strictObject({
  months: z.number().int().min(12).max(60).default(18),
});

/** The practice's date at an instant. */
export const practiceDate = (now: Date): string => localParts(now, PRACTICE_TIME_ZONE).date;
export const json = (v: readonly string[]): string => JSON.stringify(v);
export { LIVE_STATUSES };

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/**
 * A calendar-month step back on a practice date: the 18th of May minus 18 months is the 18th of November a year and a
 * half earlier, and a day the month lacks clamps to its last (the 31st of August minus 18 months is the 28th of February).
 */
export function monthsBefore(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) - months;
  const year = Math.floor(index / 12);
  const month = index - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${pad(year, 4)}-${pad(month + 1)}-${pad(Math.min(d, lastDay))}`;
}

/**
 * Booked since the run began (the goal of reactivation and no-show follow-up): any visit of the patient, of any type,
 * scheduled, confirmed or completed, dated on or after the run's start day and written by Dentrix no earlier than the
 * run. strftime puts both timestamps in one form, so "…:00Z" and "…:00.000Z" compare as the instants they are.
 */
export function bookedSince(db: Db, run: RunRecord): { ref: string; at: string } | null {
  const row = db
    .prepare(
      `SELECT id, pms_updated_at FROM crm_appointments
        WHERE patient_id = :patient AND date >= :start
          AND status IN (SELECT value FROM json_each(:booked))
          AND strftime('%Y-%m-%dT%H:%M:%fZ', pms_updated_at) >= strftime('%Y-%m-%dT%H:%M:%fZ', :created)
        ORDER BY pms_updated_at, id LIMIT 1`,
    )
    .get({ patient: run.subject_id, start: practiceDate(new Date(run.created_at)), booked: json(BOOKED_STATUSES), created: run.created_at }) as
    | { id: string; pms_updated_at: string }
    | undefined;
  return row ? { ref: row.id, at: row.pms_updated_at } : null;
}

interface MemberRow {
  id: string;
  first_name: string | null;
  preferred_language: string | null;
  last_visit: string;
}

export const dormant: AudienceDef = {
  key: 'dormant',
  kind: 'reactivation',
  label: 'Not seen in a while',
  description: 'Active patients not seen for a year and a half or more, with nothing booked.',
  subject: 'patient',
  anchor: 'date',
  goal: 'booked',
  reply_scenario: 'recall_reply',
  excludes_active: ['recall'],
  params: [{ name: 'months', label: 'Not seen for', type: 'int', min: 12, max: 60, unit: 'months', default: 18 }],
  parse: (raw) => paramsSchema.parse(raw),

  members(db: Db, params, now): AudienceMember[] {
    const p = paramsSchema.parse(params);
    const today = practiceDate(now);
    const rows = db
      .prepare(
        `SELECT pt.id, pt.first_name, pt.preferred_language, pt.last_visit
           FROM crm_patients pt
          WHERE pt.status = 'active'
            AND pt.last_visit IS NOT NULL AND pt.last_visit <= :cutoff
            AND NOT EXISTS (
              SELECT 1 FROM crm_appointments a
               WHERE a.patient_id = pt.id AND a.date >= :today
                 AND a.status IN (SELECT value FROM json_each(:live)))
          ORDER BY pt.id LIMIT :limit`,
      )
      .all({ cutoff: monthsBefore(today, p.months), today, live: json(LIVE_STATUSES), limit: MEMBERS_MAX }) as MemberRow[];
    // The episode is the visit the patient lapsed from; the anchor is the practice date they were first found dormant.
    return rows.map((r) => ({
      subject_id: r.id,
      patient_id: r.id,
      conversation_id: null,
      audience_ref: `dormant:${r.last_visit}`,
      anchor: today,
      rank: 0,
      first_name: r.first_name,
      language: r.preferred_language,
    }));
  },

  stillMatches(db, _params, run, now) {
    // A patient who left, a new last visit (a new episode) or a visit booked for the days ahead ends it.
    const row = db
      .prepare(
        `SELECT 1 FROM crm_patients pt
          WHERE pt.id = :patient AND pt.status = 'active' AND :ref = 'dormant:' || pt.last_visit
            AND NOT EXISTS (
              SELECT 1 FROM crm_appointments a
               WHERE a.patient_id = pt.id AND a.date >= :today
                 AND a.status IN (SELECT value FROM json_each(:live)))`,
      )
      .get({ patient: run.subject_id, ref: run.audience_ref, today: practiceDate(now), live: json(LIVE_STATUSES) });
    return row !== undefined;
  },

  goalMet: (db, run) => bookedSince(db, run),
};
