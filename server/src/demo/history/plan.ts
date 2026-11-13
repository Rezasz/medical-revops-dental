import { PRACTICE_TIME_ZONE, type CadenceKind, type Channel, type ConversationActor, type PracticeProfile } from '../../contracts.js';
import { DEFAULT_PROMISE_TARGETS } from '../../conversations/promises.js';
import { deriveSeed, type Random } from '../../lib/random.js';
import { localParts, weekdayOf, zonedInstant, type LocalDate, type Weekday } from '../../lib/time.js';
import type { HistoryAction, HistoryBooking, HistoryContext } from './types.js';

// What the four planners share (FD-78): practice-time arithmetic, the cross-day facts that keep a thread to one episode
// at a time, and the route each booking takes. Everything here is a pure function of the context: a fact that spans
// days (which thread a booking lands on) is derived from the context's own bookings with `deriveSeed`, never drawn, so
// planning day 40 alone gives what planning days 1 to 40 would.

export const MINUTE_MS = 60_000;
export const ASSISTANT: ConversationActor = { kind: 'assistant' };
export const SYSTEM: ConversationActor = { kind: 'system' };

// ───────────── practice time ─────────────

/** Days since 1970-01-01 of a practice day: the one number the spacing and the run references are counted in. */
export const dayNumber = (day: LocalDate): number => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);

const hhmm = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const toMinute = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The instant of a practice-local minute (and second) of a day. Phoenix keeps no daylight time, so a minute is a minute. */
export const instantAt = (day: LocalDate, minute: number, second = 0): Date => new Date(zonedInstant(day, hhmm(minute), PRACTICE_TIME_ZONE).getTime() + second * 1000);

export const practiceDay = (at: Date | string): LocalDate => localParts(typeof at === 'string' ? new Date(at) : at, PRACTICE_TIME_ZONE).date;

export function minuteOfDay(at: Date): number {
  return toMinute(localParts(at, PRACTICE_TIME_ZONE).time);
}

/** The practice's opening and closing minute on a day, or null on a closed day or a holiday. */
export function hoursOn(p: PracticeProfile, day: LocalDate): { open: number; close: number } | null {
  if (p.holidays.includes(day)) return null;
  const h = p.hours[weekdayOf(day)];
  return h === null ? null : { open: toMinute(h.open), close: toMinute(h.close) };
}

export const isOpenMinute = (p: PracticeProfile, day: LocalDate, minute: number): boolean => {
  const h = hoursOn(p, day);
  return h !== null && minute >= h.open && minute < h.close;
};

const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/**
 * How a week's volume splits over open and closed days: what the shares of a week are measured against. A share of
 * the whole week that only open days can serve (a hand-off needs staff) is scaled up on the days that can.
 */
export function weekShape(p: PracticeProfile, volume: (w: Weekday) => number): { total: number; open: number; closed: number } {
  let open = 0;
  let closed = 0;
  for (const w of WEEKDAYS) (p.hours[w] === null ? (closed += volume(w)) : (open += volume(w)));
  return { total: open + closed, open, closed };
}

/** The base count of the day from a per-weekday table. */
export function weekdayCount(day: LocalDate, table: { weekday: number; saturday?: number; sunday?: number; weekend?: number }): number {
  const w = weekdayOf(day);
  if (w === 'sat') return table.saturday ?? table.weekend ?? table.weekday;
  if (w === 'sun') return table.sunday ?? table.weekend ?? table.weekday;
  return table.weekday;
}

/** A minute outside open hours: before opening or after closing, or anywhere in the day on a closed day. */
export function afterHoursMinute(p: PracticeProfile, day: LocalDate, rng: Random): number {
  const h = hoursOn(p, day);
  if (h === null) return rng.int(420, 1260);
  const before = h.open - 5 >= 360;
  const after = h.close + 5 <= 1320;
  return before && (!after || rng.chance(0.5)) ? rng.int(360, h.open - 5) : rng.int(h.close + 5, 1320);
}

