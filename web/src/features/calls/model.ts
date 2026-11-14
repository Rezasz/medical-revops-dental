import type { CallListItem, CallOutcome, CallStats, CallTurnView, Identity, PracticeProfile, VoiceCoverage, VoiceReadiness } from '@contracts';
import { dayRange, type NoticeRange } from '../demo/model';
import { clockTime, formatPhone, practiceToday, shortDate } from '../../lib/format';

// The Calls page's words and numbers (plan FD-65), pure: the four tiles, a row's tag, handler and duration, the outcome
// pill's tone, the play plan and the Call back errors. Nothing here reads a clock, the DOM or the network.

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export interface TileText {
  value: string;
  line: string;
  /** a check in the success colour (every call answered) */
  tone?: 'success';
}

/**
 * The four tiles of the day's `stats`. `booked` is FD-64's count of visits booked on calls and already holds the new
 * patients' (`new_patients` is a subset), so the tile shows `booked` alone: adding the two would count each one twice.
 * `today` false words the lines for another day ("that day"), for the day stepper.
 */
export function tileTexts(s: CallStats, o: { today: boolean } = { today: true }): { agent: TileText; calls: TileText; booked: TileText; missed: TileText } {
  const when = o.today ? 'today' : 'that day';
  const noCalls = o.today ? 'No calls yet today' : 'No calls that day';
  const agent: TileText = s.agent_pct === null ? { value: '—', line: noCalls } : { value: `${s.agent_pct}%`, line: `${s.agent_answered} of ${s.inbound} calls ${when}` };
  const calls: TileText = { value: String(s.calls), line: `${s.inbound} in · ${s.outbound} out` };
  const booked: TileText = { value: String(s.booked), line: `${s.new_patients} new · ${s.moved} moved` };
  const missed: TileText =
    s.calls === 0
      ? { value: '0', line: noCalls }
      : s.missed === 0 && s.voicemails === 0
        ? { value: '0', line: 'Every call answered', tone: 'success' }
        : { value: String(s.missed), line: plural(s.voicemails, 'voicemail', 'voicemails') };
  return { agent, calls, booked, missed };
}

/** 134 → "2:14", 9 → "0:09", 3723 → "1:02:03". */
function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * A row's meta: the direction tag ("INBOUND · AFTER HOURS", only an inbound call is after hours), who handled the call
 * ("Voice agent → Billing" once it handed off, "Front desk"; a call nobody handled reads how it ended) and its length
 * as m:ss, null while it has none.
 */
export function rowMeta(c: CallListItem): { tag: string; handler: string; duration: string | null } {
  const tag = c.direction === 'inbound' ? (c.after_hours ? 'INBOUND · AFTER HOURS' : 'INBOUND') : 'OUTBOUND';
  let handler: string;
  if (c.handled_by === 'agent') handler = c.handoff_team === null ? 'Voice agent' : `Voice agent → ${c.handoff_team}`;
  else if (c.handled_by === 'staff') handler = 'Front desk';
  else if (c.outcome === 'voicemail') handler = 'Voicemail';
  else if (c.outcome === 'missed') handler = 'Missed';
  else if (c.outcome === 'no_answer') handler = 'No answer';
  else handler = c.state === 'ended' ? 'Missed' : 'Ringing';
  // A call nobody answered has no length to show, whatever seconds the row holds; a voicemail keeps its own.
  const unanswered = handler === 'Missed' || handler === 'No answer';
  return { tag, handler, duration: c.duration_s === null || unanswered ? null : clock(c.duration_s) };
}

const TONES: Record<CallOutcome, 'success' | 'accent' | 'warn' | 'danger' | 'muted'> = {
  booked: 'success',
  new_patient_booked: 'success',
  rescheduled: 'success',
  handed_off: 'accent',
  urgent_handoff: 'danger',
  missed: 'danger',
  voicemail: 'warn',
  no_answer: 'warn',
  answered: 'muted',
};

/** The outcome pill's tone: urgent hand-offs and missed calls in the danger colour; no outcome yet is muted. */
export function outcomeTone(o: CallOutcome | null): 'success' | 'accent' | 'warn' | 'danger' | 'muted' {
  return o === null ? 'muted' : TONES[o];
}

export interface PlayPlan {
  segments: { turn: number; speaker: 'agent' | 'caller'; voicemail: boolean; from_ms: number; to_ms: number }[];
  total_ms: number;
}

// The server's timing of a transcript (integrations/contracts/mockVoice.ts: speechMs, and the gap TURN_GAP_MS between
// turns): 400 ms a word and never under a second. A turn's `at_ms` already counts them; the segment's end needs the
// turn's own speech, so the rule is repeated here and the tests pin it.
const WORD_MS = 400;
const MIN_TURN_MS = 1000;
const speechMs = (text: string): number => Math.max(MIN_TURN_MS, text.split(/\s+/).filter((w) => w !== '').length * WORD_MS);

/** One segment per turn, from the turn's `at_ms` for the length of its speech; the call's length is the last segment's end. */
export function playPlan(t: readonly CallTurnView[]): PlayPlan {
  const segments = t.map((x, turn) => ({ turn, speaker: x.speaker, voicemail: x.voicemail, from_ms: x.at_ms, to_ms: x.at_ms + speechMs(x.text) }));
  return { segments, total_ms: segments.at(-1)?.to_ms ?? 0 };
}

