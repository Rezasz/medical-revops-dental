import type { CadenceKind } from '../../contracts.js';
import { createRandom, deriveSeed, type Random } from '../../lib/random.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { RECALL_BOOKING_SHARE, WORKFLOW_REPLY_SHARE, WORKFLOW_SENDS_PER_WEEKDAY } from './mix.js';
import {
  ASSISTANT,
  Acts,
  MINUTE_MS,
  dayNumber,
  exchange,
  hoursOn,
  instantAt,
  minuteIn,
  routesOf,
  sortByTime,
  textAddress,
  textCandidates,
  workflowOf,
  type BookingRoute,
  type Patient,
  type TextChannel,
} from './plan.js';
import { inboundText, replyText, workflowReply, workflowText, yesText, type Lang } from './texts.js';
import type { HistoryAction, HistoryContext, HistoryPart } from './types.js';

// The workflows part (FD-78): a practice day's cadence sends, as `workflow_runs` and one `workflow_run_steps` row each,
// every run ended. A run's `audience_ref` is `demo:<n>` (the day number times 100, plus its place in the day), so it
// never meets a live enrolment. A quarter of the sends are answered: only those open a thread, since a send nobody
// answers leaves no conversation, as a real one does not need one either. A recall send that a booking follows is a
// booking the assistant made, so its `visit_booked` event says `wf:<recall key>` as its via.
//
// Sends go out in open hours only, on the channel the patient allows: the text, or the email, never one whose contact
// flag is off or whose address opted out.

const GOAL: Record<string, 'booked' | 'paid' | 'treatment_scheduled' | 'review_left'> = {
  recall: 'booked',
  reactivation: 'booked',
  no_show: 'booked',
  treatment: 'treatment_scheduled',
  balance: 'paid',
  review: 'review_left',
};

/** The scenario an answer to a send is taken by, when the install has it enabled and the assistant alone answers it. */
const REPLY_SCENARIO: Record<string, string> = {
  recall: 'recall_reply',
  reactivation: 'recall_reply',
  no_show: 'missed_visit',
  treatment: 'treatment_followup',
  review: 'review_feedback',
  balance: 'balance_reply',
};

/** The share of review sends whose patient left a review (a staff member linked one) before the anchor. */
const REVIEW_LEFT_SHARE = 0.15;

const iso = (ms: number): string => new Date(ms).toISOString();

interface Send {
  kind: CadenceKind;
  workflow: { id: number; key: string; version: number };
  patient: Patient;
  channel: TextChannel;
  address: string;
  /** a conversation opened for the answer, or null */
  reply: boolean;
  booking: BookingRoute | null;
  minute: number;
}

function replyScenario(ctx: HistoryContext, kind: CadenceKind): string | null {
  const key = REPLY_SCENARIO[kind];
  const s = key === undefined ? undefined : ctx.scenarios.find((x) => x.key === key);
  return s !== undefined && s.policy === 'auto' ? s.key : null;
}

