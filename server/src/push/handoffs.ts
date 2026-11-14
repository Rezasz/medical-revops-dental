// Pushes a team's members when a conversation is handed to their team (spec §11, FD-85). A 10-second loop reads the
// conversation_events written since its cursor, and pushes for each `team` event (with a `to`) and each `handoff`
// event whose conversation is still open and in that team. A push shows on a lock screen, so it carries the team's
// label and the conversation's path, never a patient's name, a number or message text.
import type { PushMessage, PushRecipient } from '../contracts.js';
import type { Db } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { realNowMs } from '../lib/clock.js';

const JOB = 'handoff push';
const CURSOR_KEY = 'push.handoff_cursor';
const TICK_MS = 10_000;
const READ_MAX = 200;
const PUSH_MAX = 20;
// An event further than this from the real wall clock is history, a demo time jump or a replay: never pushed.
const STALE_MS = 600_000;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

interface EventRow {
  id: number;
  conversation_id: number;
  at: string;
  actor_kind: string;
  actor_id: number | null;
  type: string;
  detail: string;
  status: string;
  priority: string;
  team_id: number | null;
  demo: number;
}

type Push = { to: PushRecipient; msg: PushMessage };

function teamKeyOf(e: EventRow): string | null {
  try {
    const d = JSON.parse(e.detail) as { to?: unknown; team?: unknown };
    const key = e.type === 'team' ? d.to : d.team;
    return typeof key === 'string' && key !== '' ? key : null;
  } catch {
    return null;
  }
}

/** The pushes one event owes, before the per-tick de-duplication. */
function pushesOf(db: Db, e: EventRow, now: Date): Push[] {
  if (e.demo === 1 || !(Math.abs(now.getTime() - Date.parse(e.at)) <= STALE_MS)) return [];
  const key = teamKeyOf(e);
  if (key === null) return [];
  const team = db.prepare('SELECT id, name FROM teams WHERE key = ?').get(key) as { id: number; name: string } | undefined;
  if (!team || e.status !== 'open' || e.team_id !== team.id) return [];
  const urgent = e.priority === 'urgent';
  const msg: PushMessage = {
    title: urgent ? `Urgent · ${team.name}` : `${team.name}: a conversation needs you`,
    body: 'Open it in the inbox.',
    url: `/inbox/${e.conversation_id}`,
    tag: `conv:${e.conversation_id}`,
  };
  const members = db
    .prepare(
      `SELECT a.id FROM team_members m JOIN agents a ON a.id = m.staff_id
       WHERE m.team_id = ? AND a.active = 1 ORDER BY a.id`,
    )
    .pluck()
    .all(team.id) as number[];
  const pushes: Push[] = members
    .filter((id) => !(e.actor_kind === 'staff' && e.actor_id === id))
    .map((id) => ({ to: { role: 'agent', agent_id: id }, msg }));
  // The admins hear an urgent one even when the actor is an admin; the tag collapses it on a device that got both.
  if (urgent) pushes.push({ to: { role: 'admin' }, msg });
  return pushes;
}

const recipientKey = (to: PushRecipient): string => (to.role === 'admin' ? 'admin' : `agent:${to.agent_id}`);

/**
 * What the events after `cursor` owe, and where the cursor goes. Reads only: the caller writes the cursor.
 * At most 200 events are read. They are taken whole, in id order, until the next would pass 20 pushes; the first
 * event that pushes is always taken, so a team of more than 20 still moves. The cursor passes every event read and
 * not left for the next call, skipped ones included. A cursor above MAX(id) (after a reset) goes back to it.
 * `now` is the real wall clock.
 */
