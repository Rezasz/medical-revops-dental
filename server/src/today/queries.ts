// Today's reads (spec §6.11, plan FD-35): what the assistant handled since the last closing, what needs a person, what
// the assistant booked, today's open chair time and today's callbacks. Reads only: every section comes from rows other
// modules write. Nothing here logs; the route logs its status and time.

import { slotLabel } from '../actions/slots.js';
import { listCallbacks } from '../callbacks/book.js';
import {
  PRACTICE_TIME_ZONE,
  type Channel,
  type ConversationRow,
  type PracticeProfile,
  type PromiseKind,
  type SessionUser,
  type TodayBooking,
  type TodayCallback,
  type TodayNeed,
  type TodayResponse,
} from '../contracts.js';
import { staffIdOf } from '../auth/roles.js';
import { getConversation } from '../conversations/core.js';
import { getPromiseTargets, hasOpenEmergency, promiseState } from '../conversations/promises.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { collapse, getInboxItem } from '../inbox/queries.js';
import { now as clockNow } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { openChairTime } from '../scheduling/openTime.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { listOpenFills } from '../waitlist/fill.js';
import { demoNotice } from '../demo/history/notice.js';
import { extrasFor } from './extras.js';
import { STAFF_AUTHORS, handledBetween, viaLabel } from './handled.js';
import type { NeedFact } from './greeting.js';
import { lastClosing, officeState } from './window.js';

/** Needs a person and Booked by your assistant each list this many; their totals count every one. */
export const TODAY_LIST_LIMIT = 20;
/** The Dentrix call for today's free time gives up after this long, so the rest of the page still answers. */
export const OPEN_TIME_TIMEOUT_MS = 5000;
export const DRAFT_REASON = 'Draft to approve';

export { handledBetween, viaLabel } from './handled.js';

// ───────────── needs a person ─────────────

// The conversations waiting on staff: the list and the greeting's facts read the same rows.
const NEED_FROM = `FROM conversations c LEFT JOIN teams t ON t.id = c.team_id
  WHERE c.kind = 'patient' AND c.status = 'open' AND c.promise_kind IN ('first_reply', 'next_reply', 'approval')
    AND c.promise_due_at IS NOT NULL`;

type NeedKind = TodayNeed['promise']['kind'];
const NEED_KINDS: readonly NeedKind[] = ['first_reply', 'next_reply', 'approval'];
const isNeedKind = (k: PromiseKind): k is NeedKind => (NEED_KINDS as readonly PromiseKind[]).includes(k);

interface NeedRow extends Pick<ConversationRow, 'id' | 'promise_kind' | 'promise_due_at' | 'promise_breached_at' | 'priority'> {
  team_key: string | null;
}

const CHAIN_START = "COALESCE((SELECT MAX(id) FROM conversation_events WHERE conversation_id = @id AND type IN ('created', 'reopened')), 0)";
// A reply the gate blocked, or that failed to send, answers nothing (as FD-23's facts read it).
const LAST_STAFF_REPLY = `SELECT id, created_at FROM conversation_messages WHERE conversation_id = ? AND direction = 'out'
  AND author_kind IN ${STAFF_AUTHORS} AND (delivery IS NULL OR delivery NOT IN ('blocked', 'failed')) ORDER BY id DESC LIMIT 1`;

/**
 * The reason a conversation waits on a person. While an emergency hand-off is unanswered (FD-115's hasOpenEmergency)
 * it is that hand-off's label, whatever hand-off came after it; else the latest hand-off's label since the
 * conversation was created or last reopened; else a pending draft's; else null.
 */
function reasonOf(db: Db, id: number, now: Date): string | null {
  const c = getConversation(db, id);
  if (c !== null && hasOpenEmergency(db, c, now)) {
    const reply = db.prepare(LAST_STAFF_REPLY).get(id) as { created_at: string } | undefined;
    const unanswered = db
      .prepare(
        `SELECT 1 FROM conversation_events WHERE conversation_id = @id AND type = 'handoff' AND id > ${CHAIN_START}
           AND json_extract(detail, '$.via') = 'card:emergency' AND at > @after LIMIT 1`,
      )
      .get({ id, after: reply?.created_at ?? '' });
    if (unanswered) return viaLabel(db, 'card:emergency');
  }
  const handoff = db
    .prepare(
      `SELECT detail FROM conversation_events WHERE conversation_id = @id AND type = 'handoff' AND id > ${CHAIN_START}
       ORDER BY id DESC LIMIT 1`,
    )
    .get({ id }) as { detail: string } | undefined;
  if (handoff) {
    const via = parseJson<Record<string, unknown>>(handoff.detail, {}).via;
    return viaLabel(db, typeof via === 'string' ? via : null);
  }
  const draft = db.prepare("SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND kind = 'draft' AND draft_state = 'pending' LIMIT 1").get(id);
  return draft ? DRAFT_REASON : null;
}

