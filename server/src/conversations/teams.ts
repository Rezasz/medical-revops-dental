// Teams with members, and labels (spec §6.4 "One queue"). The Atlantic teams are seeded by FD-33; the API is FD-23's.

import type { LabelRow, TeamRow } from '../contracts.js';
import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import { ConversationError } from './types.js';

export { ConversationError };

// Keys go into event details and (later) URLs, so they are plain: lower-case letters, digits, `_` and `-`.
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function checkKey(key: string): void {
  if (!KEY_PATTERN.test(key)) throw new ConversationError('invalid_input');
}

export function createTeam(db: Db, t: { key: string; name: string }): TeamRow {
  checkKey(t.key);
  const at = nowIso();
  const info = db.prepare('INSERT INTO teams (key, name, created_at) VALUES (?, ?, ?)').run(t.key, t.name, at);
  return { id: Number(info.lastInsertRowid), key: t.key, name: t.name, created_at: at };
}

/** Replaces the team's members. A staff id listed twice counts once, the last entry deciding is_lead. */
export function setTeamMembers(db: Db, teamId: number, members: { staff_id: number; is_lead?: boolean }[]): void {
  db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM teams WHERE id = ?').get(teamId)) throw new ConversationError('unknown_team');
    const wanted = new Map<number, boolean>();
    for (const m of members) wanted.set(m.staff_id, m.is_lead === true);
    for (const staffId of wanted.keys()) {
      if (!db.prepare('SELECT 1 FROM agents WHERE id = ?').get(staffId)) throw new ConversationError('not_staff');
    }
    db.prepare('DELETE FROM team_members WHERE team_id = ?').run(teamId);
    const insert = db.prepare('INSERT INTO team_members (team_id, staff_id, is_lead) VALUES (?, ?, ?)');
    for (const [staffId, isLead] of wanted) insert.run(teamId, staffId, isLead ? 1 : 0);
  }).immediate();
}

export function listTeams(db: Db): (TeamRow & { members: { staff_id: number; is_lead: boolean }[] })[] {
  const teams = db.prepare('SELECT id, key, name, created_at FROM teams ORDER BY id').all() as TeamRow[];
  const members = db.prepare('SELECT team_id, staff_id, is_lead FROM team_members ORDER BY team_id, staff_id').all() as {
    team_id: number;
    staff_id: number;
    is_lead: number;
  }[];
  return teams.map((t) => ({
    ...t,
    members: members.filter((m) => m.team_id === t.id).map((m) => ({ staff_id: m.staff_id, is_lead: m.is_lead === 1 })),
  }));
}

export function teamsOf(db: Db, staffId: number): TeamRow[] {
  return db
    .prepare(
      `SELECT t.id, t.key, t.name, t.created_at FROM teams t JOIN team_members m ON m.team_id = t.id
       WHERE m.staff_id = ? ORDER BY t.id`,
    )
    .all(staffId) as TeamRow[];
}

export function createLabel(db: Db, l: { key: string; name: string; color: string }): LabelRow {
  checkKey(l.key);
  const at = nowIso();
  const info = db.prepare('INSERT INTO labels (key, name, color, created_at) VALUES (?, ?, ?, ?)').run(l.key, l.name, l.color, at);
  return { id: Number(info.lastInsertRowid), key: l.key, name: l.name, color: l.color, created_at: at };
}

export function listLabels(db: Db): LabelRow[] {
  return db.prepare('SELECT id, key, name, color, created_at FROM labels ORDER BY id').all() as LabelRow[];
}
