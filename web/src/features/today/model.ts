import { PRACTICE_TIME_ZONE, type DemoNotice, type EngineState, type TodayBooking, type TodayCallback, type TodayException, type TodayGap, type TodayItemRef, type TodayNeed, type TodayResponse } from '@contracts';
import { ApiError, errorMessage } from '../../lib/api';
import { CHANNEL_LABELS } from '../../lib/format';

// Today's words and numbers (plan FD-35), pure: countdowns, the header and tile lines, and each row's text. Every
// wall-clock read is on the practice clock (PRACTICE_TIME_ZONE) and from the server's `now`, so demo time moves it.

const TZ = PRACTICE_TIME_ZONE;
const MIN = 60_000;
/** The chip turns amber with this many minutes or fewer left, as FD-23's at-risk rule does. */
const AT_RISK_MINUTES = 5;

export interface Countdown {
  text: string;
  tone: 'ok' | 'warn' | 'danger';
}
export interface TileLine {
  value: string;
  line: string;
  tone?: 'danger';
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** 130 → "2h 10m", 60 → "1h", 45 → "45m". */
export function hm(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest}m`;
  return rest === 0 ? `${h}h` : `${h}h ${rest}m`;
}

/**
 * The reply clock's chip. It starts from the server's business minutes and counts down while the office is open
 * (business minutes stop while it is closed); past the due time it reads how long ago that was.
 * `serverNow` is the answer's `now`; `elapsedMs` the time since the answer arrived.
 */
export function countdown(p: Pick<TodayNeed['promise'], 'due_at' | 'state' | 'business_minutes_left'>, clock: { serverNow: number; elapsedMs: number; open: boolean }): Countdown {
  const ran = clock.open ? clock.elapsedMs / MIN : 0;
  const now = clock.serverNow + clock.elapsedMs;
  const fromServer = p.business_minutes_left ?? (Date.parse(p.due_at) - clock.serverNow) / MIN;
  const left = fromServer - ran;
  if (p.state === 'breached' || left <= 0) {
    return { text: `Overdue ${hm(Math.max(0, Math.floor((now - Date.parse(p.due_at)) / MIN)))}`, tone: 'danger' };
  }
  const shown = Math.ceil(left);
  return { text: `${hm(shown)} left`, tone: p.state === 'at_risk' || shown <= AT_RISK_MINUTES ? 'warn' : 'ok' };
}

// ───────────── the practice clock ─────────────

const dateOf = (iso: string): string => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });
const hourOf = (iso: string): number => Number(new Date(iso).toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }));
/** "4:30 PM" */
// Newer ICU puts a narrow no-break space before AM/PM; one plain space reads the same and compares simply.
const clock12 = (iso: string): string => new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
/** "4:30", the eyebrow's time: no AM or PM. */
const clockBare = (iso: string): string => clock12(iso).replace(/\s?[AP]M$/, '');
const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** "4:30 PM" today, "4:30 PM yesterday", "4:30 PM Friday" this past week, else "4:30 PM, Nov 2". */
export function sinceLabel(since: string, now: string): string {
  const days = daysBetween(dateOf(since), dateOf(now));
  const time = clock12(since);
  if (days <= 0) return time;
  if (days === 1) return `${time} yesterday`;
  if (days < 7) return `${time} ${new Date(since).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long' })}`;
  return `${time}, ${new Date(since).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' })}`;
}

/** "Tuesday, Nov 10 · Office opens 7:30" (the page shows it in small capitals). */
export function eyebrow(now: string, office: TodayResponse['office']): string {
  const day = new Date(now).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'short', day: 'numeric' });
  if (office.state === 'before_open' && office.opens_at) return `${day} · Office opens ${clockBare(office.opens_at)}`;
  if (office.state === 'open' && office.closes_at) return `${day} · Open until ${clockBare(office.closes_at)}`;
  if (office.opens_at) {
    const weekday = new Date(office.opens_at).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' });
    return `${day} · Closed · opens ${weekday} ${clockBare(office.opens_at)}`;
  }
  return `${day} · Closed`;
}

// ───────────── the tiles ─────────────

export function handledTile(t: Pick<TodayResponse, 'handled' | 'since' | 'now'>): TileLine {
  const since = sinceLabel(t.since, t.now);
  const { conversations, by_assistant } = t.handled;
  if (conversations === 0) return { value: '—', line: `No conversations since ${since}` };
  return { value: `${Math.round((by_assistant / conversations) * 100)}%`, line: `of ${plural(conversations, 'conversation', 'conversations')} since ${since}` };
}