function sendEpisode(ctx: HistoryContext, day: LocalDate, k: number, s: Send, rng: Random): HistoryAction[] {
  const id = `wf:${day}:${String(k).padStart(2, '0')}`;
  const a = new Acts(id);
  const lang: Lang = s.patient.lang;
  const sendAt = instantAt(day, s.minute, rng.int(0, 59)).getTime();
  const text = workflowText(rng, s.kind, lang, s.patient.first_name);
  const goal = GOAL[s.kind] ?? null;
  const replyAt = s.booking ? new Date(s.booking.booking.created_at).getTime() - minuteIn(rng, 4, 10) * MINUTE_MS : sendAt + minuteIn(rng, 10, 180) * MINUTE_MS;

  let end = sendAt + 2 * MINUTE_MS;
  let state: 'completed' | 'exited' = 'completed';
  let exit: string = 'exhausted';
  let goalRef: string | null = null;
  let goalAt: string | null = null;
  let repliedAt: string | null = null;

  if (s.reply) {
    a.add(sendAt, { kind: 'open', channel: s.channel, address: s.address, patient_id: s.patient.id });
    a.add(sendAt, { kind: 'outbound', author: { kind: 'workflow', key: s.workflow.key }, text });
    const scenario = s.booking ? s.booking.scenario_key : replyScenario(ctx, s.kind);
    const th = { channel: s.channel, address: s.address, patient_id: s.patient.id };
    if (s.booking) {
      const b = s.booking.booking;
      const created = new Date(b.created_at).getTime();
      exchange(a, replyAt, th, { patient: inboundText(rng, scenario ?? 'recall_reply', lang), assistant: replyText(rng, 'slots', lang), scenario, outcome: 'replied' }, rng);
      a.add(created - 30_000, { kind: 'inbound', ...th, text: yesText(rng, lang) });
      a.add(created - 29_000, { kind: 'turn', scenario_key: scenario, outcome: 'replied', latency_ms: rng.int(1500, 8000) });
      a.add(created, { kind: 'event', type: 'visit_booked', detail: { appointment_id: b.appointment_id, rescheduled: false, via: s.booking.via }, actor: ASSISTANT });
      a.add(created + 2500, { kind: 'outbound', author: ASSISTANT, text: replyText(rng, 'booked', lang) });
      end = created + 2500 + minuteIn(rng, 1, 4) * MINUTE_MS;
      state = 'exited';
      exit = 'booked';
      goalRef = b.appointment_id;
      goalAt = b.created_at;
      repliedAt = iso(replyAt);
    } else {
      const answered = exchange(a, replyAt, th, { patient: workflowReply(rng, lang), assistant: replyText(rng, 'answer', lang), scenario, outcome: 'replied' }, rng);
      end = answered + minuteIn(rng, 1, 5) * MINUTE_MS;
      state = 'exited';
      exit = 'replied';
      repliedAt = iso(replyAt);
    }
    a.add(end, { kind: 'resolve', actor: ASSISTANT });
  }

  // A review goal is met as a live run records it (reachGoal): the goal's time and a reference to the review. The draw is its own,
  // derived from the seed and the episode, so it moves no other draw of the plan. A run still going at the send (nobody answered)
  // ends on the goal; an answered run had ended already, and its goal is credited after it, as attribution does. No `review_links`
  // row stands behind the reference: history leaves links out (reputation.ts), as a link is a staff member's own pick.
  let touchedAt = end;
  if (s.kind === 'review') {
    const draw = createRandom(deriveSeed(ctx.seed, 'workflows', 'review_left', id));
    if (draw.chance(REVIEW_LEFT_SHARE)) {
      const met = end + minuteIn(draw, 20, 600) * MINUTE_MS;
      if (met < ctx.anchor.getTime()) {
        goalAt = iso(met);
        goalRef = `review:${dayNumber(day) * 100 + k}`;
        touchedAt = met;
        if (!s.reply) {
          end = met;
          state = 'exited';
          exit = 'review_left';
        }
      }
    }
  }

  const run: Record<string, unknown> = {
    workflow_id: s.workflow.id,
    subject_kind: 'patient',
    subject_id: s.patient.id,
    patient_id: s.patient.id,
    audience_ref: `demo:${dayNumber(day) * 100 + k}`,
    anchor: day,
    rank: 0,
    state,
    next_step_id: null,
    last_step_id: 's1',
    last_offset: 0,
    next_due_at: null,
    first_due_at: iso(sendAt),
    claimed_by: null,
    claim_until: null,
    exit_reason: exit,
    goal,
    goal_ref: goalRef,
    goal_at: goalAt,
    last_sent_at: iso(sendAt),
    replied_at: repliedAt,
    checked_at: iso(touchedAt),
    updated_at: iso(touchedAt),
    ended_at: iso(end),
  };
  const step: Record<string, unknown> = {
    step_id: 's1',
    version: s.workflow.version,
    attempt: 1,
    kind: 'message',
    channel: s.channel,
    client_ref: `demo:${dayNumber(day) * 100 + k}:s1:1`,
    outcome: 'sent',
    reason: null,
    item_id: null,
    at: iso(sendAt),
  };
  // The thread's outbound is written first, so the step can name its message; a send nobody answers has no thread
  a.add(sendAt + 1000, { kind: 'row', table: 'workflow_runs', values: run });
  a.add(sendAt + 1000, { kind: 'row', table: 'workflow_run_steps', values: step });
  return a.list;
}

