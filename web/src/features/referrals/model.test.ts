import type { ReferralState, ReferralView } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { SPECIALTY_OPTIONS, referralRow, reasonProblem, specialtyName, startBody, startHint, stateChip } from './model';

// A demo jump: the browser says Mon Nov 9, 10:00 in Phoenix; the server is on Wed Nov 11, 10:00.
const serverTwoDaysAhead = (): void => {
  const browser = Date.parse('2026-11-09T17:00:00.000Z');
  vi.useFakeTimers();
  vi.setSystemTime(browser);
  noteServerTime('2026-11-11T17:00:00.000Z', browser);
};
afterEach(() => {
  vi.useRealTimers();
  resetServerTime();
});

const TODAY = '2026-11-10';
const NOW = new Date('2026-11-10T17:00:00.000Z');
const view = (over: Partial<ReferralView> = {}): ReferralView => ({
  ref: 'ref:0123456789ab', conversation_id: 7, specialty: 'endodontics', urgency: 'routine', state: 'draft', specialist: null,
  sent_at: null, appointment_date: null, updated_at: '2026-11-10T16:00:00.000Z', ...over,
});

describe('the referrals model', () => {
  it('state chips and lines; specialist hint text', () => {
    const chip = (state: ReferralState, appointment_date: string | null = null) => stateChip({ state, appointment_date }, TODAY);
    expect(chip('draft')).toEqual({ text: 'Draft', tone: 'muted' });
    expect(chip('submitting')).toEqual({ text: 'Sending', tone: 'muted' });
    expect(chip('sent')).toEqual({ text: 'Sent', tone: 'navy' });
    expect(chip('received')).toEqual({ text: 'Received', tone: 'navy' });
    expect(chip('scheduled', '2026-11-20')).toEqual({ text: 'Scheduled Nov 20', tone: 'green' });
    expect(chip('scheduled', '2027-01-04')).toEqual({ text: 'Scheduled Jan 4, 2027', tone: 'green' });
    expect(chip('scheduled')).toEqual({ text: 'Scheduled', tone: 'green' });
    expect(chip('completed')).toEqual({ text: 'Completed', tone: 'green' });
    expect(chip('declined')).toEqual({ text: 'Declined', tone: 'red' });
    expect(chip('cancelled')).toEqual({ text: 'Cancelled', tone: 'muted' });
    expect(chip('unknown')).toEqual({ text: 'Not confirmed', tone: 'orange' });
    // A date on a state that is not scheduled is not shown.
    expect(chip('sent', '2026-11-20').text).toBe('Sent');

    // A draft says what is missing; a sent one says who has it and when; an item opens in the inbox.
    expect(referralRow(view(), TODAY, NOW)).toEqual({ title: 'Endodontics', line: 'No specialist chosen yet', urgent: false, chip: { text: 'Draft', tone: 'muted' }, href: '/inbox/7' });
    const sent = referralRow(view({ state: 'sent', urgency: 'urgent', specialist: { id: 's1', name: 'Dr. Testwell', practice: 'Testwell Endo' }, sent_at: '2026-11-10T16:30:00.000Z' }), TODAY, NOW);
    expect(sent).toMatchObject({ title: 'Endodontics', line: 'Dr. Testwell, Testwell Endo · sent 09:30', urgent: true });
    expect(referralRow(view({ conversation_id: null, state: 'declined' }), TODAY, NOW)).toMatchObject({ line: 'No specialist', href: null });

    expect(specialtyName('oral_surgery')).toBe('Oral surgery');
    expect(SPECIALTY_OPTIONS).toHaveLength(6);
    expect(SPECIALTY_OPTIONS[0]).toEqual({ value: 'endodontics', label: 'Endodontics (root canals)' });
    expect(startHint('routine')).toContain('nothing leaves the practice yet');
    expect(startHint('urgent')).toContain('chased sooner');
  });

  it('the reason is optional, bounded as the server bounds it, and absent from the body when empty', () => {
    expect(reasonProblem('')).toBeNull();
    expect(reasonProblem('   ')).toBeNull();
    expect(reasonProblem('too short')).toMatch(/at least 10/);
    expect(reasonProblem('long enough now')).toBeNull();
    expect(reasonProblem('x'.repeat(1001))).toMatch(/1000/);
    expect(startBody('p1', 'periodontics', 'urgent', '  ')).toEqual({ patient_id: 'p1', specialty: 'periodontics', urgency: 'urgent' });
    expect(startBody('p1', 'periodontics', 'routine', ' gums bleed on probing ')).toEqual({ patient_id: 'p1', specialty: 'periodontics', urgency: 'routine', reason: 'gums bleed on probing' });
  });
});

describe('the server clock in the referral rows', () => {
  it("a sent time reads from the server's day", () => {
    serverTwoDaysAhead();
    // Sent at 09:30 on the server's today: a bare clock, where the browser's Monday would say "Wed 09:30".
    const sent = view({ state: 'sent', sent_at: '2026-11-11T16:30:00.000Z' });
    expect(referralRow(sent, '2026-11-11').line).toBe('No specialist · sent 09:30');
  });
});
