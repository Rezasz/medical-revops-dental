import type { Category, LeadType, Playbook, PlaybookField } from '../contracts.js';
import { parseJson, type Db } from './core.js';

interface PlaybookRow {
  category: Category;
  label: string;
  when_to_use: string;
  active: number;
  built_in: number;
  sort_order: number;
  system_prompt: string;
  fields: string;
  opening_message: string;
  handover_message_to_lead: string;
  agent_message_template: string;
  updated_at: string;
}

function rowToPlaybook(row: PlaybookRow): Playbook {
  return { ...row, active: row.active === 1, built_in: row.built_in === 1, fields: parseJson<PlaybookField[]>(row.fields, []) };
}

export function getPlaybook(db: Db, category: Category): Playbook | null {
  const row = db.prepare('SELECT * FROM playbooks WHERE category = ?').get(category) as PlaybookRow | undefined;
  return row ? rowToPlaybook(row) : null;
}

/** Every type, retired ones included, in the admin's order. */
export function listPlaybooks(db: Db): Playbook[] {
  return (db.prepare('SELECT * FROM playbooks ORDER BY sort_order, category').all() as PlaybookRow[]).map(rowToPlaybook);
}

/** The types the AI may choose and new leads or agents may get. */
export function activePlaybooks(db: Db): Playbook[] {
  return listPlaybooks(db).filter((p) => p.active);
}

export function listLeadTypes(db: Db): LeadType[] {
  return listPlaybooks(db).map(({ category, label, active, built_in }) => ({ category, label, active, built_in }));
}

/** The type's name for messages and notifications; the key itself if the type is gone. */
export function categoryLabel(db: Db, category: Category | null): string {
  if (!category) return '';
  return (db.prepare('SELECT label FROM playbooks WHERE category = ?').pluck().get(category) as string | undefined) ?? category;
}
