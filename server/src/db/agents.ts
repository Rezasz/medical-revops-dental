import type { Agent, Category, StaffMember, StaffRole } from '../contracts.js';
import { parseJson, type Db } from './core.js';

export interface AgentRow {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  whatsapp: string;
  pin_hash: string | null;
  pin_failed_count: number;
  pin_locked_until: string | null;
  pin_lockouts_24h: string;
  categories: string;
  active: number;
  last_assigned_at: string | null;
  created_at: string;
  demo: number;
  role: StaffRole;
  title: string | null;
  password_hash: string | null;
  password_must_change: number;
  password_failed_count: number;
  password_locked_until: string | null;
  password_lockouts: string;
}

/** Public view: never includes pin_hash or lockout history. */
export function rowToAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    first_name: row.first_name,
    last_name: row.last_name,
    email: row.email,
    whatsapp: row.whatsapp,
    categories: parseJson<Category[]>(row.categories, []),
    active: row.active === 1,
    last_assigned_at: row.last_assigned_at,
    created_at: row.created_at,
    pin_void: row.pin_hash === null,
    pin_locked_until: row.pin_locked_until,
    demo: row.demo === 1,
  };
}

/** Public staff view: the agent view plus role and title; never a credential or lockout history. */
export function rowToStaff(row: AgentRow): StaffMember {
  return { ...rowToAgent(row), role: row.role, title: row.title };
}

export function getAgentRow(db: Db, id: number): AgentRow | null {
  return (db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as AgentRow | undefined) ?? null;
}

export function getAgent(db: Db, id: number): Agent | null {
  const row = getAgentRow(db, id);
  return row ? rowToAgent(row) : null;
}

export function listAgents(db: Db): Agent[] {
  return (db.prepare('SELECT * FROM agents ORDER BY first_name, last_name, id').all() as AgentRow[]).map(rowToAgent);
}

export function getStaffMember(db: Db, id: number): StaffMember | null {
  const row = getAgentRow(db, id);
  return row ? rowToStaff(row) : null;
}

/** Every staff row, in the Team page's order. The owner has no row, so never appears here. */
export function listStaff(db: Db): StaffMember[] {
  return (db.prepare('SELECT * FROM agents ORDER BY first_name, last_name, id').all() as AgentRow[]).map(rowToStaff);
}

/** E.164 numbers of every real agent (active or not): the business session ignores them. Demo numbers are made up. */
export function agentPhones(db: Db): Set<string> {
  return new Set(db.prepare('SELECT whatsapp FROM agents WHERE demo = 0').pluck().all() as string[]);
}
