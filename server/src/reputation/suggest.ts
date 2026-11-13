// Who might this be? (FD-70, spec §6.9): only when a staff member asks, a guess from the reviewer's display name and the
// mirror's recent completed visits. Nothing is computed ahead and nothing is stored but the audit's count. The private
// follow-up is the one place a review is linked to a patient, and only to the staff member's pick; the app sends nothing.

import { foldText } from '../assistant/guardrails/fold.js';
import { greetNameOf } from '../assistant/guardrails/public.js';
import { recordAudit } from '../audit/index.js';
import { PRACTICE_TIME_ZONE, type PatientSuggestion } from '../contracts.js';
import { addNote, openOperationsItem, updateConversation } from '../conversations/core.js';
import { listTeams } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import type { Actor } from '../exceptions/types.js';
import { nowIso } from '../lib/clock.js';
import { addDays, localParts, type LocalDate } from '../lib/time.js';
import { REVIEW_PLATFORM_NAMES } from '../integrations/contracts/reviews.js';
import { ReviewError, reviewAuditActor } from './post.js';
import { getReviewRow } from './store.js';

const VISIT_WINDOW_DAYS = 90;
const ADULT_YEARS = 18;
const MAX_SUGGESTIONS = 3;
export const FOLLOW_UP_NOTE = "Reach out by phone or from the patient's thread. Never discuss this review publicly.";

/** The display name's trailing initial ("Jen R." or "Jen R"), folded; null when it does not end in one letter. */
function initialOf(author: string): string | null {
  const words = author.trim().split(/\s+/);
  if (words.length < 2) return null;
  const last = (words[words.length - 1] as string).replace(/\.$/, '');
  return /^\p{L}$/u.test(last) ? foldText(last) : null;
}

/** 18 or older on `date`: born on or before the same month and day 18 years earlier. */
const adultOn = (dob: string, date: LocalDate): boolean => dob <= `${String(Number(date.slice(0, 4)) - ADULT_YEARS).padStart(4, '0')}${date.slice(4)}`;

/**
 * At most 3 patients of the mirror who might have written the review: the folded first name equals the display name's,
 * the last name starts with its initial (when it ends in one), a completed visit in the 90 days up to the review's
 * practice date, and 18 or older on that date. Nearest visit first, then patient id. No greet name, no suggestions.
 */
export function suggestPatients(db: Db, reviewId: number): PatientSuggestion[] {
  const row = getReviewRow(db, reviewId);
  if (!row) throw new ReviewError('not_found', 404);
  const greet = greetNameOf(row.author);
  if (greet === null) return [];
  const first = foldText(greet);
  const initial = initialOf(row.author);
  const day = localParts(new Date(row.posted_at), PRACTICE_TIME_ZONE).date;
  const visits = db
    .prepare(
      `SELECT p.id, p.first_name, p.last_name, p.date_of_birth, MAX(a.date) AS last_visit
       FROM crm_appointments a JOIN crm_patients p ON p.id = a.patient_id
       WHERE a.status = 'completed' AND a.date >= ? AND a.date <= ?
       GROUP BY p.id`,
    )
    .all(addDays(day, -VISIT_WINDOW_DAYS), day) as { id: string; first_name: string; last_name: string; date_of_birth: string; last_visit: LocalDate }[];
  return visits
    .filter((p) => foldText(p.first_name) === first && (initial === null || foldText(p.last_name).startsWith(initial)) && adultOn(p.date_of_birth, day))
    .sort((a, b) => b.last_visit.localeCompare(a.last_visit) || a.id.localeCompare(b.id))
    .slice(0, MAX_SUGGESTIONS)
    .map((p) => ({ patient_id: p.id, name: `${p.first_name} ${p.last_name}`, last_visit: p.last_visit }));
}

/** A staff member's click on Who might this be?: the suggestions, audited with their count only. */
export function askForSuggestions(db: Db, reviewId: number, actor: Actor): PatientSuggestion[] {
  const suggestions = suggestPatients(db, reviewId);
  recordAudit(db, { actor: reviewAuditActor(actor), action: 'review.suggest', target: { kind: 'review', id: reviewId }, detail: { review: reviewId, count: suggestions.length } });
  return suggestions;
}

/**
 * Opens the review's private follow-up (one open item per review), linked to the staff member's pick when there is one.
 * The pick is the only writer of `review_links`. Throws ReviewError not_found, or unknown_patient (400) for an id the
 * mirror does not hold.
 */
export function openFollowUp(db: Db, reviewId: number, patientId: string | null, actor: Actor & { kind: 'staff' }): number {
  const row = getReviewRow(db, reviewId);
  if (!row) throw new ReviewError('not_found', 404);
  if (patientId !== null && db.prepare('SELECT 1 FROM crm_patients WHERE id = ?').get(patientId) === undefined) throw new ReviewError('unknown_patient', 400);
  const team = listTeams(db).some((t) => t.key === 'front_office') ? 'front_office' : null;
  return db
    .transaction(() => {
      const { conversation, created } = openOperationsItem(
        db,
        {
          ops_type: 'review_followup',
          ops_ref: `review_followup:${row.id}`,
          title: `Private follow-up · ${row.rating}★ ${REVIEW_PLATFORM_NAMES[row.platform]} review`,
          payload: { review_id: row.id },
          priority: 'high',
          team_key: team,
        },
        actor,
      );
      if (created) {
        addNote(db, conversation.id, FOLLOW_UP_NOTE, actor);
        recordAudit(db, { actor: reviewAuditActor(actor), action: 'review.follow_up', target: { kind: 'review', id: row.id }, detail: { review: row.id, conversation: conversation.id } });
      }
      if (patientId !== null) {
        updateConversation(db, conversation.id, { patient_id: patientId }, actor);
        db.prepare(
          `INSERT INTO review_links (review_id, patient_id, linked_by, linked_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (review_id) DO UPDATE SET patient_id = excluded.patient_id, linked_by = excluded.linked_by, linked_at = excluded.linked_at`,
        ).run(row.id, patientId, actor.id, nowIso());
        recordAudit(db, { actor: reviewAuditActor(actor), action: 'review.link', target: { kind: 'review', id: row.id }, detail: { review: row.id, patient: patientId } });
      }
      return conversation.id;
    })
    .immediate();
}