const recallPlans = new WeakMap<HistoryContext, Map<LocalDate, number>>();

/**
 * The recall sends of one open day. The window's total follows the supply: `round(R / RECALL_BOOKING_SHARE)`, R being
 * the window's recall-routed bookings, so the share that book holds at 18 % whatever the mirror offers. They are spread
 * evenly over the open days, at most the weekday cap a day, and never fewer than that day's own routed bookings. It
 * reads the context alone, so planning one day gives what planning the days before it does.
 */
function recallSendsOn(ctx: HistoryContext, day: LocalDate, routed: number): number {
  let plans = recallPlans.get(ctx);
  if (!plans) {
    const made = new Map<LocalDate, number>();
    const open: LocalDate[] = [];
    for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) if (hoursOn(ctx.profile, d) !== null) open.push(d);
    const total = Math.round(routesOf(ctx).all.filter((r) => r.part === 'workflows').length / RECALL_BOOKING_SHARE);
    open.forEach((d, i) => made.set(d, Math.min(WORKFLOW_SENDS_PER_WEEKDAY.recall, Math.floor((total * (i + 1)) / open.length) - Math.floor((total * i) / open.length))));
    recallPlans.set(ctx, made);
    plans = made;
  }
  return Math.max(plans.get(day) ?? 0, routed);
}

function plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[] {
  const hours = hoursOn(ctx.profile, day);
  if (hours === null) return [];
  const recallRoutes = (routesOf(ctx).byDay.get(day) ?? []).filter((r) => r.part === 'workflows');
  const used = new Set<string>(recallRoutes.map((r) => r.patient.id));
  const out: HistoryAction[] = [];
  let k = 0;

  const sends: Send[] = [];
  for (const r of recallRoutes) {
    const wf = r.recall?.workflow;
    if (!wf) continue;
    sends.push({ kind: 'recall', workflow: wf, patient: r.patient, channel: r.thread.channel as TextChannel, address: r.thread.address, reply: true, booking: r, minute: r.recall?.send_minute ?? hours.open + 30 });
  }

  const candidates = rng.shuffle(textCandidates(ctx, day, [3], used));
  const kinds = Object.keys(WORKFLOW_SENDS_PER_WEEKDAY) as (keyof typeof WORKFLOW_SENDS_PER_WEEKDAY)[];
  for (const kind of kinds) {
    const wf = workflowOf(ctx, kind);
    if (!wf) continue;
    const want = kind === 'recall' ? recallSendsOn(ctx, day, recallRoutes.length) - recallRoutes.length : WORKFLOW_SENDS_PER_WEEKDAY[kind];
    for (let i = 0; i < want; i++) {
      const wantsReply = rng.chance(WORKFLOW_REPLY_SHARE);
      let patient: Patient | null = null;
      let channel: TextChannel = 'sms';
      let address: string | null = null;
      let reply = false;
      if (wantsReply) {
        const j = candidates.findIndex((c) => !used.has(c.patient.id));
        if (j >= 0) {
          const c = candidates.splice(j, 1)[0] as (typeof candidates)[number];
          patient = c.patient;
          channel = c.channel;
          address = c.address;
          reply = true;
        }
      }
      for (let tries = 0; patient === null && tries < 12; tries++) {
        const p = rng.pick(ctx.patients);
        if (used.has(p.id)) continue;
        const sms = textAddress(p, 'sms');
        const email = textAddress(p, 'email');
        if (sms === null && email === null) continue;
        patient = p;
        channel = sms !== null ? 'sms' : 'email';
        address = sms ?? email;
      }
      if (patient === null || address === null) continue;
      used.add(patient.id);
      sends.push({ kind, workflow: wf, patient, channel, address, reply, booking: null, minute: minuteIn(rng, hours.open + 30, hours.close - 90) });
    }
  }

  for (const s of sends) out.push(...sendEpisode(ctx, day, k++, s, rng));
  return sortByTime(out);
}

export const workflowsPart: HistoryPart = { key: 'workflows', plan };
