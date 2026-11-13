// The lead_not_booked audience (spec §6.5 "Seeded workflows", FD-61): a new person who wrote in by text or email and has
// not booked. Its subject is the conversation, not a patient: the person is not in the mirror yet, so the follow-up goes
// on the thread itself. "Wrote in" is a real instant (the patient's message in the last `within_days` × 24 h), not a
// practice date. FD-73 widens it to lead-form and ad conversations: a `lead_received` event in the window counts as
// writing in, and the anchor is the earlier of the first such event and the first inbound.

import { z } from 'zod';
import type { Db } from '../../db/core.js';
import type { AudienceDef, AudienceMember } from '../types.js';

/** The audience is read at most this wide; the engine enrols 200 a tick anyway (types.ts `members`). */
const MEMBERS_MAX = 5000;
const DAY_MS = 86_400_000;
const REF = 'conv:';
/** strftime puts every stored timestamp in one form, so "…:00Z" and "…:00.000Z" compare as the instants they are. */
const AT = "strftime('%Y-%m-%dT%H:%M:%fZ', %s)";
const at = (column: string): string => AT.replace('%s', column);

const paramsSchema = z.strictObject({
  within_days: z.number().int().min(1).max(30).default(14),
});

interface MemberRow {
  id: number;
  first_inbound: string | null;
  first_lead: string | null;
}

/** The earlier of the first inbound and the first lead_received, as an instant; one of them is there (the query). */
function anchorOf(r: MemberRow): string {
  const times = [r.first_inbound, r.first_lead].filter((x): x is string => x !== null);
  return times.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
}

export const leadNotBooked: AudienceDef = {
  key: 'lead_not_booked',
  kind: 'speed_to_lead',
  label: 'New lead, not booked',
  description: 'New people who wrote in by text or email and have not booked a visit.',
  subject: 'conversation',
  anchor: 'instant',
  goal: 'booked',
  reply_scenario: 'new_patient_intake',
  params: [{ name: 'within_days', label: 'Wrote in within', type: 'int', min: 1, max: 30, unit: 'days', default: 14 }],
  parse: (raw) => paramsSchema.parse(raw),

  members(db: Db, params, now): AudienceMember[] {
    const p = paramsSchema.parse(params);
    const since = new Date(now.getTime() - p.within_days * DAY_MS).toISOString();
    const rows = db
      .prepare(
        `SELECT c.id,
                (SELECT MIN(m.created_at) FROM conversation_messages m
                  WHERE m.conversation_id = c.id AND m.direction = 'in' AND m.author_kind = 'patient') AS first_inbound,
                (SELECT MIN(${at('e.at')}) FROM conversation_events e
                  WHERE e.conversation_id = c.id AND e.type = 'lead_received') AS first_lead
           FROM conversations c
          WHERE c.kind = 'patient' AND c.channel IN ('sms', 'email')
            AND c.patient_id IS NULL AND c.identity = 'unknown' AND c.status != 'resolved'
            AND (EXISTS (
                   SELECT 1 FROM conversation_messages m
                    WHERE m.conversation_id = c.id AND m.direction = 'in' AND m.author_kind = 'patient'
                      AND ${at('m.created_at')} >= ${at(':since')})
                 OR EXISTS (
                   SELECT 1 FROM conversation_events e
                    WHERE e.conversation_id = c.id AND e.type = 'lead_received' AND ${at('e.at')} >= ${at(':since')}))
            AND NOT EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id = c.id AND e.type = 'visit_booked')
          ORDER BY c.id LIMIT :limit`,
      )
      .all({ since, limit: MEMBERS_MAX }) as MemberRow[];
    return rows.map((r) => ({
      subject_id: String(r.id),
      patient_id: null,
      conversation_id: r.id,
      audience_ref: `${REF}${r.id}`,
      anchor: anchorOf(r),
      rank: 0,
      // Nobody is named yet: "Hi {first_name}," fills as "Hi," (lib/template.ts).
      first_name: null,
      language: null,
    }));
  },

  stillMatches(db, _params, run) {
    // Not resolved and not booked. A link made after enrolment (register_new_patient) keeps the run.
    const row = db
      .prepare(
        `SELECT 1 FROM conversations c
          WHERE c.id = :id AND c.status != 'resolved'
            AND NOT EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id = c.id AND e.type = 'visit_booked')`,
      )
      .get({ id: run.conversation_id });
    return row !== undefined;
  },

  goalMet(db, run) {
    const row = db
      .prepare(
        `SELECT e.at, json_extract(e.detail, '$.appointment_id') AS appointment_id FROM conversation_events e
          WHERE e.conversation_id = :id AND e.type = 'visit_booked' AND ${at('e.at')} >= ${at(':created')}
          ORDER BY e.id LIMIT 1`,
      )
      .get({ id: run.conversation_id, created: run.created_at }) as { at: string; appointment_id: string | null } | undefined;
    return row ? { ref: row.appointment_id ?? '', at: row.at } : null;
  },
};
