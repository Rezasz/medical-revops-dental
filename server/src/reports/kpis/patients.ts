// The patient KPIs (FD-80): who the assistant brought in, and how the recall and treatment work is going. The bookings
// and the scenario of a conversation have no earlier function, so they are counted here; the rest read the functions that
// count them (callStats, workflowSummary, the daily reports, FD-49's funnel).

import { CATCH_ALL_SCENARIO, PRACTICE_TIME_ZONE, type TreatmentListBody } from '../../contracts.js';
import { callStats } from '../../calls/read.js';
import type { Db } from '../../db/core.js';
import { latestReport } from '../../dailyReports/store.js';
import { SCREENING_SCENARIO } from '../../assistant/screening.js';
import { localParts } from '../../lib/time.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { workflowSummary } from '../../workflows/live.js';
import { recallDue } from '../../workflows/audiences/recallDue.js';
import { membersOf } from '../../workflows/lifecycle.js';
import type { Episode } from '../episodes.js';
import type { KpiDef } from './registry.js';
import { episodesIn, funnelIn, okValue, ratio, unavailable } from './values.js';

const DAY_MS = 86_400_000;
const NEW_PATIENT_SCENARIO = 'new_patient_intake';
const NEW_PATIENT_BOOKING_DAYS = 14;
const EMERGENCY_BOOKING_DAYS = 2;

// An episode's first assistant turn that named a scenario other than the catch-all (FD-170), which answers greetings
// and the like before the scenario the episode is about. The turns are read from the conversations' first start on.
const TURNS_SQL = `SELECT conversation_id, started_at, scenario_key FROM assistant_turns
   WHERE conversation_id IN (SELECT value FROM json_each(?)) AND scenario_key IS NOT NULL AND scenario_key <> '${CATCH_ALL_SCENARIO}'
     AND started_at >= ? ORDER BY id`;
// A booked visit, not a move: FD-31's `rescheduled` flag is false.
const BOOKINGS_SQL = `SELECT conversation_id, at FROM conversation_events
   WHERE conversation_id IN (SELECT value FROM json_each(?)) AND type = 'visit_booked' AND at >= ? AND json_extract(detail, '$.rescheduled') = 0
   ORDER BY id`;

function grouped<T extends { conversation_id: number }>(rows: readonly T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const row of rows) {
    const list = out.get(row.conversation_id);
    if (list) list.push(row);
    else out.set(row.conversation_id, [row]);
  }
  return out;
}

interface Journey {
  episode: Episode;
  /** the first scenario the assistant named inside the episode */
  scenario: string | null;
  /** the episode booked a visit from its start, before `days` had passed, and by `now` */
  booked: (days: number) => boolean;
}

/** Each episode with its first scenario and its bookings: two reads over all the episodes' conversations. */
function journeys(db: Db, eps: readonly Episode[], now: Date): Journey[] {
  if (eps.length === 0) return [];
  const ids = JSON.stringify([...new Set(eps.map((e) => e.conversation_id))]);
  const first = eps.reduce((a, e) => (e.start < a ? e.start : a), eps[0]!.start);
  const turns = grouped(db.prepare(TURNS_SQL).all(ids, first) as { conversation_id: number; started_at: string; scenario_key: string }[]);
  const bookings = grouped(db.prepare(BOOKINGS_SQL).all(ids, first) as { conversation_id: number; at: string }[]);
  return eps.map((episode) => {
    const inside = (at: string): boolean => at >= episode.start && (episode.end === null || at <= episode.end);
    const scenario = turns.get(episode.conversation_id)?.find((t) => inside(t.started_at))?.scenario_key ?? null;
    const start = Date.parse(episode.start);
    const mine = (bookings.get(episode.conversation_id) ?? []).map((b) => Date.parse(b.at));
    return { episode, scenario, booked: (days) => mine.some((at) => at >= start && at < start + days * DAY_MS && at <= now.getTime()) };
  });
}

export const newPatientConversion: KpiDef = {
  key: 'new_patient_conversion',
  group: 'patients',
  label: 'New-patient conversion',
  how: "Conversations whose first scenario the assistant recognised was a new-patient intake (any channel, calls included) that booked a visit within 14 days of the patient's first message, out of all such conversations.",
  window: 'range',
  better: 'higher',
  noun: 'conversations',
  source: 'Conversations',
  async compute(deps, r, now) {
    const mine = journeys(deps.db, episodesIn(deps, r, now), now).filter((j) => j.scenario === NEW_PATIENT_SCENARIO);
    return ratio(mine.filter((j) => j.booked(NEW_PATIENT_BOOKING_DAYS)).length, mine.length);
  },
};