export function bookedTile(t: Pick<TodayResponse, 'booked' | 'since' | 'now'>): TileLine {
  const { by_phone, from_recall, from_waitlist, moved } = t.booked;
  const parts = [
    by_phone > 0 ? `${by_phone} by phone` : null,
    from_recall > 0 ? `${from_recall} from recall` : null,
    from_waitlist > 0 ? `${from_waitlist} from the waitlist` : null,
    moved > 0 ? `${moved} moved` : null,
  ].filter((p): p is string => p !== null);
  return { value: String(t.booked.total), line: parts.length > 0 ? parts.join(' · ') : `since ${sinceLabel(t.since, t.now)}` };
}

export function waitingTile(t: Pick<TodayResponse, 'needs'>): TileLine {
  const value = String(t.needs.total);
  if (t.needs.at_risk === 0) return { value, line: 'All on track' };
  return { value, line: `${plural(t.needs.at_risk, 'reply promise', 'reply promises')} at risk`, tone: 'danger' };
}

export function openTimeTile(t: Pick<TodayResponse, 'open_time'>): TileLine {
  const o = t.open_time;
  if (!o.ok) return { value: '—', line: o.code === 'no_pms' ? "Dentrix isn't connected" : "Dentrix didn't answer" };
  const gaps = o.value.providers.flatMap((p) => p.gaps);
  if (gaps.length === 0) return { value: hm(0), line: 'No open time left today' };
  const offers = gaps.reduce((n, g) => n + (g.fill?.offers_out ?? 0), 0);
  const parts = [plural(gaps.length, 'gap', 'gaps'), offers > 0 ? `${offers} waitlist offers out` : null].filter((p): p is string => p !== null);
  return { value: hm(o.value.minutes), line: parts.join(' · ') };
}

// ───────────── rows ─────────────

const BLOCK_LABELS: Record<TodayGap['block_kind'], string> = {
  hygiene: 'Hygiene',
  emergency_reserve: 'Emergency block',
  major_production: 'Major production',
  restorative: 'Restorative',
  lunch: 'Lunch',
};