/** An integer of minutes in [from, to], both included. */
export const minuteIn = (rng: Random, from: number, to: number): number => rng.int(Math.min(from, to), Math.max(from, to));

// ───────────── promises ─────────────

/** Minutes of open time a first reply is promised in, by priority and team (FD-23's defaults; the history never reads settings). */
export function firstReplyMinutes(priority: 'urgent' | 'high' | 'normal' | 'low', team: string): number {
  const t = priority === 'urgent' ? DEFAULT_PROMISE_TARGETS.urgent_first_reply : team === 'clinical' ? DEFAULT_PROMISE_TARGETS.clinical_first_reply : DEFAULT_PROMISE_TARGETS.first_reply;
  return 'minutes' in t ? t.minutes : 15;
}

export function approvalMinutes(): number {
  const t = DEFAULT_PROMISE_TARGETS.approval;
  return 'minutes' in t ? t.minutes : 15;
}

// ───────────── people and threads ─────────────

export type Patient = HistoryContext['patients'][number];

/** One of three days a patient's own threads may start an episode on, so two starts are always at least 3 days apart. */
export const cohortOf = (patientId: string): number => deriveSeed('cohort', patientId) % 3;
/** Which planner may start a text thread for a patient on the patient's day: three for conversations, one for workflow replies. */
export const bucketOf = (patientId: string): number => deriveSeed('bucket', patientId) % 4;

export type TextChannel = 'sms' | 'email';

/** The address a message may go to on a channel: the contact flag is on, the address is valid and has not opted out. */
export const textAddress = (p: Patient, channel: TextChannel): string | null => (channel === 'sms' ? (p.contact.sms ? p.phone : null) : p.contact.email ? p.email : null);

const WEBCHAT_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** A visitor's chat address, `wc_` and 22 characters, as the site's chat makes them; the same key gives the same visitor. */
export function webchatAddress(...key: (string | number)[]): string {
  let out = 'wc_';
  for (let i = 0; i < 22; i++) out += WEBCHAT_ALPHABET[deriveSeed('webchat', ...key, i) % 64];
  return out;
}

export const threadKey = (channel: Channel, address: string): string => `${channel}:${address}`;

export interface Thread {
  channel: Channel;
  address: string;
  patient_id: string | null;
}

export function staffFor(ctx: HistoryContext, teamKey: string | null, rng: Random): { team: string; staff: number } | null {
  const named = ctx.teams.find((t) => t.key === teamKey && t.staff_ids.length > 0);
  const team = named ?? ctx.teams.find((t) => t.staff_ids.length > 0);
  return team ? { team: team.key, staff: rng.pick(team.staff_ids) } : null;
}

// ───────────── actions ─────────────

type DistributiveOmit<T, K extends keyof HistoryAction> = T extends unknown ? Omit<T, K> : never;
export type ActionBody = DistributiveOmit<HistoryAction, 'at' | 'episode'>;

/** The actions of one episode, collected in any order and handed back sorted by time (ties keep the order added). */
export class Acts {
  readonly list: HistoryAction[] = [];
  constructor(readonly episode: string) {}
  add(at: Date | number, body: ActionBody): void {
    this.list.push({ at: typeof at === 'number' ? new Date(at) : at, episode: this.episode, ...body } as HistoryAction);
  }
}

export const sortByTime = (list: HistoryAction[]): HistoryAction[] => list.sort((a, b) => a.at.getTime() - b.at.getTime());

/**
 * One exchange on a thread: the patient writes, the assistant takes a turn and answers. Times are ms; the answer's time
 * is returned. A `call_turn` exchange is a spoken one.
 */
export function exchange(
  a: Acts,
  at: number,
  th: Thread,
  say: { patient: string; assistant: string; scenario: string | null; outcome: 'replied' | 'drafted' | 'handed_off'; call?: boolean },
  rng: Random,
): number {
  const call = say.call ? ({ call_turn: true } as const) : {};
  a.add(at, { kind: 'inbound', channel: th.channel, address: th.address, patient_id: th.patient_id, text: say.patient, ...call });
  const latency = rng.int(1200, 9000);
  a.add(at + 1000, { kind: 'turn', scenario_key: say.scenario, outcome: say.outcome, latency_ms: latency });
  const answered = at + 1000 + latency;
  if (say.assistant !== '') a.add(answered, { kind: 'outbound', author: ASSISTANT, text: say.assistant, ...call });
  return answered;
}

