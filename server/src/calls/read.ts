// The calls record as the Calls page reads it (FD-64, spec §6.10): the list with its filters, one call with its
// transcript (the voice thread's call turns between the call's floor and ceiling), and the day's stats (FD-65, FD-79,
// FD-80). The summary is built here from codes and ids (summary.ts).

import { viaLabel } from '../today/handled.js';
import { CALL_OUTCOMES, PRACTICE_TIME_ZONE, type CallDetail, type CallFilter, type CallListItem, type CallOutcome, type CallStats, type CallTurnView, type Identity, type PracticeProfile } from '../contracts.js';
import { slotLabel } from '../actions/slots.js';
import type { Db } from '../db/core.js';
import { speechMs, TURN_GAP_MS, type AnsweredBy, type CallState } from '../integrations/contracts/mockVoice.js';
import { addDays, localParts, zonedInstant, type LocalDate } from '../lib/time.js';
import { callSummary } from './summary.js';

interface Raw {
  id: number;
  direction: 'inbound' | 'outbound';
  after_hours: number;
  started_at: string;
  state: CallState;
  answered_by: AnsweredBy | null;
  handled_by: 'agent' | 'staff' | null;
  handoff_team: string | null;
  handoff_via: string | null;
  outcome: CallOutcome | null;
  duration_s: number | null;
  conversation_id: number;
  call_patient: string | null;
  message_floor: number;
  message_ceiling: number | null;
  turn_floor: number;
  facts: string;
  actions: string;
  address: string | null;
  conv_patient: string | null;
  conv_identity: Identity;
}

const SELECT = `SELECT k.id, k.direction, k.after_hours, k.started_at, k.state, k.answered_by, k.handled_by, k.handoff_team, k.handoff_via,
  k.outcome, k.duration_s, k.conversation_id, k.patient_id AS call_patient, k.message_floor, k.message_ceiling, k.turn_floor, k.facts,
  k.actions, c.address, c.patient_id AS conv_patient, c.identity AS conv_identity
  FROM calls k JOIN conversations c ON c.id = k.conversation_id`;

/** [from 00:00, the day after `to` 00:00) in practice time, as ISO instants. */
function rangeOf(from: LocalDate, to: LocalDate): [string, string] {
  return [zonedInstant(from, '00:00', PRACTICE_TIME_ZONE).toISOString(), zonedInstant(addDays(to, 1), '00:00', PRACTICE_TIME_ZONE).toISOString()];
}

function teamName(db: Db, key: string): string | null {
  return (db.prepare('SELECT name FROM teams WHERE key = ?').pluck().get(key) as string | undefined) ?? null;
}

function visitLabel(db: Db, appointmentId: string): string | null {
  const a = db
    .prepare('SELECT a.date, a.start, p.name AS provider FROM crm_appointments a LEFT JOIN crm_providers p ON p.id = a.provider_id WHERE a.id = ?')
    .get(appointmentId) as { date: string; start: string; provider: string | null } | undefined;
  return a ? slotLabel({ date: a.date, start: a.start }, a.provider ?? '') : null;
}

function toItem(db: Db, r: Raw): CallListItem {
  const facts = JSON.parse(r.facts) as { identity?: Identity; appointment_id?: string | null; callback_id?: number | null };
  const patientId = r.call_patient ?? r.conv_patient;
  const patient = patientId === null ? undefined : (db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(patientId) as { first_name: string; last_name: string } | undefined);
  const identity = r.state === 'ended' && facts.identity ? facts.identity : r.conv_identity;
  const team = r.handoff_team === null ? null : teamName(db, r.handoff_team);
  return {
    id: r.id,
    direction: r.direction,
    after_hours: r.after_hours === 1,
    started_at: r.started_at,
    state: r.state,
    caller: r.address ?? '',
    patient_id: patientId,
    patient_name: patient ? `${patient.first_name} ${patient.last_name}` : null,
    identity,
    handled_by: r.handled_by,
    handoff_team: team,
    outcome: r.outcome,
    duration_s: r.duration_s,
    summary: callSummary(
      {
        state: r.state,
        direction: r.direction,
        outcome: r.outcome,
        after_hours: r.after_hours === 1,
        identity,
        handoff_team: r.handoff_team,
        handoff_label: viaLabel(db, r.handoff_via),
        appointment_id: facts.appointment_id ?? null,
        callback: facts.callback_id !== null && facts.callback_id !== undefined,
      },
      { team: (key) => teamName(db, key), visit: (id) => visitLabel(db, id) },
    ),
    conversation_id: r.conversation_id,
  };
}

export interface CallQuery {
  filter: CallFilter;
  day: LocalDate | null;
  patient_id: string | null;
  before: number | null;
  limit: number;
}

