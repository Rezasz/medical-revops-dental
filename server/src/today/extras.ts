// What Today adds to FD-35's reads (plan FD-58): the greeting's count of what is new, the exceptions, the workflow tasks
// by team, the engines, the pause switch and the demo clock's state, and (FD-122) the morning huddle and the other
// reports prepared this morning. Reads only.

import { PRACTICE_TIME_ZONE, type ExceptionSummary, type SessionUser, type TodayException, type TodayExtras } from '../contracts.js';
import { isAdmin, staffIdOf } from '../auth/roles.js';
import { teamsOf } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { readNight } from '../demo/night.js';
import type { AppDeps } from '../deps.js';
import { EXCEPTION_CHECKS } from '../exceptions/checks.js';
import { listExceptions } from '../exceptions/view.js';
import { REPORT_KINDS } from '../dailyReports/kinds.js';
import { outreachPaused } from '../gate/gate.js';
import { demoOffsetMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { openWorkflowTasks } from '../workflows/live.js';
import type { ReportKind } from '../dailyReports/types.js';
import { enginesFor } from './engines.js';
import { headline, inScope, isNew, newItems, subline, type GreetingScope, type ItemFact, type NeedFact } from './greeting.js';
import { morningReports } from './reports.js';

/** The page lists this many exceptions; its total counts every open one. */
export const TODAY_EXCEPTIONS_LIMIT = 8;
// listExceptions pages by 50; a practice with more than this many open exceptions has a bigger problem than their order here.
const MAX_EXCEPTION_PAGES = 20;

export interface ExtrasInput {
  now: Date;
  /** the last closing, read once for the whole page */
  since: Date;
  /** every open hand-off waiting on staff, with when it began */
  needs: readonly NeedFact[];
  needsTotal: number;
  /** conversations the assistant handled since the closing */
  handled: number;
  firstName: string | null;
}

/** The owner and admins see every team; a staff member sees their teams' items and those assigned to them. */
function scopeOf(db: Db, user: SessionUser): GreetingScope {
  if (isAdmin(user)) return { all: true };
  const staffId = staffIdOf(user);
  return staffId === null ? { teams: [], staff_id: -1 } : { teams: teamsOf(db, staffId).map((t) => t.id), staff_id: staffId };
}

/** Every open exception item as the greeting's facts: began at its creation, titled without a patient's name. */
function exceptionFacts(db: Db): ItemFact[] {
  const rows = db
    .prepare(
      `SELECT id, ops_type, team_id, assignee_id, created_at, title FROM conversations
       WHERE kind = 'operations' AND ops_type LIKE 'exc!_%' ESCAPE '!' AND status != 'resolved' ORDER BY id`,
    )
    .all() as { id: number; ops_type: string; team_id: number | null; assignee_id: number | null; created_at: string; title: string | null }[];
  return rows.map((r) => {
    const label = EXCEPTION_CHECKS.find((c) => c.ops_type === r.ops_type)?.label ?? 'Exception';
    return { conversation_id: r.id, open: true, team_id: r.team_id, assignee_id: r.assignee_id, began_at: r.created_at, title: r.title ?? label, label };
  });
}

const dueOf = (e: ExceptionSummary): number => (e.promise === null ? Number.POSITIVE_INFINITY : Date.parse(e.promise.due_at));

/** The open items from FD-54's list, soonest promise first (one without a promise last), then oldest, then by id. */
function openExceptions(db: Db, now: Date): { items: ExceptionSummary[]; total: number } {
  const items: ExceptionSummary[] = [];
  let total = 0;
  let before: number | undefined;
  for (let page = 0; page < MAX_EXCEPTION_PAGES; page += 1) {
    const r = listExceptions(db, { state: 'open', ...(before === undefined ? {} : { before }) }, now);
    if (page === 0) total = r.total;
    items.push(...r.items);
    if (r.next === null) break;
    before = Number(r.next);
  }
  items.sort((a, b) => dueOf(a) - dueOf(b) || Date.parse(a.created_at) - Date.parse(b.created_at) || a.conversation_id - b.conversation_id);
  return { items, total };
}

function workflowTasksOf(db: Db): TodayExtras['workflow_tasks'] {
  const names = new Map((db.prepare('SELECT key, name FROM teams').all() as { key: string; name: string }[]).map((t) => [t.key, t.name]));
  return openWorkflowTasks(db).map((t) => ({ team_key: t.team_key, team_name: names.get(t.team_key) ?? t.team_key, count: t.count }));
}

/** `kinds` is the report kinds the page reads; tests hand in their own. */
export function extrasFor(deps: AppDeps, user: SessionUser, input: ExtrasInput, kinds: readonly ReportKind[] = REPORT_KINDS): TodayExtras {
  const { db, env } = deps;
  const { now, since } = input;
  const scope = scopeOf(db, user);

  const facts = exceptionFacts(db);
  const open = openExceptions(db, now);
  const newIds = new Set(facts.filter((f) => isNew(f, since, scope)).map((f) => f.conversation_id));
  const exceptions: TodayException[] = open.items.slice(0, TODAY_EXCEPTIONS_LIMIT).map((e) => ({ ...e, is_new: newIds.has(e.conversation_id) }));

  const fresh = newItems(input.needs, facts, since, scope);
  // The same needs as the page's: the subline counts the viewer's own, as the headline does (an admin's are the office's).
  const needsOpen = 'all' in scope ? input.needsTotal : input.needs.filter((n) => n.open && inScope(n, scope)).length;
  const exceptionsOpen = 'all' in scope ? open.total : facts.filter((f) => f.open && inScope(f, scope)).length;
  const newNeeds = input.needs
    .filter((n) => isNew(n, since, scope))
    .sort((a, b) => Date.parse(a.began_at) - Date.parse(b.began_at) || a.conversation_id - b.conversation_id)
    .map((n) => n.conversation_id);
  const hour = Number(localParts(now, PRACTICE_TIME_ZONE).time.slice(0, 2));
  const fictional = env.DATA_MODE === 'fictional';
  return {
    greeting: {
      ...fresh,
      new_need_ids: newNeeds,
      headline: headline(input.firstName, hour, fresh.new_total),
      subline: subline({ handled: input.handled, since, now, needs: needsOpen, exceptions: exceptionsOpen }),
    },
    exceptions: { items: exceptions, total: open.total, new_total: newIds.size },
    workflow_tasks: workflowTasksOf(db),
    engines: enginesFor(deps, now),
    outreach: { paused: outreachPaused(db), can_change: isAdmin(user) },
    demo: { fictional, offset_ms: demoOffsetMs(), can_control: fictional && isAdmin(user), night_running: readNight(db)?.state === 'running' },
    ...morningReports(db, deps.log, user, now, kinds),
  };
}
