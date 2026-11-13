// Lead forms as staff set them up (FD-69, spec §6.9): at most 10, each asking only FORM_FIELDS, routed to a team, and
// answered by the assistant's first text or by the team's fixed acknowledgement. A first text is checked like any AI
// text for the public: STOP in it, only {first_name} and {practice}, and no hit of FD-27's outbound detector (422
// guardrail with the hit keys). Submissions are listed for staff by a display name only ("Maria G.").

import { z } from 'zod';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import type { SiteForm, SubmissionView } from '../contracts.js';
import type { Db } from '../db/core.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { FieldList, firstTextFaults, FORM_KEY, MAX_FORMS, type FieldSpec } from './fields.js';

export interface FormRow {
  id: number;
  key: string;
  name: string;
  fields: FieldSpec[];
  team_key: string;
  reply: 'assistant' | 'team';
  first_text: string;
  enabled: boolean;
}

interface FormRaw {
  id: number;
  key: string;
  name: string;
  fields: string;
  team_key: string;
  reply: 'assistant' | 'team';
  first_text: string;
  enabled: number;
}

const COLUMNS = 'id, key, name, fields, team_key, reply, first_text, enabled';
const toRow = (r: FormRaw): FormRow => ({ ...r, fields: JSON.parse(r.fields) as FieldSpec[], enabled: r.enabled === 1 });

export function formByKey(db: Db, key: string): FormRow | null {
  const r = db.prepare(`SELECT ${COLUMNS} FROM site_forms WHERE key = ?`).get(key) as FormRaw | undefined;
  return r ? toRow(r) : null;
}
export function formById(db: Db, id: number): FormRow | null {
  const r = db.prepare(`SELECT ${COLUMNS} FROM site_forms WHERE id = ?`).get(id) as FormRaw | undefined;
  return r ? toRow(r) : null;
}

const teamName = (db: Db, key: string): string | undefined => db.prepare('SELECT name FROM teams WHERE key = ?').pluck().get(key) as string | undefined;

function view(db: Db, f: FormRow, since: string): SiteForm {
  return {
    id: f.id,
    key: f.key,
    name: f.name,
    fields: f.fields,
    team: { key: f.team_key, name: teamName(db, f.team_key) ?? f.team_key },
    reply: f.reply,
    first_text: f.first_text,
    enabled: f.enabled,
    submissions_30d: db.prepare('SELECT count(*) FROM form_submissions WHERE form_id = ? AND created_at >= ?').pluck().get(f.id, since) as number,
  };
}
const since30 = (now: Date): string => new Date(now.getTime() - 30 * 86_400_000).toISOString();

export function listForms(db: Db, now: Date = clockNow()): SiteForm[] {
  const since = since30(now);
  return (db.prepare(`SELECT ${COLUMNS} FROM site_forms ORDER BY position, id`).all() as FormRaw[]).map((r) => view(db, toRow(r), since));
}

export const FormInput = z.strictObject({
  key: z.string().regex(FORM_KEY),
  name: z.string().trim().min(1).max(60),
  fields: FieldList,
  team_key: z.string().min(1).max(64),
  reply: z.enum(['assistant', 'team']),
  first_text: z.string().trim().min(1).max(320),
});
const UpdateInput = FormInput.omit({ key: true });

export type FormResult =
  | { ok: true; form: SiteForm; changed?: string[] }
  | { ok: false; code: 'invalid' | 'guardrail' | 'limit' | 'unknown_team' | 'duplicate' | 'not_found'; fields?: string[]; hits?: string[] };

type Checked<T> = { ok: true; value: T } | Extract<FormResult, { ok: false }>;

function check<T extends z.infer<typeof UpdateInput>>(db: Db, schema: z.ZodType<T>, raw: unknown): Checked<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: 'invalid', fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')))] };
  const v = parsed.data;
  if (teamName(db, v.team_key) === undefined) return { ok: false, code: 'unknown_team' };
  const faults = firstTextFaults(v.first_text, { humanName: humanFirstName(getAssistantSettings(db)), practice: getPracticeProfile(db).name });
  if (faults.fields.length > 0) return { ok: false, code: 'invalid', fields: faults.fields };
  if (faults.hits.length > 0) return { ok: false, code: 'guardrail', hits: faults.hits };
  return { ok: true, value: v };
}

export function createForm(db: Db, raw: unknown, actorId: number | null): FormResult {
  const c = check(db, FormInput, raw);
  if (!c.ok) return c;
  const v = c.value;
  return db
    .transaction((): FormResult => {
      if (formByKey(db, v.key)) return { ok: false, code: 'duplicate' };
      const count = db.prepare('SELECT count(*) FROM site_forms').pluck().get() as number;
      if (count >= MAX_FORMS) return { ok: false, code: 'limit' };
      const at = nowIso();
      const id = Number(
        db
          .prepare(
            `INSERT INTO site_forms (key, name, fields, team_key, reply, first_text, enabled, position, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
          )
          .run(v.key, v.name, JSON.stringify(v.fields), v.team_key, v.reply, v.first_text, count + 1, actorId, at, at).lastInsertRowid,
      );
      return { ok: true, form: view(db, formById(db, id) as FormRow, since30(clockNow())) };
    })
    .immediate();
}

export function updateForm(db: Db, id: number, raw: unknown, actorId: number | null): FormResult {
  const body = raw !== null && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter(([k, x]) => !(k === 'key' && x === undefined))) : raw;
  const c = check(db, UpdateInput, body);
  if (!c.ok) return c;
  const v = c.value;
  const cur = formById(db, id);
  if (!cur) return { ok: false, code: 'not_found' };
  const changed = (['name', 'fields', 'team_key', 'reply', 'first_text'] as const).filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(v[k]));
  db.prepare('UPDATE site_forms SET name = ?, fields = ?, team_key = ?, reply = ?, first_text = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
    v.name,
    JSON.stringify(v.fields),
    v.team_key,
    v.reply,
    v.first_text,
    actorId,
    nowIso(),
    id,
  );
  return { ok: true, form: view(db, formById(db, id) as FormRow, since30(clockNow())), changed };
}

export function setFormStatus(db: Db, id: number, enabled: boolean): FormResult {
  const r = db.prepare('UPDATE site_forms SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id);
  if (r.changes === 0) return { ok: false, code: 'not_found' };
  return { ok: true, form: view(db, formById(db, id) as FormRow, since30(clockNow())) };
}

interface SubmissionRaw {
  id: number;
  form: string;
  display_name: string;
  created_at: string;
  status: SubmissionView['status'];
  team_key: string;
  conversation_id: number | null;
}

/** The latest submissions, newest first; `booked` once the thread has a visit_booked event after the submission. */
export function listSubmissions(db: Db, limit = 50): SubmissionView[] {
  const rows = db
    .prepare(
      `SELECT s.id, f.name AS form, s.display_name, s.created_at, s.status, f.team_key, s.conversation_id
         FROM form_submissions s JOIN site_forms f ON f.id = s.form_id ORDER BY s.created_at DESC, s.id DESC LIMIT ?`,
    )
    .all(limit) as SubmissionRaw[];
  const booked = db.prepare("SELECT 1 FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked' AND at >= ? LIMIT 1");
  return rows.map((r) => ({
    id: r.id,
    form: r.form,
    display_name: r.display_name,
    at: r.created_at,
    status: r.conversation_id !== null && booked.get(r.conversation_id, r.created_at) !== undefined ? 'booked' : r.status,
    team: teamName(db, r.team_key) ?? null,
    conversation_id: r.conversation_id,
  }));
}
