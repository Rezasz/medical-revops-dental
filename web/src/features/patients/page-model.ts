// The patient page's pure parts: how a visit, a plan item and the balance read. Types come from FD-19's and FD-18's
// contracts through @contracts; nothing here touches the DOM or the network.

import type { CrmPlanRow, PatientRecord, VisitItem } from '@contracts';
import { money, shortDate } from '../../lib/format';
import { APPOINTMENT_TYPE_LABELS, CHANNEL_OPTIONS, LANGUAGE_OPTIONS, PLAN_TYPE_LABELS, type StatusTone } from './model';

type LocalDate = VisitItem['date'];

/** The cell's text when there is nothing to show. */
export const NONE = '—';

// Records, so a new status fails the typecheck here until it reads.
const VISIT_STATUS: Record<VisitItem['status'], { text: string; tone: StatusTone }> = {
  scheduled: { text: 'Scheduled', tone: 'accent' },
  confirmed: { text: 'Confirmed', tone: 'success' },
  completed: { text: 'Completed', tone: 'muted' },
  cancelled: { text: 'Cancelled', tone: 'muted' },
  no_show: { text: 'No-show', tone: 'danger' },
};

type PlanItem = CrmPlanRow['items'][number];

/** `proposed` is the PMS's word for "not on the schedule yet". */
const ITEM_STATUS: Record<PlanItem['status'], string> = {
  proposed: 'Not scheduled',
  scheduled: 'Scheduled',
  completed: 'Completed',
  declined: 'Declined',
};

/** '13:05' → '1:05 PM'; a plain wall-clock time of the practice, so no zone is involved. */
function clockText(t: VisitItem['start']): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return t;
  const hour = Number(m[1]);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${m[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

function capitalised(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function visitRow(
  v: VisitItem,
  today: LocalDate,
): { date: string; time: string; provider: string; type: string; procedures: string; status: { text: string; tone: StatusTone } } {
  return {
    date: shortDate(v.date, today),
    time: clockText(v.start),
    provider: v.provider_name,
    type: capitalised(APPOINTMENT_TYPE_LABELS[v.type]),
    procedures: v.procedures.length > 0 ? v.procedures.join(', ') : NONE,
    status: VISIT_STATUS[v.status],
  };
}

export function planRows(p: CrmPlanRow): { code: string; description: string; tooth: string; priority: 'A' | 'B' | 'C'; fee: string; status: string }[] {
  return p.items.map((i) => ({
    code: i.cdt_code,
    description: i.description,
    tooth: i.tooth ?? NONE,
    priority: i.priority,
    fee: money(i.fee_cents),
    status: ITEM_STATUS[i.status],
  }));
}

/** Cents of the items still to be done: proposed and scheduled, not completed or declined. */
export function openTotal(p: CrmPlanRow): number {
  return p.items.filter((i) => i.status === 'proposed' || i.status === 'scheduled').reduce((sum, i) => sum + i.fee_cents, 0);
}

/** One bar per aging bucket, oldest last; none when nothing is owed. A share is the bucket's part of the total, 0 to 1. */
export function balanceBars(b: PatientRecord['practice']['balance']): { label: string; cents: number; share: number }[] {
  if (!b || b.total_cents <= 0) return [];
  const buckets: [string, number][] = [
    ['0–30 days', b.d0_30],
    ['31–60 days', b.d31_60],
    ['61–90 days', b.d61_90],
    ['90+ days', b.d90_plus],
  ];
  return buckets.map(([label, cents]) => ({ label, cents, share: Math.min(1, Math.max(0, cents / b.total_cents)) }));
}

// ------------------------------------------------------------------------------------------------ the header card

/** Whole years from a birth date to `today`; the birthday counts from its own day (1 March for a 29 February). */
export function ageOn(dob: LocalDate, today: LocalDate): number {
  const [by = 0, bm = 1, bd = 1] = dob.split('-').map(Number);
  const [ty = 0, tm = 1, td = 1] = today.split('-').map(Number);
  const leapDay = bm === 2 && bd === 29;
  // Months and days compared as one number, so 'Nov 11' is after 'Nov 10'.
  const birthday = leapDay && !isLeapYear(ty) ? 3 * 100 + 1 : bm * 100 + bd;
  return ty - by - (tm * 100 + td < birthday ? 1 : 0);
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** 'Test Carrier PPO · member ID ending 1234', or 'Self-pay'. */
export function insuranceLine(i: PatientRecord['patient']['insurance']): string {
  return i ? `${i.carrier} ${PLAN_TYPE_LABELS[i.plan_type]} · member ID ending ${i.member_id_last4}` : 'Self-pay';
}

/** 'SMS · English': how the patient wants to be reached, and in what language. */
export function preferenceText(p: Pick<PatientRecord['patient'], 'preferred_channel' | 'preferred_language'>): string {
  const channel = CHANNEL_OPTIONS.find((o) => o.value === p.preferred_channel)?.label ?? p.preferred_channel;
  const language = LANGUAGE_OPTIONS.find((o) => o.value === p.preferred_language)?.label ?? p.preferred_language;
  return `${channel} · ${language}`;
}
