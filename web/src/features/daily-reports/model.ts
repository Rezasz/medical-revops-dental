// What the huddle card and view decide, pure (FD-51): the tiles, the fifteen lines, the fill-the-open-time rows and the
// words around them, from a report body and the sources' states. Every value is text for React to escape; nothing here is
// HTML. A name is never written here: the body carries it (filled at read) or it reads as "a patient".

import { PRACTICE_TIME_ZONE, type DailyReport, type HuddleBody, type HuddleGap, type ReportSourceState, type VisitRef } from '@contracts';

// ───────── times ─────────

/** 130 reads "2h 10m", 45 "45m", 60 "1h": never "130m". */
export function minutesLabel(n: number): string {
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** "07:30" as "7:30 AM"; "13:00" as "1:00 PM". */
export function clockLabel(t: string): string {
  const h = Number(t.slice(0, 2));
  const m = t.slice(3, 5);
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The same without the minutes on the hour: "1 PM", "1:30 PM". */
export const untilLabel = (t: string): string => clockLabel(t).replace(':00 ', ' ');

const HM = new Intl.DateTimeFormat('en-GB', { timeZone: PRACTICE_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const practiceClock = (iso: string): string => HM.format(new Date(iso));

// ───────── the words ─────────

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const BLOCK_WORDS: Record<HuddleGap['block_kind'], string> = {
  hygiene: 'Hygiene',
  major_production: 'Major production',
  restorative: 'Restorative',
  emergency_reserve: 'Emergency reserve',
  lunch: 'Lunch',
};

/** "Call first: Name (waitlist)" or "(90 days overdue)"; null when nobody is named. */
export function callFirstText(c: HuddleGap['call_first']): string | null {
  if (!c) return null;
  const who = c.name ?? 'a patient';
  return c.why === 'waitlist' ? `Call first: ${who} (waitlist)` : `Call first: ${who} (${plural(c.days_overdue ?? 0, 'day', 'days')} overdue)`;
}

function emergencyText(e: HuddleBody['emergency_block']): string {
  switch (e.state) {
    case 'held':
      return e.until ? `Held until ${untilLabel(e.until)}` : 'Held';
    case 'released':
      return e.until ? `Released at ${untilLabel(e.until)}` : 'Released';
    case 'booked':
      return 'Booked';
    case 'none':
      return 'No emergency block today';
  }
}

// ───────── sources ─────────

const okOf = (sources: readonly ReportSourceState[], id: string): boolean => sources.find((s) => s.id === id)?.ok !== false;
/** The Dentrix calls say so; the others read the app's own data. */
const FAILED_WORDS: Record<string, string> = { book: "Dentrix didn't answer", waitlist: "Dentrix didn't answer", notes: "Dentrix didn't answer" };
const failedWords = (id: string): string => FAILED_WORDS[id] ?? "Couldn't be read";

// ───────── tiles ─────────

export interface Tile {
  id: 'unconfirmed' | 'insurance' | 'balances';
  value: string;
  label: string;
  failed: boolean;
}

export function huddleTiles(b: HuddleBody, sources: readonly ReportSourceState[]): Tile[] {
  return [
    { id: 'unconfirmed', value: String(b.totals.unconfirmed), label: 'Unconfirmed visits', failed: !okOf(sources, 'mirror') },
    { id: 'insurance', value: String(b.totals.insurance_unverified), label: 'Insurance unverified', failed: !okOf(sources, 'eligibility') },
    { id: 'balances', value: String(b.balances), label: 'Open balances', failed: !okOf(sources, 'mirror') },
  ];
}

// ───────── fill the open time ─────────

export interface FillRow {
  time: string;
  who: string;
  call: string | null;
  minutes: string;
  note: string | null;
  patient_id: string | null;
}

const providerWord = (g: HuddleGap): string => `${BLOCK_WORDS[g.block_kind]} · ${g.provider_name ?? 'A provider'}`;

export function fillRows(b: HuddleBody): FillRow[] {
  return b.fill_the_open_time.map((g) => ({
    time: clockLabel(g.start),
    who: providerWord(g),
    call: callFirstText(g.call_first),
    minutes: minutesLabel(g.minutes),
    note: g.block_kind === 'emergency_reserve' ? emergencyText(b.emergency_block) : null,
    patient_id: g.call_first?.patient_id ?? null,
  }));
}

// ───────── the fifteen lines ─────────

export interface LineRow {
  time: string | null;
  text: string;
  patient_id: string | null;
}

export interface Line {
  id: string;
  label: string;
  source: string;
  /** a value that is one sentence or number; null for a list or a failed source */
  text: string | null;
  rows: LineRow[];
  /** how many more than the rows shown (a list is capped before it is stored) */
  more: number;
  /** the words for a source that failed; null when it answered */
  failed: string | null;
}

const visitRows = (v: readonly VisitRef[]): LineRow[] => v.map((x) => ({ time: clockLabel(x.start), text: `${x.patient_name ?? 'A patient'} · ${x.type_label}`, patient_id: x.patient_id }));
const gapRows = (g: readonly HuddleGap[]): LineRow[] =>
  g.map((x) => ({ time: clockLabel(x.start), text: [x.provider_name ?? 'A provider', minutesLabel(x.minutes), callFirstText(x.call_first)].filter((s) => s !== null).join(' · '), patient_id: x.call_first?.patient_id ?? null }));

export function huddleLines(b: HuddleBody, sources: readonly ReportSourceState[]): Line[] {
  const line = (id: string, label: string, source: string, v: { text?: string; rows?: LineRow[]; total?: number }): Line => {
    if (!okOf(sources, source)) return { id, label, source, text: null, rows: [], more: 0, failed: failedWords(source) };
    const rows = v.rows ?? [];
    const isList = v.rows !== undefined;
    return {
      id,
      label,
      source,
      text: isList ? (rows.length === 0 ? 'None' : null) : (v.text ?? null),
      rows,
      more: isList && v.total !== undefined ? Math.max(0, v.total - rows.length) : 0,
      failed: null,
    };
  };
  return [
    line('patients', 'Patients today', 'mirror', { rows: b.by_provider.map((p) => ({ time: null, text: `${p.name ?? 'A provider'} · ${p.visits}`, patient_id: null })) }),
    line('unconfirmed', 'Unconfirmed', 'mirror', { rows: visitRows(b.unconfirmed), total: b.totals.unconfirmed }),
    line('insurance', 'Insurance unverified', 'eligibility', { rows: visitRows(b.insurance_unverified), total: b.totals.insurance_unverified }),
    line('high_value', 'High-value patients (priority A)', 'mirror', { rows: visitRows(b.high_value), total: b.totals.high_value }),
    line('balances', 'Open balances', 'mirror', { text: String(b.balances) }),
    line('alerts', 'Medical alerts', 'mirror', { text: `${plural(b.medical_alerts, 'patient', 'patients')} flagged in the app` }),
    line('doctor_time', 'Open doctor time', 'book', { text: minutesLabel(b.open_doctor_minutes) }),
    line('hygiene', 'Hygiene openings', 'book', { rows: gapRows(b.hygiene_openings) }),
    line('emergency', 'Emergency block', 'book', { text: emergencyText(b.emergency_block) }),
    line('waitlist', 'Waitlist matches', 'waitlist', { text: `${plural(b.waitlist_matches, 'open slot', 'open slots')} with a waitlist match` }),
    line('fill', 'Fill the open time', 'book', { rows: fillRows(b).map((r) => ({ time: r.time, text: [r.who, r.minutes, r.call, r.note].filter((s) => s !== null).join(' · '), patient_id: r.patient_id })) }),
    line('treatment', 'Unscheduled treatment', 'mirror', { rows: visitRows(b.unscheduled_treatment), total: b.totals.unscheduled_treatment }),
    line('prior_auth', 'Prior authorizations outstanding', 'items', { text: String(b.prior_auth_outstanding) }),
    line('referrals', 'Referrals outstanding', 'items', { text: String(b.referrals_outstanding) }),
    line('notes', 'Incomplete notes', 'notes', { text: `${b.incomplete_notes.yesterday} yesterday · ${b.incomplete_notes.total} in all` }),
  ];
}

// ───────── the header and the next run ─────────

export function preparedLine(r: Pick<DailyReport, 'prepared_at' | 'team'>): string {
  const at = `Prepared from Dentrix at ${clockLabel(practiceClock(r.prepared_at))}`;
  return r.team ? `${at} · routed to ${r.team.name}` : at;
}

const PULSE_MS = 10 * 60_000;

/** "Next in 2h 10m", "Due now" once its time has come, and null for a workflow that is off. */
export function nextLine(nextAt: string | null, now: Date): string | null {
  if (nextAt === null) return null;
  const ms = Date.parse(nextAt) - now.getTime();
  return ms <= 0 ? 'Due now' : `Next in ${minutesLabel(Math.ceil(ms / 60_000))}`;
}

/** The schedule box pulses in the ten minutes before a run, and not at it or after. */
export function pulsing(nextAt: string | null, now: Date): boolean {
  if (nextAt === null) return false;
  const ms = Date.parse(nextAt) - now.getTime();
  return ms > 0 && ms <= PULSE_MS;
}