const FILTER_SQL: Record<CallFilter, string> = {
  all: '1 = 1',
  agent: "k.handled_by = 'agent'",
  staff: "k.handled_by = 'staff'",
  handed_off: "k.outcome IN ('handed_off', 'urgent_handoff')",
};

export function listCalls(db: Db, q: CallQuery): { calls: CallListItem[]; next_before: string | null } {
  const where = [FILTER_SQL[q.filter]];
  const args: (string | number)[] = [];
  if (q.day !== null) {
    const [from, to] = rangeOf(q.day, q.day);
    where.push('k.started_at >= ? AND k.started_at < ?');
    args.push(from, to);
  }
  if (q.patient_id !== null) {
    where.push('(k.patient_id = ? OR (k.patient_id IS NULL AND c.patient_id = ?))');
    args.push(q.patient_id, q.patient_id);
  }
  if (q.before !== null) {
    where.push('k.id < ?');
    args.push(q.before);
  }
  const rows = db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY k.id DESC LIMIT ?`).all(...args, q.limit + 1) as Raw[];
  const page = rows.slice(0, q.limit);
  return { calls: page.map((r) => toItem(db, r)), next_before: rows.length > q.limit ? String(page.at(-1)?.id) : null };
}

export function callDetail(db: Db, id: number): CallDetail | null {
  const r = db.prepare(`${SELECT} WHERE k.id = ?`).get(id) as Raw | undefined;
  if (!r) return null;
  const messages = db
    .prepare(
      `SELECT id, direction, body FROM conversation_messages WHERE conversation_id = ? AND kind = 'call_turn' AND id > ? AND (? IS NULL OR id <= ?)
         AND (direction = 'in' OR delivery NOT IN ('blocked', 'failed')) ORDER BY id`,
    )
    .all(r.conversation_id, r.message_floor, r.message_ceiling, r.message_ceiling) as { id: number; direction: 'in' | 'out'; body: string }[];
  let at = 0;
  const transcript: CallTurnView[] = messages.map((m, i) => {
    if (i > 0) at += speechMs(messages[i - 1]?.body ?? '') + TURN_GAP_MS;
    return { id: m.id, speaker: m.direction === 'out' ? 'agent' : 'caller', text: m.body, at_ms: at, voicemail: m.direction === 'in' && r.answered_by === 'voicemail' };
  });
  const language = db.prepare('SELECT language FROM assistant_turns WHERE conversation_id = ? AND id > ? AND language IS NOT NULL ORDER BY id DESC LIMIT 1').pluck().get(r.conversation_id, r.turn_floor);
  return {
    ...toItem(db, r),
    answered_by: r.answered_by,
    language: language === 'en' || language === 'es' ? language : null,
    actions: JSON.parse(r.actions) as { name: string; ok: boolean }[],
    transcript,
  };
}

/** The range's calls by kind and outcome, and by hour of the practice's day. `booked` counts new patients' bookings too. */
export function callStats(db: Db, range: { from: LocalDate; to: LocalDate }, _p: PracticeProfile): CallStats {
  const [from, to] = rangeOf(range.from, range.to);
  const rows = db
    .prepare('SELECT direction, after_hours, handled_by, outcome, started_at FROM calls WHERE started_at >= ? AND started_at < ?')
    .all(from, to) as { direction: string; after_hours: number; handled_by: string | null; outcome: CallOutcome | null; started_at: string }[];
  const by_outcome = Object.fromEntries(CALL_OUTCOMES.map((o) => [o, 0])) as Record<CallOutcome, number>;
  const by_hour = Array.from({ length: 24 }, () => 0);
  for (const r of rows) {
    if (r.outcome !== null) by_outcome[r.outcome] += 1;
    const hour = Number(localParts(new Date(r.started_at), PRACTICE_TIME_ZONE).time.slice(0, 2));
    by_hour[hour] = (by_hour[hour] ?? 0) + 1;
  }
  const inbound = rows.filter((r) => r.direction === 'inbound');
  const agent = inbound.filter((r) => r.handled_by === 'agent').length;
  return {
    from: range.from,
    to: range.to,
    calls: rows.length,
    inbound: inbound.length,
    outbound: rows.length - inbound.length,
    agent_answered: agent,
    staff_answered: inbound.filter((r) => r.handled_by === 'staff').length,
    agent_pct: inbound.length === 0 ? null : Math.round((agent / inbound.length) * 100),
    booked: by_outcome.booked + by_outcome.new_patient_booked,
    new_patients: by_outcome.new_patient_booked,
    moved: by_outcome.rescheduled,
    handed_off: by_outcome.handed_off,
    urgent: by_outcome.urgent_handoff,
    missed: by_outcome.missed,
    voicemails: by_outcome.voicemail,
    after_hours: rows.filter((r) => r.after_hours === 1).length,
    by_outcome,
    by_hour,
  };
}

export function practiceDay(at: Date): LocalDate {
  return localParts(at, PRACTICE_TIME_ZONE).date;
}
