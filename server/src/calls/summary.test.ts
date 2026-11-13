import { describe, expect, it } from 'vitest';
import { callSummary, SUMMARY_MAX, type SummaryInput } from './summary.js';

const ended: SummaryInput = { state: 'ended', direction: 'inbound', outcome: 'answered', after_hours: false, identity: 'unknown', handoff_team: null, handoff_label: null, appointment_id: null, callback: false };
const names = { team: (k: string) => ({ billing: 'Billing', front_office: 'Front office' })[k] ?? null, visit: (id: string) => (id === 'appt_1' ? 'Thu, Nov 12 at 9:00 AM' : null) };

describe('callSummary', () => {
  it("a summary holds only outcome, team, labels and the slot, never a caller's words", () => {
    expect(callSummary({ ...ended, outcome: 'rescheduled', appointment_id: 'appt_1', identity: 'verified' }, names)).toBe('Moved a visit to Thu, Nov 12 at 9:00 AM · Caller verified');
    expect(callSummary({ ...ended, outcome: 'handed_off', handoff_team: 'billing', handoff_label: 'Money', callback: true }, names)).toBe('Handed off to Billing: Money · callback booked');
    expect(callSummary({ ...ended, outcome: 'missed' }, names)).toBe('Missed — nobody answered');
    expect(callSummary({ ...ended, outcome: 'urgent_handoff', handoff_team: 'front_office', after_hours: true, identity: 'unverified' }, names)).toBe(
      'Urgent: handed off to Front office · Caller ID match · After hours',
    );
    expect(callSummary({ ...ended, state: 'in_progress', outcome: null }, names)).toBe('In progress');

    // Fed a call whose every field a caller could have shaped holds marker strings: none comes through.
    const MARK = 'ZZMARK';
    const nasty = { team: () => null, visit: () => null };
    const out = callSummary({ ...ended, outcome: 'handed_off', handoff_team: `${MARK}team`, handoff_label: null, appointment_id: `${MARK}appt` }, nasty);
    expect(out).not.toContain(MARK);
    expect(out.length).toBeLessThanOrEqual(SUMMARY_MAX);
    const long = callSummary({ ...ended, outcome: 'handed_off', handoff_team: 'billing', handoff_label: 'x'.repeat(400) }, names);
    expect(long.length).toBeLessThanOrEqual(SUMMARY_MAX);
  });
});