/** "13:20" → "1:20" */
const bare = (t: string): string => {
  const h = Number(t.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${t.slice(3, 5)}`;
};

/** "10:40–11:40 · 60 min", the block kind, and the waitlist fill (null without one). */
export function gapLine(g: TodayGap): { when: string; kind: string; fill: string | null } {
  const fill =
    g.fill === null ? null : g.fill.state === 'offering' ? `Offered to ${g.fill.offers_out} on the waitlist` : g.fill.state === 'filled' ? 'Filled' : 'Unfilled';
  return { when: `${bare(g.start)}–${bare(g.end)} · ${g.minutes} min`, kind: BLOCK_LABELS[g.block_kind], fill };
}

/** "{patient} · {type}, {visit}" or "Moved to {visit}", and "{channel} · {via}" on the right. */
export function bookingLine(b: TodayBooking): { who: string; what: string; meta: string } {
  const what = b.visit === null ? (b.rescheduled ? 'Visit moved' : 'Visit booked') : b.rescheduled ? `Moved to ${b.visit.label}` : `${b.visit.type_label}, ${b.visit.label}`;
  const meta = [b.channel === null ? null : CHANNEL_LABELS[b.channel], b.via].filter((p): p is string => p !== null).join(' · ');
  return { who: b.patient_name ?? 'A patient', what, meta };
}

/** "2:00 PM" */
export function callbackTime(c: Pick<TodayCallback, 'at'>): string {
  return clock12(c.at);
}


// ───────────── FD-58: the greeting, exceptions, engines, pause and the demo strip ─────────────

/**
 * The reply clocks' inputs: the answer's own `now`, and how long the server's clock has run since it. Both are the
 * server's time (lib/clock.ts), so a demo jump moves the chips with it; business minutes run only while the office is open.
 */
export function needsClock(t: Pick<TodayResponse, 'now' | 'office'>, serverNowMs: number): { serverNow: number; elapsedMs: number; open: boolean } {
  const serverNow = Date.parse(t.now);
  return { serverNow, elapsedMs: Math.max(0, serverNowMs - serverNow), open: t.office.state === 'open' };
}

/** Under the Needs a person title (PM consult 18): the clocks wait for the office. */
export function needsHeading(office: TodayResponse['office']['state']): string {
  return `The assistant handed these off. Reply-time clocks ${office === 'open' ? 'are running' : 'start when the office opens'}.`;
}

/** "Good morning, Benita — 3 items need you" → the count is picked out, to be coloured and counted up. */
export function headlineParts(headline: string): { lead: string; count: number | null; tail: string } {
  const m = /^(.*— )(\d+)( .*)$/.exec(headline);
  return m ? { lead: m[1]!, count: Number(m[2]), tail: m[3]! } : { lead: headline, count: null, tail: '' };
}

/** "1 · Billing · Crown payment question" */
export function chipLine(item: Pick<TodayItemRef, 'label' | 'title'>, index: number): string {
  return `${index + 1} · ${item.label} · ${item.title}`;
}

export function olderLine(n: number): string | null {
  return n > 0 ? `+ ${n} still open from before` : null;
}

export interface ExceptionRowModel {
  who: string;
  chip: string;
  line: string;
  promise: Countdown | null;
  /** the one click is FD-54's `primary`, which the server sends only for an action that takes no input; any other row opens its item */
  action: { kind: 'one_click'; name: string; label: string; confirm: string | null } | { kind: 'open' };
  new: boolean;
}

export function exceptionRow(e: TodayException, clock: { serverNow: number; elapsedMs: number; open: boolean }): ExceptionRowModel {
  return {
    who: e.patient_name ?? 'A patient',
    chip: e.check_label,
    line: e.visit_label ? `${e.reason} · visit ${e.visit_label}` : e.reason,
    promise: e.promise ? countdown(e.promise, clock) : null,
    action: e.primary ? { kind: 'one_click', name: e.primary.name, label: e.primary.label, confirm: e.primary.confirm } : { kind: 'open' },
    new: e.is_new,
  };
}

const CHECK_TONES = ['accent', 'accent-2', 'warning', 'danger'] as const;
/** A check's chip colour: its key picks one of four, the same every draw. */
export function checkTone(check: string): (typeof CHECK_TONES)[number] {
  let h = 0;
  for (const ch of check) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return CHECK_TONES[h % CHECK_TONES.length]!;
}

export function exceptionsMore(ex: { items: readonly unknown[]; total: number }): string | null {
  return ex.total > ex.items.length ? `View all ${ex.total}` : null;
}

/** Live is green and pulses, Setting up is amber, Available is a muted outline. */
export function pillOf(state: EngineState): { label: string; tone: 'success' | 'warning' | 'muted'; pulse: boolean } {
  if (state === 'live') return { label: 'Live', tone: 'success', pulse: true };
  if (state === 'setting_up') return { label: 'Setting up', tone: 'warning', pulse: false };
  return { label: 'Available', tone: 'muted', pulse: false };
}

export function liveTotalLine(n: number): string {
  return `${n} ${n === 1 ? 'engine' : 'engines'} live across your practice`;
}

/** "DEMO TIME · TUE NOV 10 · 9:41 PM" */
/** The note for the window since the office closed: the server's answer, or none when nothing in it is demo. */
export const todayNotice = (t: Pick<TodayResponse, 'history_notice'>): DemoNotice | null => t.history_notice;

export function demoStrip(now: string): string {
  const day = new Date(now).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');
  return `DEMO TIME · ${day.toUpperCase()} · ${clock12(now)}`;
}

export const OUTREACH_WORDS = {
  confirm: 'Pause all outreach? No workflow or waitlist offer is sent until you resume. Replies in open conversations still go out.',
  bar: 'All outreach is paused. Workflows wait where they are.',
} as const;

/** The inbox's operations items of one team, whoever they are assigned to. */
export function taskPath(teamKey: string): string {
  return `/inbox?${new URLSearchParams({ view: 'all', kind: 'operations', team: teamKey }).toString()}`;
}

export function taskLine(count: number, team: string): string {
  return `${team} · ${plural(count, 'task', 'tasks')}`;
}

/** Every exception item is an operations conversation: this is the inbox filtered to them. */
export const EXCEPTIONS_PATH = '/inbox?view=all&kind=operations';

/** After a jump went through: what did not follow it. Null when nothing needs saying. */
export function jumpNotice(mocks: 'synced' | 'not_synced' | 'none'): string | null {
  return mocks === 'not_synced' ? "The mocks didn't follow the clock. Restart them, then try again." : null;
}

/** A refused jump in words; anything else as the app says errors. */
export function jumpError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'night_running') return 'A night is playing. Try again when it has finished.';
    if (err.code === 'too_far') return 'Demo time can run only 30 days ahead of real time.';
    if (err.code === 'not_fictional') return 'Demo time moves only on fictional data.';
  }
  return errorMessage(err);
}
