// The live reads of the Reports page (FD-79, spec §6.11): what is waiting right now, when conversations arrive, and what
// the assistant and each team handled. `liveTiles` reads the open threads; the rest is pure over episodes.

import { PRACTICE_TIME_ZONE, type HandledRow, type LiveReport, type LiveTiles, type PracticeProfile, type PromiseKind, type Priority, type TrafficHour } from '../contracts.js';
import type { Db } from '../db/core.js';
import { getPromiseTargets, promiseState } from '../conversations/promises.js';
import { localParts, type Weekday } from '../lib/time.js';
import { isOpenAt } from '../practice/hours.js';
import { median } from './range.js';
import type { Episode } from './episodes.js';

// ───────────── tiles ─────────────

interface OpenRow {
  promise_kind: PromiseKind | null;
  promise_due_at: string | null;
  promise_breached_at: string | null;
  priority: Priority;
  team_key: string | null;
  assignee_id: number | null;
  /** 1 when the assistant may act now: on, or paused with the pause over (core.ts assistantActive) */
  assistant_active: number;
}

/**
 * The current state of patient conversations with status `open`: snoozed and resolved ones and operations items are
 * left out. Unattended is a promise of a first or next reply (the patient waits on a person); unassigned is a thread
 * nobody holds and the assistant is not answering.
 */
export function liveTiles(db: Db, now: Date, p: PracticeProfile): LiveTiles {
  const rows = db
    .prepare(
      `SELECT c.promise_kind, c.promise_due_at, c.promise_breached_at, c.priority, t.key AS team_key, c.assignee_id,
         (c.assistant = 'on' OR (c.assistant = 'paused' AND c.assistant_paused_until IS NOT NULL AND c.assistant_paused_until <= @now)) AS assistant_active
       FROM conversations c LEFT JOIN teams t ON t.id = c.team_id
       WHERE c.kind = 'patient' AND c.status = 'open'`,
    )
    .all({ now: now.toISOString() }) as OpenRow[];
  const targets = getPromiseTargets(db);
  const tiles: LiveTiles = { open: rows.length, unattended: 0, unattended_at_risk: 0, unassigned: 0, pending_approval: 0 };
  for (const r of rows) {
    if (r.promise_kind === 'first_reply' || r.promise_kind === 'next_reply') {
      tiles.unattended += 1;
      const state = promiseState(r, now, p, targets).state;
      if (state === 'at_risk' || state === 'breached') tiles.unattended_at_risk += 1;
    }
    if (r.assistant_active === 0 && r.assignee_id === null) tiles.unassigned += 1;
    if (r.promise_kind === 'approval') tiles.pending_approval += 1;
  }
  return tiles;
}

// ───────────── traffic ─────────────

/** Episodes by the practice-local hour they began in, 24 rows; office is the profile open at that instant. */
export function trafficByHour(eps: readonly Episode[], p: PracticeProfile): TrafficHour[] {
  const hours: TrafficHour[] = Array.from({ length: 24 }, (_, hour) => ({ hour, office: 0, after_hours: 0 }));
  for (const e of eps) {
    const at = new Date(e.start);
    const row = hours[Number(localParts(at, PRACTICE_TIME_ZONE).time.slice(0, 2))]!;
    if (isOpenAt(at, p)) row.office += 1;
    else row.after_hours += 1;
  }
  return hours;
}

const WEEK: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** The busiest weekday and hour; a tie goes to the earlier weekday, then the earlier hour. Null with no episode. */
export function peakOf(eps: readonly Episode[]): LiveReport['peak'] {
  const counts = new Map<string, number>();
  for (const e of eps) {
    const { weekday, time } = localParts(new Date(e.start), PRACTICE_TIME_ZONE);
    const key = `${WEEK.indexOf(weekday)}:${Number(time.slice(0, 2))}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: { day: number; hour: number; count: number } | null = null;
  for (const [key, count] of counts) {
    const [day, hour] = key.split(':').map(Number) as [number, number];
    if (best === null || count > best.count || (count === best.count && (day < best.day || (day === best.day && hour < best.hour)))) best = { day, hour, count };
  }
  return best === null ? null : { weekday: WEEK[best.day]!, hour: best.hour, count: best.count };
}

/** After-hours episodes over all episodes, 0 to 1; null with none. */
export function afterHoursShare(traffic: readonly TrafficHour[]): number | null {
  let after = 0;
  let all = 0;
  for (const h of traffic) {
    after += h.after_hours;
    all += h.office + h.after_hours;
  }
  return all === 0 ? null : after / all;
}

// ───────────── handled by ─────────────

/**
 * One row for the assistant, one per team in the order given, and Unrouted only when an episode is in it (an episode
 * handled by a key that is no team counts there too). The first reply is the median: seconds for the assistant, business
 * minutes for the rest. Promise kept is kept over decided promises, those no longer pending.
 */
export function handledBy(
  eps: readonly Episode[],
  teams: readonly { key: string; name: string }[],
  satisfaction: ReadonlyMap<string, { average: number; answers: number }> = new Map(),
): HandledRow[] {
  const known = new Set(['assistant', ...teams.map((t) => t.key)]);
  const keyOf = (e: Episode): string => (known.has(e.handled_by) ? e.handled_by : 'unrouted');
  const rows: { key: string; label: string }[] = [{ key: 'assistant', label: 'Assistant' }, ...teams.map((t) => ({ key: t.key, label: t.name }))];
  const unrouted = eps.filter((e) => keyOf(e) === 'unrouted');
  if (unrouted.length > 0) rows.push({ key: 'unrouted', label: 'Unrouted' });

  return rows.map(({ key, label }) => {
    const mine = key === 'unrouted' ? unrouted : eps.filter((e) => keyOf(e) === key);
    const byAssistant = key === 'assistant';
    const replies = mine.map((e) => (byAssistant ? e.first_assistant_reply_s : e.first_person_reply_min)).filter((v): v is number => v !== null);
    const m = median(replies);
    const decided = mine.flatMap((e) => e.promises).filter((pr) => pr.kept !== null);
    return {
      key,
      label,
      conversations: mine.length,
      first_reply: m === null ? null : { median: m, unit: byAssistant ? ('s' as const) : ('business_min' as const) },
      promises: { kept: decided.filter((pr) => pr.kept === true).length, due: decided.length },
      satisfaction: satisfaction.get(key) ?? null,
    };
  });
}
