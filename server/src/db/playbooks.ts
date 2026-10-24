import type { Category, Playbook, PlaybookField } from '../contracts.js';
import { parseJson, type Db } from './core.js';

interface PlaybookRow {
  category: Category;
  system_prompt: string;
  fields: string;
  opening_message: string;
  handover_message_to_lead: string;
  agent_message_template: string;
  updated_at: string;
}

function rowToPlaybook(row: PlaybookRow): Playbook {
  return { ...row, fields: parseJson<PlaybookField[]>(row.fields, []) };
}

export function getPlaybook(db: Db, category: Category): Playbook | null {
  const row = db.prepare('SELECT * FROM playbooks WHERE category = ?').get(category) as PlaybookRow | undefined;
  return row ? rowToPlaybook(row) : null;
}

export function listPlaybooks(db: Db): Playbook[] {
  return (db.prepare('SELECT * FROM playbooks ORDER BY category').all() as PlaybookRow[]).map(rowToPlaybook);
}