// ───────────── bookings: which part writes each, and on which thread ─────────────

export type RoutePart = 'episodes' | 'calls' | 'workflows' | 'fills';

export interface BookingRoute {
  booking: HistoryBooking;
  part: RoutePart;
  /** the practice day and minute the booking was made */
  day: LocalDate;
  minute: number;
  thread: Thread;
  /** the scenario key, `wf:<recall key>`, `cancellation_fill` or `online_booking` */
  via: string;
  /** the scenario that answered, when the booking is the assistant's */
  scenario_key: string | null;
  patient: Patient;
  /** a recall text that went out before the booking: the practice minute and the workflow */
  recall?: { send_minute: number; workflow: { id: number; key: string; version: number } };
}

export interface Routes {
  all: BookingRoute[];
  byDay: Map<LocalDate, BookingRoute[]>;
  /** thread key to the practice day numbers a booking's episode holds it for */
  held: Map<string, number[]>;
}

const BOOKING_SCENARIOS: Partial<Record<HistoryBooking['type'], readonly string[]>> = {
  new_patient_exam: ['new_patient_intake'],
  prophy: ['recall_reply'],
  perio_maint: ['recall_reply'],
  emergency: ['emergency_broken_tooth'],
};
const OTHER_BOOKING_SCENARIOS = ['treatment_followup', 'reschedule'];

/** The enabled scenario a booking of this type is made through; null when the install has none to name. */
function scenarioFor(ctx: HistoryContext, type: HistoryBooking['type']): string | null {
  const wanted = BOOKING_SCENARIOS[type] ?? OTHER_BOOKING_SCENARIOS;
  const have = new Set(ctx.scenarios.map((s) => s.key));
  return wanted.find((k) => have.has(k)) ?? ctx.scenarios.find((s) => s.policy === 'auto')?.key ?? null;
}

export function workflowOf(ctx: HistoryContext, kind: CadenceKind): { id: number; key: string; version: number } | null {
  const found = ctx.workflows.filter((w) => w.kind === kind).sort((a, b) => a.id - b.id)[0];
  return found ? { id: found.id, key: found.key, version: found.version } : null;
}

/** A thread may start an episode on `day` unless a booking's episode already holds it on that day or the one beside it. */
export function threadFree(held: Map<string, number[]>, key: string, day: number): boolean {
  return !(held.get(key) ?? []).some((d) => Math.abs(d - day) < 2);
}

const cache = new WeakMap<HistoryContext, Routes>();

/**
 * Where every booking lands, worked out once per context: a part, a thread and a via. A booking takes its first choice
 * whose thread is free that day; a chat visitor is always free, so every booking has a place. Pure: the choices come
 * from `deriveSeed` over the seed and the appointment id, and the same context always gives the same routes.
 */
