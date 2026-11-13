import { callOutcome, type OutcomeFacts } from '../../calls/finish.js';
import type { CallOutcome, ConversationActor, Priority } from '../../contracts.js';
import type { AnsweredBy } from '../../integrations/contracts/mockVoice.js';
import type { Random } from '../../lib/random.js';
import { weekdayOf, type LocalDate } from '../../lib/time.js';
import { CALLS_PER_DAY, CALL_AGENT_SHARE, MIN_FREE_NUMBERS } from './mix.js';
import {
  ASSISTANT,
  Acts,
  MINUTE_MS,
  SYSTEM,
  afterHoursMinute,
  cohortOf,
  dayNumber,
  firstReplyMinutes,
  hoursOn,
  instantAt,
  minuteIn,
  routesOf,
  sortByTime,
  staffFor,
  threadFree,
  threadKey,
  webchatAddress,
  weekShape,
  weekdayCount,
  type BookingRoute,
  type Patient,
  type Thread,
} from './plan.js';
import { callGoodbye, callGreeting, inboundText, replyText, voicemailText, yesText, type Lang } from './texts.js';
import type { HistoryAction, HistoryContext, HistoryPart } from './types.js';

// The calls part (FD-78): a practice day's phone calls, on the caller's voice thread (the plan's note on past calls).
// Each is a `calls` row with `source: 'provider'` and `provider_call_id` `demo:<episode>`, the `call_started` and
// `call_ended` events, the spoken turns as `call_turn` messages when the agent answered, and the hand-off and
// `visit_booked` events the real paths write. The outcome is `callOutcome`'s, read from those same events: the row never
// states an outcome the events do not. A call the agent hands to staff is answered the same day, so a call that needs a
// person is placed in open hours; after hours the agent only answers, or books.

const volume = (w: ReturnType<typeof weekdayOf>): number => (w === 'sat' || w === 'sun' ? CALLS_PER_DAY.weekend : CALLS_PER_DAY.weekday);

/** Of the callers the planner does not know already, the share that is not in the mirror. */
const UNKNOWN_CALLER_SHARE = 0.2;

type Kind = 'agent_after' | 'agent_overflow' | 'desk';

/** What a day's calls are: those that book (their time is fixed), then the agent's, then the desk's. */
export function callCounts(ctx: HistoryContext, day: LocalDate, booked: number): { n: number; agentAfter: number; agentOverflow: number; desk: number } {
  const hours = hoursOn(ctx.profile, day);
  const n = weekdayCount(day, CALLS_PER_DAY);
  const rest = Math.max(0, n - booked);
  if (hours === null) return { n, agentAfter: rest, agentOverflow: 0, desk: 0 };
  const shape = weekShape(ctx.profile, volume);
  const share = shape.open > 0 ? Math.min(1, Math.max(0, (CALL_AGENT_SHARE * shape.total - shape.closed) / shape.open)) : 0;
  const agents = Math.min(rest, Math.max(0, Math.round(n * share) - booked));
  const agentAfter = Math.ceil(agents / 2);
  return { n, agentAfter, agentOverflow: agents - agentAfter, desk: rest - agents };
}

interface Caller {
  thread: Thread;
  lang: Lang;
  patient: Patient | null;
}