const CALLBACK_ERRORS: Readonly<Record<string, string>> = {
  invalid_request: 'Check the details and try again.',
  not_found: 'That call or patient could not be found.',
  no_phone: 'This patient has no phone number on file.',
  unknown_team: 'Choose a team to do the call back.',
  bad_time: 'Pick a quarter-hour time in the next 14 days, while the practice is open.',
  callback_exists: 'A call back is already booked for this conversation.',
  unauthorized: 'Sign in again to book a call back.',
};

/** A Call back refusal's code as a sentence; a code this build does not know reads as the general one. */
export function callbackErrorText(code: string): string {
  return Object.hasOwn(CALLBACK_ERRORS, code) ? (CALLBACK_ERRORS[code] as string) : 'Something went wrong. Try again.';
}

// ───────── the screen's words and small rules (plan FD-65, part 2) ─────────

const OUTCOME_LABELS: Record<CallOutcome, string> = {
  booked: 'Booked',
  rescheduled: 'Rescheduled',
  new_patient_booked: 'New patient booked',
  handed_off: 'Handed off',
  urgent_handoff: 'Urgent handoff',
  voicemail: 'Voicemail',
  missed: 'Missed',
  no_answer: 'No answer',
  answered: 'Answered',
};

/** The outcome pill's words; a call with no outcome yet is still in progress. */
export const outcomeLabel = (o: CallOutcome | null): string => (o === null ? 'In progress' : OUTCOME_LABELS[o]);

const IDENTITY_LABELS: Record<Identity, string> = { verified: 'Caller verified', unverified: 'Caller ID match', unknown: 'Unknown caller' };
export const identityLabel = (i: Identity): string => IDENTITY_LABELS[i];

/** The patient's name, else the caller's number as (480) 555-0151. */
export const callName = (c: Pick<CallListItem, 'patient_name' | 'caller'>): string => c.patient_name ?? formatPhone(c.caller);

/** A call is live until it has ended (ringing or in progress). */
export const isLive = (c: Pick<CallListItem, 'state'>): boolean => c.state !== 'ended';

const LIVE_REFRESH_MS = 3000;
const IDLE_REFRESH_MS = 30_000;
/** How often the list reads again: every 3 s while any call on it is live, else every 30 s. */
export const refreshMs = (calls: readonly Pick<CallListItem, 'state'>[]): number => (calls.some(isLive) ? LIVE_REFRESH_MS : IDLE_REFRESH_MS);

/** The calendar day before or after `day` (YYYY-MM-DD), by plain date arithmetic: no zone is involved. */
export function stepDay(day: string, delta: -1 | 1): string {
  const d = new Date(`${day}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** The stepper's middle: "Today", "Yesterday", else "Nov 9" (the year only outside `today`'s). */
export function dayLabel(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === stepDay(today, -1)) return 'Yesterday';
  return shortDate(day, today);
}

/** The five modes, in the order the control lists them, each with the line it carries. */
export const COVERAGE_MODES: readonly { mode: VoiceCoverage; label: string; line: string }[] = [
  { mode: 'off', label: 'Off', line: 'Never: the front desk answers every call' },
  { mode: 'after_hours', label: 'After hours', line: "Only when you're closed" },
  { mode: 'overflow', label: 'Overflow', line: 'When the front desk is busy' },
  { mode: 'after_hours_overflow', label: 'After hours + overflow', line: "When you're closed or the front desk is busy" },
  { mode: 'always', label: 'Always', line: 'Every call' },
];

/** The coverage pill: its words and its dot (`on` green and pulsing, `off` grey, `none` amber with no phone line). */
export function coveragePill(coverage: VoiceCoverage, ready: VoiceReadiness, answeringNow: boolean): { text: string; tone: 'on' | 'off' | 'none' } {
  if (!ready.channel) return { text: 'No phone line connected', tone: 'none' };
  const label = COVERAGE_MODES.find((m) => m.mode === coverage)?.label ?? coverage;
  return { text: `Voice agent · ${label}`, tone: answeringNow ? 'on' : 'off' };
}

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const minutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** For each of the 24 hours of `day`, whether the practice is open for any of it. A holiday or a closed weekday is all false. */
export function openByHour(p: Pick<PracticeProfile, 'hours' | 'holidays'>, day: string): boolean[] {
  const hours = p.holidays.includes(day) ? null : p.hours[WEEKDAYS[new Date(`${day}T12:00:00.000Z`).getUTCDay()] as (typeof WEEKDAYS)[number]];
  return Array.from({ length: 24 }, (_, h) => hours != null && h * 60 < minutes(hours.close) && (h + 1) * 60 > minutes(hours.open));
}

/** "today at 2:15 PM", "tomorrow at 9:00 AM", "Nov 13 at 9:30 AM": a time in practice time, against `now`. */
export function whenText(iso: string, now: Date): string {
  const today = practiceToday(now);
  const day = practiceToday(new Date(iso));
  const label = day === today ? 'today' : day === stepDay(today, 1) ? 'tomorrow' : shortDate(day, today);
  return `${label} at ${clockTime(iso)}`;
}

/** 134_000 → "2:14", for the play bar. */
export const playTime = (ms: number): string => clock(ms / 1000);

/** Where the playhead is: the start of the turn being read plus the time into it, held at the turn's end; 0 when none is read. */
export function playPosition(plan: PlayPlan, turn: number | null, intoMs: number): number {
  const seg = turn === null ? undefined : plan.segments[turn];
  return seg === undefined ? 0 : Math.min(seg.to_ms, seg.from_ms + Math.max(0, intoMs));
}

/** The range the demo note counts on the Calls page: the day on screen (`day` is null for today). */
export const callsNoticeRange = (day: string | null, today: string): NoticeRange => dayRange(day ?? today);
