// The Acceptance panel's numbers and words (FD-49), pure: the funnel bars with their shares and conversions, the reason
// chips, and what recording a reason needs. Dates are the practice's (PRACTICE_TIME_ZONE), never the browser's.

import { serverNow } from '../../../lib/clock';
import { PRACTICE_TIME_ZONE, TREATMENT_REASONS, type RecordedTreatmentReason, type TreatmentFunnel, type TreatmentOpenItem } from '@contracts';
import { percent } from '../model';

export type DaysFilter = '30' | '90' | '180';
export type PriorityFilter = 'all' | 'A' | 'B' | 'C';

export const DAYS_OPTIONS: { value: DaysFilter; label: string }[] = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
];
export const PRIORITY_OPTIONS: { value: PriorityFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'A', label: 'A' },
  { value: 'B', label: 'B' },
  { value: 'C', label: 'C' },
];

const STAGES: { key: TreatmentFunnel['stages'][number]['key']; label: string }[] = [
  { key: 'presented', label: 'Presented' },
  { key: 'contacted', label: 'Contacted' },
  { key: 'replied', label: 'Replied' },
  { key: 'reason', label: 'Gave a reason' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'completed', label: 'Completed' },
];

export interface FunnelBar {
  key: string;
  label: string;
  count: number;
  /** "61 · 38%": the count and its share of presented, in mono */
  value: string;
  /** 0 to 1, the bar's width: the share of presented, held to the track */
  share: number;
  /** "63% of Presented": the step down from the bar above; null on the first */
  conversion: string | null;
  /** presented to scheduled is the acceptance */
  accent: boolean;
}

/** The six bars. A stage the server did not send reads as zero; nothing divides by zero. */
export function funnelBars(f: TreatmentFunnel): FunnelBar[] {
  const count = (key: string): number => f.stages.find((s) => s.key === key)?.count ?? 0;
  const presented = count('presented');
  return STAGES.map((s, i) => {
    const n = count(s.key);
    const above = STAGES[i - 1];
    return {
      key: s.key,
      label: s.label,
      count: n,
      value: `${n} · ${percent(n, presented)}`,
      share: presented > 0 ? Math.min(1, n / presented) : 0,
      conversion: above ? `${percent(n, count(above.key))} of ${above.label}` : null,
      accent: s.key === 'scheduled',
    };
  });
}

/** The headline under the bars: presented to scheduled. */
export function acceptanceLine(f: TreatmentFunnel): string {
  const presented = f.stages.find((s) => s.key === 'presented')?.count ?? 0;
  const scheduled = f.stages.find((s) => s.key === 'scheduled')?.count ?? 0;
  if (!(presented > 0)) return 'Acceptance —: no plans presented in this window';
  return `Acceptance ${percent(scheduled, presented)}: ${scheduled} of ${presented} presented ${presented === 1 ? 'plan is' : 'plans are'} scheduled`;
}

/** "Cost 12": the reasons given, in the contract's order. A count of zero or a key this build does not know is left out. */
export function reasonChips(f: TreatmentFunnel): { key: string; label: string; count: number; text: string }[] {
  return TREATMENT_REASONS.flatMap((r) => {
    const count = f.reasons[r.key] ?? 0;
    return count > 0 ? [{ key: r.key, label: r.label, count, text: `${r.label} ${count}` }] : [];
  });
}

// ───────────── recording a reason ─────────────

/** Every reason a person can record, in the contract's order; `no_response` is derived, never recorded. */
export const REASON_OPTIONS: { value: RecordedTreatmentReason; label: string }[] = TREATMENT_REASONS.flatMap((r) => (r.key === 'no_response' ? [] : [{ value: r.key, label: r.label }]));

const DAY_MS = 86_400_000;
const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Today's date at the practice. */
export const practiceDay = (now: Date): string => now.toLocaleDateString('en-CA', { timeZone: PRACTICE_TIME_ZONE });

const definition = (reason: string) => TREATMENT_REASONS.find((r) => r.key === reason);
/** Family and waiting take the date the patient gave; no other reason does. */
export const needsDate = (reason: string): boolean => definition(reason)?.needs_date === true;

/** The dates the server accepts for a reason: tomorrow to 90 or 365 days ahead; null for a reason that takes none. */
export function dateBounds(reason: string, now: Date = serverNow()): { min: string; max: string } | null {
  const def = definition(reason);
  if (!def?.needs_date || def.max_days === null) return null;
  const today = practiceDay(now);
  return { min: addDays(today, 1), max: addDays(today, def.max_days) };
}

/** What is wrong with the date for this reason, in words; null when it is fine or the reason takes none. */
export function dateProblem(reason: string, date: string, now: Date = serverNow()): string | null {
  const def = definition(reason);
  const bounds = dateBounds(reason, now);
  if (!def || !bounds) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || addDays(date, 0) !== date) return 'Pick the date to follow up on.';
  if (date < bounds.min) return 'Pick a date after today.';
  if (date > bounds.max) return `Pick a date up to ${def.max_days} days ahead.`;
  return null;
}

/** The request for Save; null while no recordable reason is chosen. The date goes only with a reason that takes one. */
export function saveBody(item: TreatmentOpenItem, reason: string, date: string): { patient_id: string; plan_id: string; reason: RecordedTreatmentReason; follow_up_on?: string } | null {
  const option = REASON_OPTIONS.find((o) => o.value === reason);
  if (!option) return null;
  return { patient_id: item.patient_id, plan_id: item.plan_id, reason: option.value, ...(needsDate(reason) ? { follow_up_on: date } : {}) };
}

// ───────────── one waiting row's state ─────────────

export type SaveBody = NonNullable<ReturnType<typeof saveBody>>;

/** What a waiting row holds between renders: the reason chosen, the date typed, and the problem a save attempt found. */
export interface RowState {
  reason: string;
  date: string;
  problem: string | null;
}
export const NEW_ROW: RowState = { reason: '', date: '', problem: null };

export type RowAction = { type: 'reason'; reason: string } | { type: 'date'; date: string } | { type: 'problem'; problem: string | null };

export function rowReducer(state: RowState, action: RowAction): RowState {
  switch (action.type) {
    // A date that the new reason does not take goes with the old reason; a problem was about the old choice.
    case 'reason':
      return { reason: action.reason, date: needsDate(action.reason) ? state.date : '', problem: null };
    case 'date':
      return { ...state, date: action.date };
    case 'problem':
      return { ...state, problem: action.problem };
  }
}

/** A save attempt: the body to post, or the problem to show (null while no reason is chosen). Never both. */
export function attemptSave(state: RowState, item: TreatmentOpenItem, now: Date = serverNow()): { body: SaveBody | null; problem: string | null } {
  const problem = dateProblem(state.reason, state.date, now);
  const body = saveBody(item, state.reason, state.date);
  return problem === null && body !== null ? { body, problem: null } : { body: null, problem };
}

/** What the row shows for its state: the date field and its hint for a reason that takes a date, and whether Save is on. */
export function rowView(state: RowState, now: Date = serverNow()): { showDate: boolean; hint: string | undefined; problem: string | null; canSave: boolean } {
  const bounds = dateBounds(state.reason, now);
  return { showDate: needsDate(state.reason), hint: bounds ? `${bounds.min} to ${bounds.max}` : undefined, problem: state.problem, canSave: state.reason !== '' };
}

/** "Waiting on a reason": the rows nobody has given a reason for yet. */
export const waitingRows = (items: TreatmentOpenItem[]): TreatmentOpenItem[] => items.filter((i) => i.reason === null);