/** What a call is made of before it is written: its outcome facts, in the order the events will carry them. */
interface Shape {
  outcome: CallOutcome;
  answered_by: AnsweredBy | null;
  handled_by: 'agent' | 'staff' | null;
  end_reason: 'completed' | 'no_answer' | 'voicemail';
  /** hand-offs before the call ends, which `callOutcome` reads */
  handoff: { team: string; via: string; priority: Priority } | null;
  /** hand-off the end of the call itself makes, after `call_ended` (a voicemail, a missed call) */
  after: { via: 'voicemail' | 'missed_call' } | null;
  facts: OutcomeFacts;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const EMERGENCY = /emergency/;

/** The outcome of a non-booking call by its kind, drawn from the mix: only the agent in open hours, or the desk, may need a person. */
function shapeOf(ctx: HistoryContext, kind: Kind, rng: Random): Shape {
  const facts: OutcomeFacts = { direction: 'inbound', answered_by: null, handoff_vias: [], booked: false, rescheduled: false, new_patient: false, callback: false, forwarded: false, voicemail: false };
  const roll = rng.next();
  if (kind === 'desk') {
    if (roll < 0.78) return done({ ...facts, answered_by: 'desk' }, 'desk', 'staff', 'completed');
    if (roll < 0.9) return done({ ...facts, answered_by: null }, null, null, 'no_answer', { via: 'missed_call' });
    return done({ ...facts, answered_by: 'voicemail', voicemail: true }, 'voicemail', null, 'voicemail', { via: 'voicemail' });
  }
  const agent: OutcomeFacts = { ...facts, answered_by: 'agent' };
  if (kind === 'agent_after' || roll < 0.55) return done(agent, 'agent', 'agent', 'completed');
  if (roll < 0.86) {
    const human = ctx.scenarios.filter((s) => s.policy === 'human' && s.team_key !== null && !EMERGENCY.test(s.key));
    const s = human.length > 0 ? rng.pick(human) : null;
    const who = staffFor(ctx, s?.team_key ?? 'front_office', rng);
    if (who) {
      const via = s?.key ?? 'no_scenario';
      return done({ ...agent, handoff_vias: [via] }, 'agent', 'agent', 'completed', null, { team: who.team, via, priority: 'normal' });
    }
    return done(agent, 'agent', 'agent', 'completed');
  }
  if (roll < 0.92) {
    const who = staffFor(ctx, 'clinical', rng);
    if (who) return done({ ...agent, handoff_vias: ['card:emergency'] }, 'agent', 'agent', 'completed', null, { team: who.team, via: 'card:emergency', priority: 'urgent' });
    return done(agent, 'agent', 'agent', 'completed');
  }
  return done({ ...agent, answered_by: 'voicemail', voicemail: true }, 'voicemail', 'agent', 'voicemail', { via: 'voicemail' });
}

function done(
  facts: OutcomeFacts,
  answered_by: Shape['answered_by'],
  handled_by: Shape['handled_by'],
  end_reason: Shape['end_reason'],
  after: Shape['after'] = null,
  handoff: Shape['handoff'] = null,
): Shape {
  return { outcome: callOutcome(facts), answered_by, handled_by, end_reason, handoff, after, facts };
}

interface Built {
  actions: HistoryAction[];
}

/**
 * One call. `start` is the ring, in ms. For a booking call, `booking` fixes the time `visit_booked` is written at, and the
 * call is built around it.
 */
function callEpisode(
  ctx: HistoryContext,
  id: string,
  caller: Caller,
  start: number,
  s: Shape,
  after: boolean,
  rng: Random,
  booking: BookingRoute | null,
): Built {
  const a = new Acts(id);
  const lang = caller.lang;
  const th = caller.thread;
  const spoken = s.handled_by === 'agent';
  const turns = (ms: number, say: { patient: string; assistant: string; scenario: string | null }): number => {
    const answered = ms + 1000;
    a.add(ms, { kind: 'inbound', channel: 'voice', address: th.address, patient_id: th.patient_id, text: say.patient, call_turn: true });
    a.add(answered, { kind: 'turn', scenario_key: say.scenario, outcome: s.handoff ? 'handed_off' : 'replied', latency_ms: rng.int(900, 3500) });
    if (say.assistant !== '') a.add(answered + 2000, { kind: 'outbound', author: ASSISTANT, text: say.assistant, call_turn: true });
    return answered + 2500;
  };

  let end: number;
  const actions: { name: string; ok: boolean }[] = [];
  if (booking) {
    // Built backwards from the booking's own time: greeting, the ask, the times offered, the pick, the booking, goodbye
    const b = booking.booking;
    const created = new Date(b.created_at).getTime();
    start = created - minuteIn(rng, 150, 400) * 1000;
    end = created + minuteIn(rng, 20, 60) * 1000;
    if (b.type === 'new_patient_exam') actions.push({ name: 'register_new_patient', ok: true });
    actions.push({ name: 'find_slots', ok: true }, { name: 'book_slot', ok: true });
    a.add(start, { kind: 'open', channel: 'voice', address: th.address, patient_id: th.patient_id });
    a.add(start, { kind: 'row', table: 'calls', values: callRow(id, caller, s, after, start, end, rng, actions, b.appointment_id) });
    a.add(start, { kind: 'event', type: 'call_started', detail: { direction: 'inbound' }, actor: SYSTEM });
    a.add(start + 1000, { kind: 'outbound', author: ASSISTANT, text: callGreeting(lang), call_turn: true });
    turns(start + 6000, { patient: inboundText(rng, booking.scenario_key ?? 'new_patient_intake', lang), assistant: replyText(rng, 'slots', lang), scenario: booking.scenario_key });
    a.add(created - 12_000, { kind: 'inbound', channel: 'voice', address: th.address, patient_id: th.patient_id, text: yesText(rng, lang), call_turn: true });
    a.add(created - 11_000, { kind: 'turn', scenario_key: booking.scenario_key, outcome: 'replied', latency_ms: rng.int(900, 3500) });
    a.add(created, { kind: 'event', type: 'visit_booked', detail: { appointment_id: b.appointment_id, rescheduled: false, via: booking.via }, actor: ASSISTANT });
    a.add(created + 3000, { kind: 'outbound', author: ASSISTANT, text: `${replyText(rng, 'booked', lang)} ${callGoodbye(lang)}`, call_turn: true });
  } else {
    const length = spoken ? (s.end_reason === 'voicemail' ? minuteIn(rng, 20, 50) : minuteIn(rng, 70, 330)) : minuteIn(rng, 30, 300);
    end = start + length * 1000;
    a.add(start, { kind: 'open', channel: 'voice', address: th.address, patient_id: th.patient_id });
    a.add(start, { kind: 'row', table: 'calls', values: callRow(id, caller, s, after, start, end, rng) });
    a.add(start, { kind: 'event', type: 'call_started', detail: { direction: 'inbound' }, actor: SYSTEM });
    if (spoken) {
      a.add(start + 1000, { kind: 'outbound', author: ASSISTANT, text: callGreeting(lang), call_turn: true });
      if (s.end_reason === 'voicemail') {
        a.add(start + 8000, { kind: 'inbound', channel: 'voice', address: th.address, patient_id: th.patient_id, text: voicemailText(rng, lang), call_turn: true });
      } else {
        const key = s.handoff ? (s.handoff.via === 'card:emergency' ? 'emergency_broken_tooth' : s.handoff.via) : null;
        const t = turns(start + 6000, { patient: inboundText(rng, key, lang), assistant: replyText(rng, s.handoff ? 'holding' : 'answer', lang), scenario: key });
        if (rng.chance(0.5)) turns(t + 4000, { patient: yesText(rng, lang), assistant: callGoodbye(lang), scenario: key });
      }
    }
    if (s.handoff) a.add(Math.min(end - 2000, start + 9000), { kind: 'event', type: 'handoff', detail: { team: s.handoff.team, via: s.handoff.via }, actor: ASSISTANT, priority: s.handoff.priority });
  }
  a.add(end, { kind: 'event', type: 'call_ended', detail: { outcome: s.outcome }, actor: SYSTEM });

  // Who closes the thread: the person who answers a hand-off or a voicemail the same day, else the agent or the desk
  let resolvedBy: ConversationActor = ASSISTANT;
  let resolveAt = end + minuteIn(rng, 1, 3) * MINUTE_MS;
  const needsPerson = s.handoff ?? s.after;
  if (needsPerson) {
    const team = s.handoff?.team ?? 'front_office';
    const who = staffFor(ctx, team, rng);
    if (s.after) a.add(end + 1000, { kind: 'event', type: 'handoff', detail: { team: who?.team ?? team, via: s.after.via }, actor: SYSTEM });
    const priority = s.handoff?.priority ?? 'normal';
    const target = firstReplyMinutes(priority, who?.team ?? team);
    if (who) {
      resolvedBy = { kind: 'staff', id: who.staff };
      resolveAt = end + (priority === 'urgent' ? minuteIn(rng, 1, 4) : minuteIn(rng, 3, Math.max(4, target - 1))) * MINUTE_MS;
    }
  } else if (s.handled_by === 'staff') {
    const who = staffFor(ctx, 'front_office', rng);
    if (who) resolvedBy = { kind: 'staff', id: who.staff };
    else resolvedBy = SYSTEM;
  }
  a.add(resolveAt, { kind: 'resolve', actor: resolvedBy });
  return { actions: a.list };
}

/** The `calls` columns the planner knows; the writer adds the thread, the floors and the ceiling. */
function callRow(id: string, caller: Caller, s: Shape, after: boolean, start: number, end: number, rng: Random, actions: { name: string; ok: boolean }[] = [], appointment_id: string | null = null): Record<string, unknown> {
  const answeredAt = s.answered_by === null ? null : iso(start + rng.int(3, 12) * 1000);
  const facts = {
    appointment_id,
    rescheduled: false,
    callback_id: null,
    identity: caller.patient ? 'verified' : 'unknown',
    forwarded: false,
    ...(s.facts.voicemail ? { voicemail: true } : {}),
  };
  return {
    provider_call_id: `demo:${id}`,
    direction: 'inbound',
    after_hours: after ? 1 : 0,
    coverage: s.handled_by === 'agent' ? (after ? 'after_hours' : 'overflow') : null,
    state: 'ended',
    answered_by: s.answered_by,
    handled_by: s.handled_by,
    end_reason: s.end_reason,
    outcome: s.outcome,
    patient_id: caller.patient?.id ?? null,
    handoff_team: s.handoff?.team ?? null,
    handoff_via: s.handoff?.via ?? null,
    facts: JSON.stringify(facts),
    // what the agent did, as the record keeps it: [{ name, ok }]
    actions: JSON.stringify(actions),
    started_at: iso(start),
    answered_at: answeredAt,
    ended_at: iso(end),
    duration_s: Math.round((end - start) / 1000),
  };
}

/** An unknown caller, when the free numbers are too few, writes on the site's chat instead. */
function chatInstead(ctx: HistoryContext, day: LocalDate, id: string, minute: number, rng: Random): HistoryAction[] {
  const a = new Acts(id);
  const lang: Lang = rng.chance(0.2) ? 'es' : 'en';
  const th: Thread = { channel: 'webchat', address: webchatAddress(ctx.seed, day, id), patient_id: null };
  const t0 = instantAt(day, minute, rng.int(0, 59)).getTime();
  a.add(t0, { kind: 'inbound', channel: 'webchat', address: th.address, patient_id: null, text: inboundText(rng, null, lang) });
  a.add(t0 + 1000, { kind: 'turn', scenario_key: null, outcome: 'replied', latency_ms: rng.int(1200, 6000) });
  a.add(t0 + 5000, { kind: 'outbound', author: ASSISTANT, text: replyText(rng, 'answer', lang) });
  a.add(t0 + minuteIn(rng, 2, 5) * MINUTE_MS, { kind: 'resolve', actor: ASSISTANT });
  return a.list;
}

function plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[] {
  const hours = hoursOn(ctx.profile, day);
  const n = dayNumber(day);
  const { byDay, held } = routesOf(ctx);
  const booked = (byDay.get(day) ?? []).filter((r) => r.part === 'calls');
  const counts = callCounts(ctx, day, booked.length);
  const out: HistoryAction[] = [];
  let seq = 0;
  const id = (): string => `call:${day}:${String(seq++).padStart(3, '0')}`;

  const usedPatients = new Set<string>(booked.map((r) => r.patient.id));
  const known = rng.shuffle(
    ctx.patients.filter((p) => {
      if (p.phone === null || cohortOf(p.id) !== n % 3 || usedPatients.has(p.id)) return false;
      const key = threadKey('voice', p.phone);
      return !ctx.takenAddresses.has(key) && threadFree(held, key, n);
    }),
  );
  // An invented caller is on a number free that day: a number is used at most every third day, so its thread is spaced
  const freeToday = ctx.freeNumbers.filter((num, i) => (n + i) % 3 === 0 && !ctx.takenAddresses.has(threadKey('voice', num)));
  const chatOnly = ctx.freeNumbers.length < MIN_FREE_NUMBERS;
  let unknown = 0;

  for (const r of booked) {
    const caller: Caller = { thread: r.thread, lang: r.patient.lang, patient: r.patient };
    const s = done({ direction: 'inbound', answered_by: 'agent', handoff_vias: [], booked: true, rescheduled: false, new_patient: r.booking.type === 'new_patient_exam', callback: false, forwarded: false, voicemail: false }, 'agent', 'agent', 'completed');
    const after = !(hours !== null && r.minute >= hours.open && r.minute < hours.close);
    out.push(...callEpisode(ctx, id(), caller, new Date(r.booking.created_at).getTime(), s, after, rng, r).actions);
  }

  const kinds: Kind[] = [...Array<Kind>(counts.agentAfter).fill('agent_after'), ...Array<Kind>(counts.agentOverflow).fill('agent_overflow'), ...Array<Kind>(counts.desk).fill('desk')];
  for (const kind of kinds) {
    const minute =
      kind === 'agent_after' ? afterHoursMinute(ctx.profile, day, rng) : hours !== null ? minuteIn(rng, hours.open, hours.close - (kind === 'desk' ? 30 : 60)) : afterHoursMinute(ctx.profile, day, rng);
    const wantsUnknown = kind !== 'desk' && rng.chance(UNKNOWN_CALLER_SHARE);
    let caller: Caller | null = null;
    if (wantsUnknown) {
      if (chatOnly) {
        out.push(...chatInstead(ctx, day, id(), minute, rng));
        continue;
      }
      const num = freeToday[unknown++];
      if (num !== undefined) caller = { thread: { channel: 'voice', address: num, patient_id: null }, lang: rng.chance(0.2) ? 'es' : 'en', patient: null };
    }
    if (caller === null) {
      const p = known.pop();
      if (!p) continue;
      caller = { thread: { channel: 'voice', address: p.phone as string, patient_id: p.id }, lang: p.lang, patient: p };
    }
    const s = shapeOf(ctx, kind, rng);
    out.push(...callEpisode(ctx, id(), caller, instantAt(day, minute, rng.int(0, 59)).getTime(), s, kind === 'agent_after', rng, null).actions);
  }
  return sortByTime(out);
}

export const callsPart: HistoryPart = { key: 'calls', plan };
