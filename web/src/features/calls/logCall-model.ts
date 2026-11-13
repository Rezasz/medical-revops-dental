import { PRACTICE_TIME_ZONE, type CallDirection, type ManualCallInput, type ManualCallOutcome } from '@contracts';

// The Log a call dialog's words and rules (plan FD-103), pure: the labels, the default time, the checks the server also
// makes (so a wrong field is named before the request) and the sentences for the server's refusals. Nothing here reads
// a clock, the DOM or the network: the caller passes `nowMs` (the server's now, `serverNowMs()`).

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How far back a call may be logged, and the length bounds: the server's own (calls/manual.ts). */
const WINDOW_DAYS = 7;
const MINUTES_MAX = 120;
const NOTE_MAX = 500;
const DEFAULT_AGO_MIN = 5;
const DEFAULT_MINUTES = 5;

export const LOG_CALL_LABELS = {
  open: 'Log a call',
  title: 'Log a call',
  patient: 'Patient',
  patientSearch: 'Search patients by name or phone',
  patientPlaceholder: 'Search name or phone',
  patientChange: 'Change',
  noMatch: 'No patients match.',
  direction: 'Direction',
  when: 'When',
  date: 'Date',
  time: 'Time',
  whenHint: 'Practice time (Arizona)',
  minutes: 'Minutes',
  outcome: 'Outcome',
  note: 'Note',
  noteHint: 'Optional. Stays on the patient’s thread, for staff only.',
  submit: 'Log call',
  cancel: 'Cancel',
  logged: 'Call logged',
} as const;

export const DIRECTION_OPTIONS: { value: CallDirection; label: string }[] = [
  { value: 'inbound', label: 'In' },
  { value: 'outbound', label: 'Out' },
];

export const OUTCOME_OPTIONS: { value: ManualCallOutcome; label: string }[] = [
  { value: 'answered', label: 'Spoke with the patient' },
  { value: 'booked', label: 'Booked a visit' },
  { value: 'rescheduled', label: 'Moved a visit' },
  { value: 'voicemail', label: 'Voicemail' },
  { value: 'no_answer', label: 'No answer' },
];

export const LOG_CALL_MESSAGES = {
  patient: 'Choose the patient.',
  when: 'Enter the date and time of the call.',
  old: 'Calls can be logged for the last 7 days only.',
  future: 'The call must have ended by now. Move it earlier or shorten it.',
  minutes: 'Minutes must be a whole number from 1 to 120.',
  note: 'The note is 500 characters at most.',
} as const;

const SERVER_ERRORS: Record<string, string> = {
  not_found: 'That patient is not on file.',
  no_phone: 'That patient has no phone number on file, so the call has no thread to sit on.',
  invalid_time: 'That time is not allowed. Pick a call from the last 7 days that has already ended.',
  invalid_request: 'Check the fields and try again.',
  forbidden: 'Only staff can log calls.',
  unauthorized: 'Sign in again to log a call.',
};

/** A refusal's code as a sentence; a code this build does not know reads as the general one. */
export function logCallErrorText(code: string): string {
  return Object.hasOwn(SERVER_ERRORS, code) ? (SERVER_ERRORS[code] as string) : 'The call could not be logged. Try again.';
}

export interface LogCallForm {
  patient: { id: string; name: string } | null;
  direction: CallDirection;
  /** practice time: YYYY-MM-DD and HH:MM, as the date and time fields hold them */
  date: string;
  time: string;
  /** what was typed */
  minutes: string;
  outcome: ManualCallOutcome;
  note: string;
}

export type LogCallProblems = Partial<Record<'patient' | 'when' | 'minutes' | 'note', string>>;

const PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: PRACTICE_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The practice's wall clock at an instant. */
function wall(ms: number): { date: string; time: string; asUtc: number } {
  const o: Record<string, string> = {};
  for (const p of PARTS.formatToParts(new Date(ms))) if (p.type !== 'literal') o[p.type] = p.value;
  const date = `${o.year}-${o.month}-${o.day}`;
  return { date, time: `${o.hour}:${o.minute}`, asUtc: Date.UTC(Number(o.year), Number(o.month) - 1, Number(o.day), Number(o.hour), Number(o.minute), Number(o.second)) };
}

/** The instant a practice wall-clock date and time read as; null for anything but YYYY-MM-DD and HH:MM. */
export function practiceInstant(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!d || !t) return null;
  const naive = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (Number.isNaN(naive)) return null;
  // Two passes settle the zone's offset at the answer, not at the guess.
  let guess = naive;
  for (let i = 0; i < 2; i += 1) guess = naive - (wall(guess).asUtc - guess);
  // A date that rolled over (February 30) or a time the zone skips does not read back as typed.
  const back = wall(guess);
  return back.date === date && back.time === time ? guess : null;
}

/** A new dialog: five minutes ago, to the minute, practice time, 5 minutes long: the call ends by now. */
export function defaultForm(nowMs: number, patient: LogCallForm['patient'] = null): LogCallForm {
  const start = Math.floor((nowMs - DEFAULT_AGO_MIN * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  const { date, time } = wall(start);
  return { patient, direction: 'inbound', date, time, minutes: String(DEFAULT_MINUTES), outcome: 'answered', note: '' };
}

/** The whole minutes typed, or null for anything else (an empty box, 2.5, 1e1, a sign). */
export function minutesOf(text: string): number | null {
  const t = text.trim();
  return /^\d{1,3}$/.test(t) ? Number(t) : null;
}

/** The fields that are wrong, each with its sentence; empty when the form can be sent. The server decides again. */
export function validate(form: LogCallForm, nowMs: number): LogCallProblems {
  const problems: LogCallProblems = {};
  if (form.patient === null) problems.patient = LOG_CALL_MESSAGES.patient;
  const minutes = minutesOf(form.minutes);
  if (minutes === null || minutes < 1 || minutes > MINUTES_MAX) problems.minutes = LOG_CALL_MESSAGES.minutes;
  const start = practiceInstant(form.date, form.time);
  if (start === null) problems.when = LOG_CALL_MESSAGES.when;
  else if (start < nowMs - WINDOW_DAYS * DAY_MS) problems.when = LOG_CALL_MESSAGES.old;
  else if (minutes !== null && minutes >= 1 && minutes <= MINUTES_MAX && start + minutes * MINUTE_MS > nowMs) problems.when = LOG_CALL_MESSAGES.future;
  if (form.note.length > NOTE_MAX) problems.note = LOG_CALL_MESSAGES.note;
  return problems;
}

/** A v4 UUID, from the browser's generator; the random-values fallback is for a page not served over HTTPS. */
export function newClientRef(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The request body for a form that `validate` passed. Null when it does not pass. */
export function toInput(form: LogCallForm, clientRef: string, nowMs: number): ManualCallInput | null {
  if (Object.keys(validate(form, nowMs)).length > 0 || form.patient === null) return null;
  const start = practiceInstant(form.date, form.time) as number;
  return {
    patient_id: form.patient.id,
    direction: form.direction,
    started_at: new Date(start).toISOString(),
    duration_min: minutesOf(form.minutes) as number,
    outcome: form.outcome,
    note: form.note.trim(),
    client_ref: clientRef,
  };
}
