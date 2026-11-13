// A call's one-line summary (FD-64, spec §6.10), built at read time from the record's codes and ids: the outcome, the
// hand-off team's name and the card's or via's label, the booked visit's slot label, "Caller verified" or "Caller ID
// match", "After hours". Never the caller's or the agent's words, a date of birth, a model's text or a note. Pure.

import type { CallOutcome, Identity } from '../contracts.js';
import type { CallState } from '../integrations/contracts/mockVoice.js';

export const SUMMARY_MAX = 200;

export interface SummaryInput {
  state: CallState;
  direction: 'inbound' | 'outbound';
  outcome: CallOutcome | null;
  after_hours: boolean;
  identity: Identity;
  /** the hand-off's team key and the label of its card or via (resolved by the reader: a label is the practice's text) */
  handoff_team: string | null;
  handoff_label: string | null;
  appointment_id: string | null;
  callback: boolean;
}

export function callSummary(c: SummaryInput, names: { team(key: string): string | null; visit(appointmentId: string): string | null }): string {
  const team = c.handoff_team === null ? null : names.team(c.handoff_team);
  const slot = c.appointment_id === null ? null : names.visit(c.appointment_id);
  const parts: string[] = [];
  if (c.state !== 'ended') parts.push('In progress');
  else {
    switch (c.outcome) {
      case 'booked':
        parts.push(slot ? `Booked a visit for ${slot}` : 'Booked a visit');
        break;
      case 'new_patient_booked':
        parts.push(slot ? `Booked a new patient for ${slot}` : 'Booked a new patient');
        break;
      case 'rescheduled':
        parts.push(slot ? `Moved a visit to ${slot}` : 'Moved a visit');
        break;
      case 'urgent_handoff':
        parts.push(team ? `Urgent: handed off to ${team}` : 'Urgent hand-off');
        break;
      case 'handed_off': {
        const to = team ? `Handed off to ${team}` : 'Handed off';
        parts.push(c.handoff_label ? `${to}: ${c.handoff_label}` : to);
        break;
      }
      case 'voicemail':
        parts.push(c.direction === 'outbound' ? 'Left a voicemail' : 'Voicemail');
        break;
      case 'missed':
        parts.push('Missed — nobody answered');
        break;
      case 'no_answer':
        parts.push('No answer');
        break;
      default:
        parts.push('Answered');
    }
  }
  if (c.callback) parts.push('callback booked');
  if (c.identity === 'verified') parts.push('Caller verified');
  else if (c.identity === 'unverified') parts.push('Caller ID match');
  if (c.after_hours) parts.push('After hours');
  const text = parts.join(' · ');
  return text.length <= SUMMARY_MAX ? text : `${text.slice(0, SUMMARY_MAX - 1)}…`;
}