export function routesOf(ctx: HistoryContext): Routes {
  const hit = cache.get(ctx);
  if (hit) return hit;
  const patients = new Map(ctx.patients.map((p) => [p.id, p]));
  const recall = workflowOf(ctx, 'recall');
  const held = new Map<string, number[]>();
  const all: BookingRoute[] = [];
  const hold = (th: Thread, day: number): void => {
    const key = threadKey(th.channel, th.address);
    held.set(key, [...(held.get(key) ?? []), day]);
  };
  const usable = (th: Thread, day: number): boolean => !ctx.takenAddresses.has(threadKey(th.channel, th.address)) && threadFree(held, threadKey(th.channel, th.address), day);

  for (const b of ctx.bookings) {
    const p = patients.get(b.patient_id);
    if (!p) continue;
    const day = practiceDay(b.created_at);
    const minute = minuteOfDay(new Date(b.created_at));
    const n = dayNumber(day);
    const roll = (k: string): number => deriveSeed(ctx.seed, k, b.appointment_id) % 1000;
    const scenario = scenarioFor(ctx, b.type);
    const hours = hoursOn(ctx.profile, day);
    const inHours = hours !== null && minute >= hours.open && minute < hours.close;
    const thread = (channel: Channel, address: string | null): Thread | null => (address === null ? null : { channel, address, patient_id: p.id });
    const smsOrEmail = (): Thread | null => thread('sms', textAddress(p, 'sms')) ?? thread('email', textAddress(p, 'email'));
    const webchat = (): Thread => ({ channel: 'webchat', address: webchatAddress(ctx.seed, b.appointment_id), patient_id: p.id });

    const base = { booking: b, day, minute, patient: p };
    let route: BookingRoute | null = null;
    if (b.booked_by === 'online') {
      const th = thread('sms', textAddress(p, 'sms'));
      if (th && usable(th, n)) route = { ...base, part: 'episodes', thread: th, via: 'online_booking', scenario_key: null };
    } else if (recall && (b.type === 'prophy' || b.type === 'perio_maint') && hours && minute >= hours.open + 75 && roll('recall') < 900) {
      // The text went out in open hours, an hour or more before the booking, or earlier in the day when the booking is late
      const th = smsOrEmail();
      if (th && usable(th, n)) {
        const lag = 60 + (deriveSeed(ctx.seed, 'send', b.appointment_id) % 90);
        const room = Math.max(1, hours.close - 90 - (hours.open + 30));
        const send_minute = minute < hours.close ? Math.max(hours.open + 15, minute - lag) : hours.open + 30 + (deriveSeed(ctx.seed, 'send', b.appointment_id) % room);
        route = { ...base, part: 'workflows', thread: th, via: `wf:${recall.key}`, scenario_key: scenario, recall: { send_minute, workflow: recall } };
      }
    } else if (inHours && hours && minute >= hours.open + 45 && roll('fill') < 220) {
      const th = thread('sms', textAddress(p, 'sms'));
      if (th && usable(th, n)) route = { ...base, part: 'fills', thread: th, via: 'cancellation_fill', scenario_key: null };
    } else if (roll('call') < 270) {
      const th = thread('voice', p.phone);
      if (th && usable(th, n)) route = { ...base, part: 'calls', thread: th, via: scenario ?? 'assistant', scenario_key: scenario };
    }
    if (route === null) {
      const choice = roll('channel');
      const wanted: (Thread | null)[] = choice < 650 ? [thread('sms', textAddress(p, 'sms'))] : choice < 800 ? [thread('email', textAddress(p, 'email'))] : [];
      const th = wanted.find((t): t is Thread => t !== null && usable(t, n)) ?? webchat();
      route = { ...base, part: 'episodes', thread: th, via: b.booked_by === 'online' ? 'online_booking' : (scenario ?? 'assistant'), scenario_key: b.booked_by === 'online' ? null : scenario };
    }
    hold(route.thread, n);
    all.push(route);
  }
  const byDay = new Map<LocalDate, BookingRoute[]>();
  for (const r of all) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const out = { all, byDay, held };
  cache.set(ctx, out);
  return out;
}

/** The patients whose own text thread may start an episode on `day` for a planner's bucket, with a thread that is free. */
export function textCandidates(ctx: HistoryContext, day: LocalDate, buckets: readonly number[], used: Set<string>): { patient: Patient; channel: TextChannel; address: string }[] {
  const n = dayNumber(day);
  const { held } = routesOf(ctx);
  const out: { patient: Patient; channel: TextChannel; address: string }[] = [];
  for (const p of ctx.patients) {
    if (cohortOf(p.id) !== n % 3 || !buckets.includes(bucketOf(p.id)) || used.has(p.id)) continue;
    for (const channel of ['sms', 'email'] as const) {
      const address = textAddress(p, channel);
      if (address === null) continue;
      const key = threadKey(channel, address);
      if (ctx.takenAddresses.has(key) || !threadFree(held, key, n)) continue;
      out.push({ patient: p, channel, address });
    }
  }
  return out;
}