/** The patient's newest message, collapsed as the inbox's preview: '' when there is none or it has no text (a photo). */
function patientPreview(db: Db, id: number): string {
  const body = db
    .prepare("SELECT body FROM conversation_messages WHERE conversation_id = ? AND direction = 'in' AND kind IN ('message', 'call_turn') ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(id) as string | undefined;
  return collapse(body ?? '');
}

/**
 * Open patient conversations waiting on staff (a snoozed one is put away until it wakes; a callback promise shows under
 * Callbacks): soonest due first, then urgent before high before normal before low, then id.
 */
function needsOf(db: Db, now: Date, profile: PracticeProfile): TodayResponse['needs'] {
  const rows = db
    .prepare(
      `SELECT c.id, c.promise_kind, c.promise_due_at, c.promise_breached_at, c.priority, t.key AS team_key
       ${NEED_FROM}
       ORDER BY c.promise_due_at,
         CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
         c.id`,
    )
    .all() as NeedRow[];
  const targets = getPromiseTargets(db);
  let atRisk = 0;
  for (const r of rows) {
    const state = promiseState(r, now, profile, targets).state;
    if (state === 'at_risk' || state === 'breached') atRisk += 1;
  }
  const items: TodayNeed[] = [];
  for (const r of rows.slice(0, TODAY_LIST_LIMIT)) {
    const item = getInboxItem(db, r.id, now);
    if (!item || item.promise === null || !isNeedKind(item.promise.kind)) continue;
    items.push({
      conversation_id: item.id,
      title: item.title,
      channel: item.channel,
      team: item.team,
      priority: item.priority,
      reason: reasonOf(db, item.id, now),
      preview: patientPreview(db, item.id) || item.preview,
      promise: { ...item.promise, kind: item.promise.kind },
    });
  }
  return { items, total: rows.length, at_risk: atRisk };
}

/**
 * When the need began, by what it is waiting on: a first reply from the earliest hand-off no staff reply has answered, a
 * next reply from the first message no staff reply has answered, an approval from the oldest pending draft. A source the
 * conversation lacks falls to the next; the last resort is its creation.
 */
function beganOf(db: Db, id: number, kind: NeedKind, createdAt: string): string {
  const reply = db.prepare(LAST_STAFF_REPLY).get(id) as { id: number; created_at: string } | undefined;
  const handoff = db
    .prepare(`SELECT MIN(at) FROM conversation_events WHERE conversation_id = @id AND type = 'handoff' AND id > ${CHAIN_START} AND at > @after`)
    .pluck()
    .get({ id, after: reply?.created_at ?? '' }) as string | null;
  const message = db
    .prepare("SELECT created_at FROM conversation_messages WHERE conversation_id = ? AND direction = 'in' AND id > ? ORDER BY id LIMIT 1")
    .pluck()
    .get(id, reply?.id ?? 0) as string | undefined;
  const draft = db
    .prepare("SELECT MIN(created_at) FROM conversation_messages WHERE conversation_id = ? AND kind = 'draft' AND draft_state = 'pending'")
    .pluck()
    .get(id) as string | null;
  const chain = kind === 'approval' ? [draft, handoff, message] : kind === 'first_reply' ? [handoff, message, draft] : [message, handoff, draft];
  return chain.find((at): at is string => typeof at === 'string') ?? createdAt;
}

/** Every conversation waiting on staff, not only the twenty the list shows, as the greeting counts them. */
export function needFacts(db: Db, now: Date): NeedFact[] {
  const rows = db
    .prepare(`SELECT c.id, c.promise_kind AS kind, c.team_id, c.assignee_id, c.created_at, t.name AS team_name ${NEED_FROM} ORDER BY c.id`)
    .all() as { id: number; kind: NeedKind; team_id: number | null; assignee_id: number | null; created_at: string; team_name: string | null }[];
  return rows.map((r) => ({
    conversation_id: r.id,
    open: true,
    team_id: r.team_id,
    assignee_id: r.assignee_id,
    began_at: beganOf(db, r.id, r.kind, r.created_at),
    title: reasonOf(db, r.id, now) ?? 'Needs a person',
    label: r.team_name ?? 'Needs a person',
  }));
}

// ───────────── booked by your assistant ─────────────

interface BookedRow {
  conversation_id: number;
  at: string;
  detail: string;
  channel: Channel | null;
  patient_id: string | null;
}

const nameOf = (db: Db, patientId: string | null): string | null => {
  if (patientId === null) return null;
  const p = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(patientId) as { first_name: string; last_name: string } | undefined;
  return p ? `${p.first_name} ${p.last_name}`.trim() : null;
};

/**
 * The assistant's and workflows' `visit_booked` events at or after `since`, newest first. The visit and the patient's
 * name come from the mirror: the appointment's own patient (a household books for one another on one thread), or the
 * conversation's while the mirror does not have the appointment.
 */
function bookedOf(db: Db, since: Date): TodayResponse['booked'] {
  const rows = db
    .prepare(
      `SELECT e.conversation_id, e.at, e.detail, c.channel, c.patient_id
       FROM conversation_events e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.type = 'visit_booked' AND e.at >= ? AND e.actor_kind IN ('assistant', 'workflow')
       ORDER BY e.at DESC, e.id DESC`,
    )
    .all(since.toISOString()) as BookedRow[];
  const parsed = rows.map((r) => ({ row: r, detail: parseJson<Record<string, unknown>>(r.detail, {}) }));
  const types = getSchedulingRules(db).types;
  const appointment = db.prepare(
    `SELECT a.patient_id, a.date, a.start, a.type, p.name AS provider_name
     FROM crm_appointments a LEFT JOIN crm_providers p ON p.id = a.provider_id WHERE a.id = ?`,
  );
  const items: TodayBooking[] = parsed.slice(0, TODAY_LIST_LIMIT).map(({ row, detail }) => {
    const appointmentId = typeof detail.appointment_id === 'string' ? detail.appointment_id : null;
    const a =
      appointmentId === null
        ? undefined
        : (appointment.get(appointmentId) as { patient_id: string; date: string; start: string; type: string; provider_name: string | null } | undefined);
    return {
      conversation_id: row.conversation_id,
      at: row.at,
      patient_name: nameOf(db, a ? a.patient_id : row.patient_id),
      channel: row.channel,
      visit:
        a && appointmentId !== null
          ? {
              appointment_id: appointmentId,
              label: slotLabel({ date: a.date, start: a.start }, a.provider_name ?? ''),
              type_label: types.find((t) => t.type === a.type)?.label ?? a.type,
            }
          : null,
      rescheduled: detail.rescheduled === true,
      via: viaLabel(db, typeof detail.via === 'string' ? detail.via : null),
    };
  });
  return {
    items,
    total: rows.length,
    // FD-31's cancellation fill writes `visit_booked` with via `cancellation_fill` (its contract, "filled").
    from_waitlist: parsed.filter((p) => p.detail.via === 'cancellation_fill').length,
    from_recall: parsed.filter((p) => p.detail.via === 'wf:recall').length,
    // The booking's thread is a call (a recall workflow's call books through wf:recall too: both counts hold).
    by_phone: parsed.filter((p) => p.row.channel === 'voice').length,
    moved: parsed.filter((p) => p.detail.rescheduled === true).length,
  };
}

// ───────────── open chair time ─────────────

/**
 * Today's free time from Dentrix, by provider and gap. A gap's `fill` is the first fill still on offer (FD-31's
 * listOpenFills, earliest first) of the gap's provider whose time lies inside the gap, else null; it is read once the
 * open time is ok. No pms connector is `no_pms`; a failed call (a timeout included) is its code.
 */
async function openTimeOf(deps: AppDeps, date: string, now: Date, profile: PracticeProfile, signal?: AbortSignal): Promise<TodayResponse['open_time']> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return { ok: false, code: 'no_pms' };
  const timeout = AbortSignal.timeout(OPEN_TIME_TIMEOUT_MS);
  const joined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const call = pms.call('get_availability', { from: date, to: date }, joined);
  // FD-12's shared connect takes no caller's signal (carried to FD-83), so a Dentrix that accepts the connection and
  // never answers would hold this call for the connector's own connect limit. Today stops waiting at the abort and
  // answers `timeout`, as the client's codeOf names an aborted call. The dropped call ends on its own within FD-12's
  // limits; the catch keeps a late failure of it from becoming an unhandled rejection.
  const settled = call.catch(() => {});
  const aborted = new Promise<{ ok: false; code: 'timeout' }>((resolve) => {
    const answer = (): void => resolve({ ok: false, code: 'timeout' });
    if (joined.aborted) return answer();
    joined.addEventListener('abort', answer, { once: true });
    void settled.then(() => joined.removeEventListener('abort', answer));
  });
  const r = await Promise.race([call, aborted]);
  if (!r.ok) return { ok: false, code: r.code };
  const open = openChairTime(r.value.free, date, { rules: getSchedulingRules(deps.db, deps.log), profile, now });
  const providerName = deps.db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck();
  const onOffer = listOpenFills(deps.db, date);
  const providers = open.map((o) => ({
    provider_id: o.provider_id,
    name: (providerName.get(o.provider_id) as string | undefined) ?? o.provider_id,
    minutes: o.minutes,
    gaps: o.intervals.map((g) => {
      // HH:MM strings order as times do.
      const f = onOffer.find((x) => x.provider_id === o.provider_id && x.start >= g.start && x.end <= g.end);
      return {
        start: g.start,
        end: g.end,
        minutes: minutesOf(g.end) - minutesOf(g.start),
        block_kind: g.block_kind,
        fill: f ? { id: f.id, state: f.state, offers_out: f.offers.filter((x) => x.state === 'sent').length } : null,
      };
    }),
  }));
  return { ok: true, value: { minutes: providers.reduce((sum, p) => sum + p.minutes, 0), providers } };
}

