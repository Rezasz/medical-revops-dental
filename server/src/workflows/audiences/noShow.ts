// The no_show audience (spec §6.5 "Seeded workflows", FD-61): a missed visit in the last `within_days` days whose
// patient is active and has nothing booked. One run per missed visit: the appointment's id is the episode, so a second
// miss is a new run. Read from the CRM mirror in practice dates.

import { z } from 'zod';
import type { Db } from '../../db/core.js';
import { addDays } from '../../lib/time.js';
import type { AudienceDef, AudienceMember } from '../types.js';
import { LIVE_STATUSES, bookedSince, json, practiceDate } from './dormant.js';

/** The audience is read at most this wide; the engine enrols 200 a tick anyway (types.ts `members`). */
const MEMBERS_MAX = 5000;
const REF = 'appt:';

const paramsSchema = z.strictObject({
  within_days: z.number().int().min(1).max(30).default(7),
});

interface MemberRow {
  appointment_id: string;
  date: string;
  patient_id: string;
  first_name: string | null;
  preferred_language: string | null;
}

export const noShow: AudienceDef = {
  key: 'no_show',
  kind: 'no_show',
  label: 'Missed a visit',
  description: 'Patients who missed a visit in the last days and have nothing booked.',
  subject: 'patient',
  anchor: 'date',
  goal: 'booked',
  reply_scenario: 'missed_visit',
  excludes_active: ['recall'],
  params: [{ name: 'within_days', label: 'Missed within', type: 'int', min: 1, max: 30, unit: 'days', default: 7 }],
  parse: (raw) => paramsSchema.parse(raw),

  members(db: Db, params, now): AudienceMember[] {
    const p = paramsSchema.parse(params);
    const today = practiceDate(now);
    const rows = db
      .prepare(
        `SELECT a.id AS appointment_id, a.date, pt.id AS patient_id, pt.first_name, pt.preferred_language
           FROM crm_appointments a JOIN crm_patients pt ON pt.id = a.patient_id
          WHERE a.status = 'no_show' AND a.date >= :from AND a.date <= :today
            AND pt.status = 'active'
            AND NOT EXISTS (
              SELECT 1 FROM crm_appointments b
               WHERE b.patient_id = pt.id AND b.date >= :today
                 AND b.status IN (SELECT value FROM json_each(:live)))
          ORDER BY a.date, a.id LIMIT :limit`,
      )
      .all({ from: addDays(today, -p.within_days), today, live: json(LIVE_STATUSES), limit: MEMBERS_MAX }) as MemberRow[];
    return rows.map((r) => ({
      subject_id: r.patient_id,
      patient_id: r.patient_id,
      conversation_id: null,
      audience_ref: `${REF}${r.appointment_id}`,
      anchor: r.date,
      rank: 0,
      first_name: r.first_name,
      language: r.preferred_language,
    }));
  },

  stillMatches(db, _params, run, now) {
    // Only the miss itself and the patient's bookings matter: the window is for enrolling, so a run whose send was held
    // back past it goes on. A visit Dentrix corrected, a patient who left or a visit booked ahead ends it.
    const row = db
      .prepare(
        `SELECT 1 FROM crm_appointments a JOIN crm_patients pt ON pt.id = a.patient_id
          WHERE a.id = :appointment AND a.patient_id = :patient AND a.status = 'no_show' AND pt.status = 'active'
            AND NOT EXISTS (
              SELECT 1 FROM crm_appointments b
               WHERE b.patient_id = pt.id AND b.date >= :today
                 AND b.status IN (SELECT value FROM json_each(:live)))`,
      )
      .get({ appointment: run.audience_ref.slice(REF.length), patient: run.subject_id, today: practiceDate(now), live: json(LIVE_STATUSES) });
    return row !== undefined;
  },

  goalMet: (db, run) => bookedSince(db, run),
};
