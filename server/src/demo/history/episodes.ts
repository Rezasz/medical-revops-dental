import { addDays, weekdayOf, type LocalDate } from '../../lib/time.js';
import { addBusinessMinutes } from '../../practice/hours.js';
import type { Priority } from '../../contracts.js';
import type { Random } from '../../lib/random.js';
import {
  ASSISTANT,
  Acts,
  afterHoursMinute,
  MINUTE_MS,
  SYSTEM,
  approvalMinutes,
  exchange,
  firstReplyMinutes,
  hoursOn,
  instantAt,
  isOpenMinute,
  minuteIn,
  routesOf,
  sortByTime,
  staffFor,
  textCandidates,
  webchatAddress,
  weekShape,
  weekdayCount,
  type BookingRoute,
  type Thread,
} from './plan.js';
import { inboundText, onlineHold, replyText, yesText, type Lang } from './texts.js';
import {
  AFTER_HOURS_SHARE,
  EPISODES_PER_DAY,
  RESOLUTION,
  STAFF_INSIDE_PROMISE,
  WAITING_THREADS_DAYS,
  WAITING_THREADS_MAX,
} from './mix.js';
import type { HistoryAction, HistoryContext, HistoryPart } from './types.js';
import { whenLabel } from '../../actions/slots.js';

// The conversations part (FD-78): a practice day's patient episodes on text and chat threads. One episode is one
// patient writing, the assistant or staff answering, and the thread ending resolved. Every action of an episode falls
// inside its own practice day, so a day is a whole transaction and a later day never reaches back. Staff only answer
// while the practice is open: an episode that needs staff starts in open hours, with room to be answered late.
//
// Bookings the assistant or the online page made are episodes too, ending in `visit_booked` at the booking's own
// `created_at`. The thread each lands on, and which part writes it, come from `routesOf` (plan.ts).

type Kind = 'handoff' | 'draft' | 'assistant';

const EMERGENCY = /emergency/;

const SCENARIO_FALLBACK_TEAM = 'front_office';

const volume = (w: ReturnType<typeof weekdayOf>): number => (w === 'sat' ? EPISODES_PER_DAY.saturday : w === 'sun' ? EPISODES_PER_DAY.sunday : EPISODES_PER_DAY.weekday);

interface Episode {
  id: string;
  kind: Kind;
  thread: Thread;
  lang: Lang;
  /** practice minute the episode starts */
  minute: number;
  waiting: boolean;
}

/** What a day's counts are: bookings first, then hand-offs and drafts only where staff can answer, the assistant takes the rest. */
export function dayCounts(ctx: HistoryContext, day: LocalDate, booked: number): { n: number; handoff: number; draft: number; assistant: number; afterHours: number } {
  const hours = hoursOn(ctx.profile, day);
  const n = weekdayCount(day, EPISODES_PER_DAY);
  const shape = weekShape(ctx.profile, volume);
  const scale = hours !== null && shape.open > 0 ? shape.total / shape.open : 1;
  const staffed = hours !== null && ctx.teams.some((t) => t.staff_ids.length > 0);
  const rest = Math.max(0, n - booked);
  const handoff = staffed ? Math.min(rest, Math.round(n * RESOLUTION.handoff * scale)) : 0;
  const draft = staffed ? Math.min(rest - handoff, Math.round(n * RESOLUTION.draft * scale)) : 0;
  const assistant = rest - handoff - draft;
  // The share of the open days' episodes that arrive after hours, so that the whole week lands on the mix's share
  const rate = hours === null ? 1 : shape.open > 0 ? Math.min(1, Math.max(0, (AFTER_HOURS_SHARE * shape.total - shape.closed) / shape.open)) : 0;
  return { n, handoff, draft, assistant, afterHours: Math.round(n * rate) };
}