const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// ───────────── callbacks ─────────────

function callbacksOf(db: Db, date: string, profile: PracticeProfile): TodayCallback[] {
  const teamName = db.prepare('SELECT name FROM teams WHERE key = ?').pluck();
  return listCallbacks(db, date, profile).map((c) => ({
    ...c,
    patient_name: nameOf(db, c.patient_id),
    team_name: (teamName.get(c.team_key) as string | undefined) ?? c.team_key,
  }));
}

// ───────────── the page ─────────────

/**
 * Today for a signed-in user, on the practice clock (so demo time moves it). Everyone gets the same answer apart from
 * the greeting's first name, which the owner (no staff row) does not have.
 */
export async function todayFor(deps: AppDeps, user: SessionUser, signal?: AbortSignal): Promise<TodayResponse> {
  const { db } = deps;
  const profile = getPracticeProfile(db, deps.log);
  // One instant for every section, so the window, the clocks and the date agree.
  const now = clockNow();
  const date = localParts(now, PRACTICE_TIME_ZONE).date;
  const since = lastClosing(now, profile);
  // The Dentrix call goes first: the reads below then reflect the database as the answer leaves.
  const openTime = await openTimeOf(deps, date, now, profile, signal);
  const staffId = staffIdOf(user);
  const first = staffId === null ? undefined : (db.prepare('SELECT first_name FROM agents WHERE id = ?').pluck().get(staffId) as string | undefined);
  const handled = handledBetween(db, since, now);
  const needs = needsOf(db, now, profile);
  return {
    now: now.toISOString(),
    date,
    since: since.toISOString(),
    viewer_first_name: first ?? null,
    office: officeState(now, profile),
    handled,
    needs,
    booked: bookedOf(db, since),
    open_time: openTime,
    callbacks: callbacksOf(db, date, profile),
    // FD-78: the same window as the page's "handled" and "booked": since the last closing
    history_notice: demoNotice(db, since, now),
    ...extrasFor(deps, user, { now, since, needs: needFacts(db, now), needsTotal: needs.total, handled: handled.by_assistant, firstName: first ?? null }),
  };
}
