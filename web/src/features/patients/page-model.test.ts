import type { Channel, CrmPlanRow, PatientRecord, VisitItem } from '@contracts';
import { describe, expect, it } from 'vitest';
import { CHANNEL_LABELS } from '../../lib/format';
import { ageOn, balanceBars, insuranceLine, openTotal, planRows, preferenceText, visitRow } from './page-model';

const TODAY = '2026-11-10';

const visit = (over: Partial<VisitItem> = {}): VisitItem => ({
  id: 'a-1',
  date: '2026-11-12',
  start: '09:30',
  provider_name: 'Dr. Test Provider',
  type: 'prophy',
  procedures: ['D1110', 'D0120'],
  status: 'scheduled',
  ...over,
});

const plan = (items: CrmPlanRow['items']): CrmPlanRow => ({ id: 'pl-1', patient_id: 'p-1', created_on: '2026-10-01', status: 'open', items, synced_at: '2026-11-10T15:00:00.000Z' });
const item = (over: Partial<CrmPlanRow['items'][number]>): CrmPlanRow['items'][number] => ({
  id: 'i-1',
  cdt_code: 'D2740',
  description: 'Crown, porcelain',
  tooth: '14',
  priority: 'A',
  fee_cents: 120000,
  status: 'proposed',
  ...over,
});

describe('a visit row', () => {
  it('a visit row reads date, time, provider, type, procedures and status', () => {
    expect(visitRow(visit(), TODAY)).toEqual({
      date: 'Nov 12',
      time: '9:30 AM',
      provider: 'Dr. Test Provider',
      type: 'Cleaning',
      procedures: 'D1110, D0120',
      status: { text: 'Scheduled', tone: 'accent' },
    });
    // The year shows in another year; the afternoon reads PM; noon and midnight hold their own hours.
    expect(visitRow(visit({ date: '2025-04-18', start: '13:05' }), TODAY)).toMatchObject({ date: 'Apr 18, 2025', time: '1:05 PM' });
    expect(visitRow(visit({ start: '12:00' }), TODAY).time).toBe('12:00 PM');
    expect(visitRow(visit({ start: '00:15' }), TODAY).time).toBe('12:15 AM');
    // No procedures yet (a booked visit) reads as a dash, not an empty cell.
    expect(visitRow(visit({ procedures: [] }), TODAY).procedures).toBe('—');

    const statuses: Record<VisitItem['status'], { text: string; tone: string }> = {
      scheduled: { text: 'Scheduled', tone: 'accent' },
      confirmed: { text: 'Confirmed', tone: 'success' },
      completed: { text: 'Completed', tone: 'muted' },
      cancelled: { text: 'Cancelled', tone: 'muted' },
      no_show: { text: 'No-show', tone: 'danger' },
    };
    for (const [status, want] of Object.entries(statuses)) {
      expect(visitRow(visit({ status: status as VisitItem['status'] }), TODAY).status, status).toEqual(want);
    }
  });
});

describe('treatment plans', () => {
  it('plan items read their priority and fee, proposed reads Not scheduled, and the open total skips completed and declined items', () => {
    const p = plan([
      item({ id: 'i-1', fee_cents: 120000, status: 'proposed' }),
      item({ id: 'i-2', cdt_code: 'D0330', description: 'Panoramic image', tooth: null, priority: 'C', fee_cents: 9000, status: 'scheduled' }),
      item({ id: 'i-3', cdt_code: 'D1110', description: 'Prophylaxis', priority: 'B', fee_cents: 11000, status: 'completed' }),
      item({ id: 'i-4', cdt_code: 'D4341', description: 'Scaling', priority: 'B', fee_cents: 25000, status: 'declined' }),
    ]);
    expect(planRows(p)).toEqual([
      { code: 'D2740', description: 'Crown, porcelain', tooth: '14', priority: 'A', fee: '$1,200.00', status: 'Not scheduled' },
      { code: 'D0330', description: 'Panoramic image', tooth: '—', priority: 'C', fee: '$90.00', status: 'Scheduled' },
      { code: 'D1110', description: 'Prophylaxis', tooth: '14', priority: 'B', fee: '$110.00', status: 'Completed' },
      { code: 'D4341', description: 'Scaling', tooth: '14', priority: 'B', fee: '$250.00', status: 'Declined' },
    ]);
    // Proposed and scheduled are still open; completed and declined are not.
    expect(openTotal(p)).toBe(129000);
    expect(openTotal(plan([]))).toBe(0);
    expect(openTotal(plan([item({ status: 'completed' }), item({ status: 'declined' })]))).toBe(0);
  });
});

describe('balance aging', () => {
  const balance = (over: Partial<NonNullable<PatientRecord['practice']['balance']>>): PatientRecord['practice']['balance'] => ({
    total_cents: 100000,
    d0_30: 50000,
    d31_60: 25000,
    d61_90: 25000,
    d90_plus: 0,
    ...over,
  });

  it('balance bars give each bucket its share and nothing for a zero or missing balance', () => {
    expect(balanceBars(balance({}))).toEqual([
      { label: '0–30 days', cents: 50000, share: 0.5 },
      { label: '31–60 days', cents: 25000, share: 0.25 },
      { label: '61–90 days', cents: 25000, share: 0.25 },
      { label: '90+ days', cents: 0, share: 0 },
    ]);
    expect(balanceBars(null)).toEqual([]);
    expect(balanceBars(balance({ total_cents: 0, d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 }))).toEqual([]);
    // A bucket can never claim more than the whole bar.
    for (const bar of balanceBars(balance({ total_cents: 1000, d90_plus: 5000 }))) expect(bar.share).toBeLessThanOrEqual(1);
  });
});

describe('the header card', () => {
  it('age counts whole years, insurance shows the last four of the member id, and preferences read channel and language', () => {
    expect(ageOn('1990-11-10', '2026-11-10')).toBe(36);
    // The day before the birthday is still the younger age; a leap-day birthday counts from 1 March in other years.
    expect(ageOn('1990-11-11', '2026-11-10')).toBe(35);
    expect(ageOn('2000-02-29', '2026-02-28')).toBe(25);
    expect(ageOn('2000-02-29', '2026-03-01')).toBe(26);

    expect(insuranceLine({ carrier: 'Test Carrier', plan_type: 'ppo', member_id_last4: '1234' })).toBe('Test Carrier PPO · member ID ending 1234');
    expect(insuranceLine({ carrier: 'AHCCCS', plan_type: 'ahcccs', member_id_last4: '0042' })).toBe('AHCCCS AHCCCS · member ID ending 0042');
    expect(insuranceLine(null)).toBe('Self-pay');

    expect(preferenceText({ preferred_channel: 'sms', preferred_language: 'en' })).toBe('SMS · English');
    expect(preferenceText({ preferred_channel: 'phone', preferred_language: 'es' })).toBe('Phone call · Spanish');
  });
});

describe('channel labels', () => {
  it('every channel has a label', () => {
    // Typed as a Record<Channel, string>, so a new channel fails the typecheck until it is labelled.
    const labels: Record<Channel, string> = CHANNEL_LABELS;
    expect(labels).toEqual({ sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email', webchat: 'Web chat', voice: 'Call', social: 'Social', form: 'Form' });
  });
});