function pickScenario(ctx: HistoryContext, rng: Random, want: (s: HistoryContext['scenarios'][number]) => boolean): HistoryContext['scenarios'][number] | null {
  const pool = ctx.scenarios.filter(want);
  return pool.length > 0 ? rng.pick(pool) : null;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The staff answer to a promise: on time, or after it (then a sweep runs between the due time and the answer). */
function staffAnswer(ctx: HistoryContext, a: Acts, rng: Random, from: number, target: number, staff: number, text: string): number {
  const late = !rng.chance(STAFF_INSIDE_PROMISE);
  const due = addBusinessMinutes(new Date(from), target, ctx.profile).getTime();
  const at = late ? due + minuteIn(rng, 20, 80) * MINUTE_MS : from + (target <= 5 ? minuteIn(rng, 1, target - 1) : minuteIn(rng, 2, target - 1)) * MINUTE_MS;
  if (late) a.add(due + minuteIn(rng, 1, 3) * MINUTE_MS, { kind: 'sweep' });
  a.add(at, { kind: 'outbound', author: { kind: 'staff', id: staff }, text });
  return at;
}

function handoffEpisode(ctx: HistoryContext, day: LocalDate, e: Episode, rng: Random): HistoryAction[] {
  const a = new Acts(e.id);
  const scenario = pickScenario(ctx, rng, (s) => s.policy === 'human' || EMERGENCY.test(s.key)) ?? pickScenario(ctx, rng, () => true);
  const who = staffFor(ctx, scenario?.team_key ?? SCENARIO_FALLBACK_TEAM, rng);
  if (!who) return assistantEpisode(ctx, day, { ...e, kind: 'assistant' }, rng);
  const emergency = scenario !== null && EMERGENCY.test(scenario.key);
  const priority: Priority = emergency ? 'urgent' : who.team === 'clinical' ? 'high' : 'normal';
  const target = firstReplyMinutes(priority, who.team);
  const t0 = instantAt(day, e.minute, rng.int(0, 59)).getTime();
  const handedAt = exchange(a, t0, e.thread, { patient: inboundText(rng, scenario?.key ?? null, e.lang), assistant: replyText(rng, 'holding', e.lang), scenario: scenario?.key ?? null, outcome: 'handed_off' }, rng);
  a.add(handedAt, { kind: 'event', type: 'handoff', detail: { team: who.team, via: emergency ? 'card:emergency' : (scenario?.key ?? 'no_scenario') }, actor: ASSISTANT, priority });
  const repliedAt = staffAnswer(ctx, a, rng, handedAt, target, who.staff, replyText(rng, 'staff', e.lang));
  a.add(repliedAt + minuteIn(rng, 3, 15) * MINUTE_MS, { kind: 'resolve', actor: { kind: 'staff', id: who.staff } });

  // A money hand-off books a callback with Billing, done on the next open day (as FD-32's callbacks are)
  const phone = e.thread.channel === 'sms' ? e.thread.address : (ctx.patients.find((p) => p.id === e.thread.patient_id)?.phone ?? null);
  if (who.team === 'billing' && phone !== null) {
    let next = addDays(day, 1);
    while (hoursOn(ctx.profile, next) === null && next <= ctx.to) next = addDays(next, 1);
    const h = hoursOn(ctx.profile, next);
    if (h !== null && next <= ctx.to) {
      const at = instantAt(next, minuteIn(rng, h.open + 30, h.open + 240), rng.int(0, 59)).getTime();
      a.add(repliedAt + 1000, {
        kind: 'row',
        table: 'callbacks',
        values: {
          source: 'staff',
          team_key: who.team,
          at: iso(at),
          patient_id: e.thread.patient_id,
          phone,
          state: 'done',
          outcome: rng.pick(['reached', 'reached', 'reached', 'no_answer', 'voicemail']),
          note_state: 'written',
          outcome_note_state: 'written',
          done_by: who.staff,
          updated_at: iso(at + minuteIn(rng, 4, 12) * MINUTE_MS),
        },
      });
    }
  }
  return a.list;
}

function draftEpisode(ctx: HistoryContext, day: LocalDate, e: Episode, rng: Random): HistoryAction[] {
  const a = new Acts(e.id);
  const scenario = pickScenario(ctx, rng, (s) => s.policy === 'draft') ?? pickScenario(ctx, rng, () => true);
  const who = staffFor(ctx, scenario?.team_key ?? SCENARIO_FALLBACK_TEAM, rng);
  if (!who) return assistantEpisode(ctx, day, { ...e, kind: 'assistant' }, rng);
  const t0 = instantAt(day, e.minute, rng.int(0, 59)).getTime();
  const draft = replyText(rng, 'draft', e.lang);
  const draftedAt = exchange(a, t0, e.thread, { patient: inboundText(rng, scenario?.key ?? null, e.lang), assistant: '', scenario: scenario?.key ?? null, outcome: 'drafted' }, rng);
  a.add(draftedAt, { kind: 'draft', text: draft, approve_by: who.staff });
  // The approval is the draft's own text sent by the person who approves it
  const approvedAt = staffAnswer(ctx, a, rng, draftedAt, approvalMinutes(), who.staff, draft);
  a.add(approvedAt + minuteIn(rng, 2, 8) * MINUTE_MS, { kind: 'resolve', actor: { kind: 'staff', id: who.staff } });
  return a.list;
}

function assistantEpisode(ctx: HistoryContext, day: LocalDate, e: Episode, rng: Random): HistoryAction[] {
  const a = new Acts(e.id);
  const scenario = pickScenario(ctx, rng, (s) => s.policy === 'auto');
  const t0 = instantAt(day, e.minute, rng.int(0, 59)).getTime();
  const first = exchange(a, t0, e.thread, { patient: inboundText(rng, scenario?.key ?? null, e.lang), assistant: replyText(rng, e.waiting ? 'question' : 'answer', e.lang), scenario: scenario?.key ?? null, outcome: 'replied' }, rng);
  if (e.waiting) return a.list;
  let last = first;
  if (rng.chance(0.4)) {
    last = exchange(a, first + minuteIn(rng, 2, 20) * MINUTE_MS, e.thread, { patient: yesText(rng, e.lang), assistant: replyText(rng, 'followup', e.lang), scenario: scenario?.key ?? null, outcome: 'replied' }, rng);
  }
  a.add(last + minuteIn(rng, 1, 5) * MINUTE_MS, { kind: 'resolve', actor: ASSISTANT });
  return a.list;
}

/** A booking's episode: the patient asks, the assistant offers times, the patient picks, and the visit is booked at `created_at`. */
function bookingEpisode(ctx: HistoryContext, id: string, r: BookingRoute, rng: Random): HistoryAction[] {
  const a = new Acts(id);
  const b = r.booking;
  const lang = r.patient.lang;
  const created = new Date(b.created_at).getTime();
  const online = b.booked_by === 'online';
  const actor = online ? SYSTEM : ASSISTANT;
  const detail = { appointment_id: b.appointment_id, rescheduled: false, via: r.via };
  const label = whenLabel({ date: b.date, start: b.start }, lang);
  let last: number;
  if (online && r.thread.channel === 'sms') {
    // The booking page held the time and texted the number given; the patient's YES books it
    const held = created - minuteIn(rng, 1, 8) * MINUTE_MS;
    a.add(held, { kind: 'open', channel: 'sms', address: r.thread.address, patient_id: r.patient.id });
    a.add(held, { kind: 'outbound', author: SYSTEM, text: onlineHold(lang, label) });
    a.add(created - 20_000, { kind: 'inbound', channel: 'sms', address: r.thread.address, patient_id: r.patient.id, text: lang === 'es' ? 'SÍ' : 'YES' });
    a.add(created, { kind: 'event', type: 'visit_booked', detail, actor });
    a.add(created + 2000, { kind: 'outbound', author: SYSTEM, text: replyText(rng, 'booked', lang) });
    last = created + 2000;
  } else {
    const t0 = created - minuteIn(rng, 6, 12) * MINUTE_MS;
    exchange(a, t0, r.thread, { patient: inboundText(rng, r.scenario_key ?? 'new_patient_intake', lang), assistant: replyText(rng, 'slots', lang), scenario: r.scenario_key, outcome: 'replied' }, rng);
    a.add(created - 30_000, { kind: 'inbound', channel: r.thread.channel, address: r.thread.address, patient_id: r.thread.patient_id, text: yesText(rng, lang) });
    a.add(created - 29_000, { kind: 'turn', scenario_key: r.scenario_key, outcome: 'replied', latency_ms: rng.int(1500, 8000) });
    a.add(created, { kind: 'event', type: 'visit_booked', detail, actor });
    a.add(created + 2500, { kind: 'outbound', author: ASSISTANT, text: replyText(rng, 'booked', lang) });
    last = created + 2500;
  }
  a.add(last + minuteIn(rng, 1, 4) * MINUTE_MS, { kind: 'resolve', actor });
  return a.list;
}

function plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[] {
  const hours = hoursOn(ctx.profile, day);
  const booked = (routesOf(ctx).byDay.get(day) ?? []).filter((r) => r.part === 'episodes');
  const counts = dayCounts(ctx, day, booked.length);
  const out: HistoryAction[] = [];
  let seq = 0;
  const id = (): string => `ep:${day}:${String(seq++).padStart(3, '0')}`;

  for (const r of booked) out.push(...bookingEpisode(ctx, id(), r, rng));

  const afterHoursBooked = booked.filter((r) => !isOpenMinute(ctx.profile, day, r.minute)).length;
  // Waiting threads: assistant threads of the last days that wait on the patient and carry no promise
  const recent = day === ctx.to || day === addDays(ctx.to, -1);
  const waitingCap = Math.floor(WAITING_THREADS_MAX / WAITING_THREADS_DAYS);
  const afterHoursLeft = hours === null ? counts.assistant : Math.min(counts.assistant, Math.max(0, counts.afterHours - afterHoursBooked));

  const used = new Set<string>(booked.map((r) => r.patient.id));
  const candidates = rng.shuffle(textCandidates(ctx, day, [0, 1, 2], used));
  const thread = (): { thread: Thread; lang: Lang } => {
    const roll = rng.next();
    const want = roll < 0.6 ? 'sms' : roll < 0.7 ? 'email' : null;
    const i = want === null ? -1 : candidates.findIndex((c) => c.channel === want && !used.has(c.patient.id));
    if (want !== null && i >= 0) {
      const c = candidates[i] as (typeof candidates)[number];
      used.add(c.patient.id);
      return { thread: { channel: c.channel, address: c.address, patient_id: c.patient.id }, lang: c.patient.lang };
    }
    const n = seq;
    return { thread: { channel: 'webchat', address: webchatAddress(ctx.seed, day, n), patient_id: null }, lang: rng.chance(0.2) ? 'es' : 'en' };
  };

  const afterWindow = (): number => afterHoursMinute(ctx.profile, day, rng);

  const make = (kind: Kind, minute: number, waiting: boolean): void => {
    const t = thread();
    const e: Episode = { id: id(), kind, thread: t.thread, lang: t.lang, minute, waiting };
    out.push(...(kind === 'handoff' ? handoffEpisode(ctx, day, e, rng) : kind === 'draft' ? draftEpisode(ctx, day, e, rng) : assistantEpisode(ctx, day, e, rng)));
  };

  if (hours !== null) {
    // Leave room before closing for a late answer: a breach is an answer after the due time, and still the same day
    for (let i = 0; i < counts.handoff; i++) make('handoff', minuteIn(rng, hours.open, hours.close - 120), false);
    for (let i = 0; i < counts.draft; i++) make('draft', minuteIn(rng, hours.open, hours.close - 120), false);
  }
  let waiting = recent ? waitingCap : 0;
  for (let i = 0; i < counts.assistant; i++) {
    const after = i < afterHoursLeft;
    const minute = after ? afterWindow() : hours !== null ? minuteIn(rng, hours.open, hours.close - 20) : afterWindow();
    const wait = waiting > 0;
    if (wait) waiting -= 1;
    make('assistant', minute, wait);
  }
  return sortByTime(out);
}

export const episodesPart: HistoryPart = { key: 'episodes', plan };
