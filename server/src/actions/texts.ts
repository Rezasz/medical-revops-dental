// Fixed texts of the action catalog: one English hint per error code, telling the model what to do next, and the
// sentences the spec fixes word for word (§11 "Identity"). No text here carries a patient's detail.

import type { ActionErrorCode, ActionResult } from '../contracts.js';
import { fillTemplate } from '../lib/template.js';

export const HINTS: Record<ActionErrorCode, string> = {
  not_allowed: 'This action is not available in this conversation. Do not try it again; answer without it, or hand off to the front office.',
  identity_required:
    "This needs a verified patient. On a text or call from a number we do not know, offer to register them as a new patient; on email, chat, social or a form, ask for the phone number on file and use text_number_on_file.",
  needs_dob: "Ask for the patient's first name or last name and their date of birth, then call verify_identity before trying again.",
  locked: 'Identity checks are locked for today. Do not ask again; say a team member will follow up, and hand off to the front office.',
  not_found: 'Nothing matched. Do not guess or mention any other record; offer to hand off to the front office.',
  invalid: 'The input was not valid. Correct the named fields and try once more.',
  conflict: 'That time was just taken. Apologise and offer new times with find_slots.',
  expired: 'That option is no longer available. Offer new times with find_slots.',
  unavailable: 'The practice system is not answering. Do not promise anything; say a team member will follow up, and hand off to the front office.',
  existing_record: 'Say a team member will follow up, and hand off to the front office. Never say they are already a patient.',
};

/**
 * A free time Dentrix would not book for this patient (PM consult 48): its write said conflict and a fresh re-read
 * still has the time free, so the refusal is about the patient. Answered as not_allowed with this hint, never conflict.
 */
export const NOT_BOOKABLE =
  'The practice system would not book this for this patient. Do not offer or book other times, do not say why, and never say a time was taken. Say a team member will follow up to help them book. The front office is told automatically, so do not hand off.';

/**
 * FD-162: a booking write to a slot that is not in the open offer the patient read, or any after one failed in the turn.
 * Answered as expired with this hint, so the model offers again and the patient chooses.
 */
export const NOT_OFFERED =
  'That time is not one the patient was offered and has read, or a booking already failed in this turn. Do not book or move a visit again in this turn. Offer times with find_slots, list them by their labels, and let the patient choose. Never say a time was taken.';

export const TEXT_ON_FILE = "This is {practice}'s virtual assistant. You asked about your visit — reply to this text and we'll help.";
export const TEXT_ON_FILE_SAY = "If that number is in our records, we've just texted it — reply there.";

export function textOnFile(practice: string): string {
  return fillTemplate(TEXT_ON_FILE, { practice });
}

/** The private note a cancel leaves for staff when the patient gave a reason (never written to Dentrix's booking note). */
export function cancelReasonNote(reason: string): string {
  return `Cancellation reason from the patient: ${reason}`;
}

export function notOffered(): ActionResult<never> {
  return { ok: false, error: 'expired', hint: NOT_OFFERED };
}

export function fail(error: ActionErrorCode): ActionResult<never> {
  return { ok: false, error, hint: HINTS[error] };
}

/**
 * `invalid` with the names of the fields at fault after its hint. Only names from the action's own schema go in (the
 * caller filters them): never a value, and never a key the model made up.
 */
export function invalid(fields: readonly string[]): ActionResult<never> {
  const named = [...new Set(fields)];
  return { ok: false, error: 'invalid', hint: named.length ? `${HINTS.invalid} Fields: ${named.join(', ')}.` : HINTS.invalid };
}

/**
 * A slot_id that is not one of this conversation's slot tokens: a time's label, garbage, a forged or tampered id, or
 * another conversation's (FD-129). The hint says what to pass; it names no check and quotes nothing of the id.
 */
export function invalidSlotId(): ActionResult<never> {
  const answer = invalid(['slot_id']);
  return answer.ok ? answer : { ...answer, hint: `${answer.hint} Pass slot_id exactly as find_slots returned it.` };
}
