// What the referrals section and its dialog decide, pure (FD-56). Every value returned is text for React to escape.

import { serverNow } from '../../lib/clock';
import type { ReferralState, ReferralUrgency, ReferralView, Specialty } from '@contracts';
import { SPECIALTY_LABELS } from '@contracts';
import { shortDate, shortTime, type Tone } from '../../lib/format';

/** "Endodontics (root canals)" is the select's wording; a row says "Endodontics". */
export const specialtyName = (s: Specialty): string => SPECIALTY_LABELS[s].replace(/ \(.*\)$/, '');

export const SPECIALTY_OPTIONS: { value: Specialty; label: string }[] = (Object.keys(SPECIALTY_LABELS) as Specialty[]).map((value) => ({ value, label: SPECIALTY_LABELS[value] }));

export const URGENCY_OPTIONS: { value: ReferralUrgency; label: string }[] = [
  { value: 'routine', label: 'Routine' },
  { value: 'urgent', label: 'Urgent' },
];

/** The reason's bounds, as the server's: shorter than this it says nothing, longer than this it is refused. */
export const REASON_MIN = 10;
export const REASON_MAX = 1000;

export interface Chip {
  text: string;
  tone: Tone;
}

// A Record, so a new state fails the typecheck here until it reads.
const STATE_CHIPS: Record<ReferralState, Chip> = {
  draft: { text: 'Draft', tone: 'muted' },
  submitting: { text: 'Sending', tone: 'muted' },
  sent: { text: 'Sent', tone: 'navy' },
  received: { text: 'Received', tone: 'navy' },
  scheduled: { text: 'Scheduled', tone: 'green' },
  completed: { text: 'Completed', tone: 'green' },
  declined: { text: 'Declined', tone: 'red' },
  cancelled: { text: 'Cancelled', tone: 'muted' },
  // The send's answer was lost: the specialist may or may not have it. Warning, so nobody sends it twice unseen.
  unknown: { text: 'Not confirmed', tone: 'orange' },
};

/** A referral's state chip. A scheduled one carries its date ("Scheduled Nov 20"; the year only when it is another). */
export function stateChip(r: Pick<ReferralView, 'state' | 'appointment_date'>, today: string): Chip {
  const chip = STATE_CHIPS[r.state];
  return r.state === 'scheduled' && r.appointment_date ? { ...chip, text: `${chip.text} ${shortDate(r.appointment_date, today)}` } : chip;
}

export interface ReferralRow {
  title: string;
  /** who it goes to, or the next thing to do */
  line: string;
  urgent: boolean;
  chip: Chip;
  href: string | null;
}

/** One row of the section: the specialty, who has it, when it was sent, and the item to work it in. */
export function referralRow(r: ReferralView, today: string, now: Date = serverNow()): ReferralRow {
  const who = r.specialist ? `${r.specialist.name}, ${r.specialist.practice}` : r.state === 'draft' ? 'No specialist chosen yet' : 'No specialist';
  const sent = r.sent_at ? ` · sent ${shortTime(r.sent_at, now)}` : '';
  return {
    title: specialtyName(r.specialty),
    line: `${who}${sent}`,
    urgent: r.urgency === 'urgent',
    chip: stateChip(r, today),
    href: r.conversation_id === null ? null : `/inbox/${r.conversation_id}`,
  };
}

/** The line under the dialog's urgency: what starting does, which is not sending. */
export function startHint(urgency: ReferralUrgency): string {
  return urgency === 'urgent'
    ? 'Starts an urgent draft and opens its item. Pick a specialist and send from there; nothing leaves the practice yet. An urgent referral is chased sooner.'
    : 'Starts a draft and opens its item. Pick a specialist and send from there; nothing leaves the practice yet.';
}

/** What is wrong with the reason, or null: it is optional, and a short one is refused by the server. */
export function reasonProblem(reason: string): string | null {
  const n = reason.trim().length;
  if (n === 0) return null;
  if (n < REASON_MIN) return `Say a little more (at least ${REASON_MIN} characters), or leave it empty.`;
  return n > REASON_MAX ? `Keep it to ${REASON_MAX} characters.` : null;
}

/** The body of the start request: no `reason` key when it is empty. */
export function startBody(patientId: string, specialty: Specialty, urgency: ReferralUrgency, reason: string): { patient_id: string; specialty: Specialty; urgency: ReferralUrgency; reason?: string } {
  const text = reason.trim();
  return { patient_id: patientId, specialty, urgency, ...(text ? { reason: text } : {}) };
}
