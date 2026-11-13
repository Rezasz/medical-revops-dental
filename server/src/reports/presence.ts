// Who is online (FD-79, spec §6.11): the last request of each staff member, held in memory only and read in real time.
// A restart forgets it, so everyone shows offline until their next request; nothing is written to the database. The
// owner and the assistant never have a session of their own to count, and only staff requests reach touchPresence.

import type { PresenceRow } from '../contracts.js';
import type { Db } from '../db/core.js';
import { realNowMs } from '../lib/clock.js';

const ONLINE_MS = 2 * 60_000;
const AWAY_MS = 15 * 60_000;
// A member's requests are many (the page polls); one update per window is all a minutes-wide state needs.
const THROTTLE_MS = 15_000;

const lastSeen = new Map<number, number>();

/** Records that the staff member made a request: at most one update per member per 15 seconds. */
export function touchPresence(staffId: number, atMs: number = realNowMs()): void {
  const last = lastSeen.get(staffId);
  if (last !== undefined && atMs - last < THROTTLE_MS) return;
  lastSeen.set(staffId, atMs);
}

const RANK = { online: 0, away: 1, offline: 2 } as const;

/** Every active staff member, the most present first, then by name. The owner is no staff row and is never listed. */
export function presenceRows(db: Db, nowMs: number): PresenceRow[] {
  const members = db
    .prepare("SELECT id, first_name, last_name, title FROM agents WHERE active = 1 AND role IN ('admin', 'staff') ORDER BY id")
    .all() as { id: number; first_name: string; last_name: string; title: string | null }[];
  const teams = new Map<number, string[]>();
  for (const t of db
    .prepare('SELECT m.staff_id, t.name FROM team_members m JOIN teams t ON t.id = m.team_id ORDER BY t.id')
    .all() as { staff_id: number; name: string }[]) {
    const list = teams.get(t.staff_id);
    if (list) list.push(t.name);
    else teams.set(t.staff_id, [t.name]);
  }
  const rows = members.map((m): PresenceRow => {
    const seen = lastSeen.get(m.id) ?? null;
    const age = seen === null ? Infinity : nowMs - seen;
    return {
      staff_id: m.id,
      name: `${m.first_name} ${m.last_name}`.trim(),
      title: m.title,
      teams: teams.get(m.id) ?? [],
      state: age < ONLINE_MS ? 'online' : age < AWAY_MS ? 'away' : 'offline',
      last_seen_at: seen === null ? null : new Date(seen).toISOString(),
    };
  });
  return rows.sort((a, b) => RANK[a.state] - RANK[b.state] || a.name.localeCompare(b.name));
}

/** Tests only: what is held, as [staff id, last update ms]. */
export function presenceSnapshot(): [number, number][] {
  return [...lastSeen].sort((a, b) => a[0] - b[0]);
}

/** Tests only: forgets everyone. */
export function resetPresence(): void {
  lastSeen.clear();
}