export const emergencyConversion: KpiDef = {
  key: 'emergency_conversion',
  group: 'patients',
  label: 'Emergencies seen',
  how: 'Emergency conversations (handed off as an emergency, or screened as a broken tooth) that booked a visit within 2 days, out of all emergency conversations. The urgent calls in the range are shown beside it.',
  window: 'range',
  better: 'higher',
  noun: 'emergencies',
  source: 'Conversations and calls',
  async compute(deps, r, now) {
    const mine = journeys(deps.db, episodesIn(deps, r, now), now).filter((j) => j.episode.handoff_via === 'card:emergency' || j.scenario === SCREENING_SCENARIO);
    const v = ratio(mine.filter((j) => j.booked(EMERGENCY_BOOKING_DAYS)).length, mine.length);
    if (v.state !== 'ok') return v;
    // FD-64's own count of urgent calls, never a count of `calls` here
    const urgent = callStats(deps.db, { from: r.from, to: r.to }, getPracticeProfile(deps.db)).urgent;
    return { ...v, parts: [{ label: 'Urgent calls', value: urgent, unit: 'count' }] };
  },
};

export const recallPopulation: KpiDef = {
  key: 'recall_population',
  group: 'patients',
  label: 'Patients due for recall',
  how: "Active patients due or overdue for a cleaning with none booked, as the recall workflow's audience counts them with its saved settings.",
  window: 'now',
  better: null,
  noun: null,
  source: 'Mock Dentrix',
  async compute(deps, _r, now) {
    return okValue(membersOf(deps.db, recallDue, 'recall', now), 'count');
  },
};

/** Recall texts and bookings in [r.start, r.end): `workflowSummary` counts from a time on, so the end is taken off. */
function recallResults(db: Db, start: string, end: string, now: Date): { sent: number; booked: number } {
  const sum = (since: string): { sent: number; booked: number } => {
    let sent = 0;
    let booked = 0;
    for (const row of workflowSummary(db, new Date(since))) {
      if (row.kind !== 'recall') continue;
      sent += row.sent;
      booked += row.booked;
    }
    return { sent, booked };
  };
  const from = sum(start);
  // the current range ends today, so counting from its start is exact; a previous period has an end to take off
  if (Date.parse(end) > now.getTime()) return from;
  const after = sum(end);
  return { sent: from.sent - after.sent, booked: from.booked - after.booked };
}

export const recallConversion: KpiDef = {
  key: 'recall_conversion',
  group: 'patients',
  label: 'Recall bookings per 100 texts',
  how: 'Visits booked by patients in the recall workflows, for every 100 recall texts sent in the range.',
  window: 'range',
  better: 'higher',
  noun: 'texts',
  source: 'Workflows',
  async compute(deps, r, now) {
    const { sent, booked } = recallResults(deps.db, r.start, r.end, now);
    return ratio(booked, sent, { unit: 'per_100' });
  },
};

export const unscheduledTreatment: KpiDef = {
  key: 'unscheduled_treatment',
  group: 'patients',
  label: 'Unscheduled treatment',
  how: "The value of the open treatment plans with a proposed item, from the latest treatment list. It is the list's own total, split by priority.",
  window: 'latest_report',
  better: 'lower',
  noun: null,
  source: 'Treatment list',
  async compute(deps, _r, now) {
    const report = latestReport(deps.db, 'treatment_list', localParts(now, PRACTICE_TIME_ZONE).date);
    if (report === null) return unavailable('no_report', 'The treatment list first runs at 6:00 AM on a weekday');
    const { A, B, C } = (report.body as TreatmentListBody).by_priority;
    return okValue(A.value_cents + B.value_cents + C.value_cents, 'cents', {
      as_of: report.day,
      parts: [
        { label: 'A value', value: A.value_cents, unit: 'cents' },
        { label: 'B value', value: B.value_cents, unit: 'cents' },
        { label: 'C value', value: C.value_cents, unit: 'cents' },
        { label: 'Plans', value: A.plans + B.plans + C.plans, unit: 'count' },
      ],
    });
  },
};

export const treatmentConversion: KpiDef = {
  key: 'treatment_conversion',
  group: 'patients',
  label: 'Treatment scheduled',
  how: "Treatment plans presented in the range that now have a visit scheduled or done, out of all the plans presented in it. The acceptance funnel's own count.",
  window: 'range',
  better: 'higher',
  noun: 'plans',
  source: 'Treatment plans',
  async compute(deps, r) {
    const stages = funnelIn(deps, r).stages;
    const count = (key: 'presented' | 'scheduled'): number => stages.find((s) => s.key === key)?.count ?? 0;
    return ratio(count('scheduled'), count('presented'));
  },
};