export function handoffPushes(db: Db, now: Date, cursor: number): { cursor: number; pushes: Push[] } {
  const max = db.prepare('SELECT COALESCE(MAX(id), 0) FROM conversation_events').pluck().get() as number;
  if (cursor > max) return { cursor: max, pushes: [] };
  const events = db
    .prepare(
      `SELECT e.id, e.conversation_id, e.at, e.actor_kind, e.actor_id, e.type, e.detail,
              c.status, c.priority, c.team_id, c.demo
       FROM conversation_events e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.id > ? AND e.type IN ('team', 'handoff') ORDER BY e.id LIMIT ?`,
    )
    .all(cursor, READ_MAX) as EventRow[];
  const pushes: Push[] = [];
  // FD-29's hand-off writes a team event and a handoff event together: one push per recipient and conversation.
  const seen = new Set<string>();
  let next = events.length < READ_MAX ? max : cursor;
  for (const e of events) {
    const fresh = pushesOf(db, e, now).filter((p) => !seen.has(`${e.conversation_id}:${recipientKey(p.to)}`));
    if (pushes.length > 0 && pushes.length + fresh.length > PUSH_MAX) {
      next = Math.max(cursor, e.id - 1);
      break;
    }
    for (const p of fresh) seen.add(`${e.conversation_id}:${recipientKey(p.to)}`);
    pushes.push(...fresh);
    next = Math.max(next, e.id);
  }
  return { cursor: next, pushes };
}

function readCursor(db: Db): number | null {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CURSOR_KEY) as string | undefined;
  if (raw === undefined) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
  } catch {
    return null;
  }
}

function writeCursor(db: Db, id: number): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(CURSOR_KEY, JSON.stringify(id));
}

/**
 * One tick. It claims its range first: the cursor is read, the pushes computed and the new cursor written in one
 * BEGIN IMMEDIATE transaction, then the pushes go out. Two sweeps never push one event twice; delivery is at most
 * once. A tick that fails before its commit leaves the cursor where it was. With no cursor yet (first start, or an
 * unreadable one) it is set to MAX(id) and nothing is sent.
 */
export async function handoffTick(deps: AppDeps, now: Date): Promise<{ sent: number }> {
  const { db, log } = deps;
  let pushes: Push[];
  try {
    pushes = db
      .transaction((): Push[] => {
        const cursor = readCursor(db);
        if (cursor === null) {
          writeCursor(db, db.prepare('SELECT COALESCE(MAX(id), 0) FROM conversation_events').pluck().get() as number);
          return [];
        }
        const r = handoffPushes(db, now, cursor);
        if (r.cursor !== cursor) writeCursor(db, r.cursor);
        return r.pushes;
      })
      .immediate();
  } catch (err) {
    log.warn({ job: JOB, err_class: classOf(err) }, 'handoff push claim failed');
    return { sent: 0 };
  }
  if (pushes.length === 0) return { sent: 0 };
  let sent = 0;
  for (const p of pushes) {
    try {
      sent += await deps.notifier.notify(p.to, p.msg);
    } catch (err) {
      // noqa: BLE001 — notify never throws by contract; one failed push must not stop the rest. Class only.
      log.warn({ job: JOB, err_class: classOf(err) }, 'handoff push failed');
    }
  }
  log.info({ job: JOB, pushes: pushes.length, sent }, 'handoff pushes sent');
  return { sent };
}

/**
 * The 10-second loop (started and stopped by main.ts through jobs.ts): the first tick runs at once, so the cursor is
 * set at start, then one every `intervalMs` on a real-time timer, unref'd and single-flight. `stop()` clears the
 * timer, waits for a tick in flight, and never rejects.
 */
export function startHandoffPush(deps: AppDeps, opts?: { intervalMs?: number }): { stop(): Promise<void> } {
  let ticking: Promise<void> | null = null;
  let stopped = false;
  const run = (): void => {
    if (ticking || stopped) return;
    ticking = handoffTick(deps, new Date(realNowMs()))
      .then(() => undefined)
      .catch((err: unknown) => {
        // noqa: BLE001 — a tick's failure must not end the loop. Class only.
        deps.log.warn({ job: JOB, err_class: classOf(err) }, 'handoff push tick failed');
      })
      .finally(() => {
        ticking = null;
      });
  };
  const timer = setInterval(run, opts?.intervalMs ?? TICK_MS);
  timer.unref();
  run();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      try {
        await ticking;
      } catch (err) {
        // noqa: BLE001 — stop() never rejects: main.ts stops the next job after this one. Class only.
        deps.log.warn({ job: JOB, err_class: classOf(err) }, 'handoff push stop failed');
      }
    },
  };
}
