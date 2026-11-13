// Live-chat triggers (FD-69, D9; FD-72 draws their tab): a short line the chat widget shows as page copy after a delay,
// once per tab. It is never a send. Its words go on the public site, so a message passes FD-27's outbound detector,
// as AI text must (a price, a diagnosis or a guarantee is refused with 422 guardrail and the hit keys). At most 20.
//
// triggerFor picks the one to show: enabled ones for the page, the page's own before an every-page one, lowest id
// first; an office-only one only while the practice is open. A chat counts for a trigger when its first message names
// it (chat.ts keeps the id on chat_started only when it names an enabled trigger for that page).

import { z } from 'zod';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { PRACTICE_TIME_ZONE, type ChatConfig, type ChatTrigger } from '../contracts.js';
import type { Db } from '../db/core.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { localParts, zonedInstant } from '../lib/time.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { pageById } from './store.js';

export const MAX_TRIGGERS = 20;

export const TriggerInput = z.strictObject({
  name: z.string().trim().min(1).max(60),
  page_id: z.number().int().positive().nullable(),
  message: z.string().trim().min(1).max(160),
  delay_seconds: z.number().int().min(0).max(120),
  hours: z.enum(['any', 'office']),
  enabled: z.boolean(),
});
type Input = z.infer<typeof TriggerInput>;

interface Row {
  id: number;
  name: string;
  page_id: number | null;
  message: string;
  delay_seconds: number;
  hours: 'any' | 'office';
  enabled: number;
}

export type TriggerResult =
  | { ok: true; trigger: ChatTrigger; changed?: string[] }
  | { ok: false; code: 'invalid' | 'guardrail' | 'limit' | 'not_found' | 'unknown_page'; hits?: string[]; fields?: string[] };

const COLUMNS = 'id, name, page_id, message, delay_seconds, hours, enabled';

/** The trigger the widget shows on a page (null: the embed, no page of ours), or none. */
export function triggerFor(db: Db, pageId: number | null, now: Date): ChatConfig['trigger'] {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM chat_triggers WHERE enabled = 1 AND (page_id IS NULL OR page_id = ?)
       ORDER BY CASE WHEN page_id IS NULL THEN 1 ELSE 0 END, id`,
    )
    .all(pageId ?? -1) as Row[];
  let open: boolean | null = null;
  for (const r of rows) {
    if (r.hours === 'office') {
      open ??= isOpenAt(now, getPracticeProfile(db));
      if (!open) continue;
    }
    return { id: r.id, message: r.message, delay_s: r.delay_seconds };
  }
  return null;
}

/** chat.ts: a first message's trigger id counts only when it names an enabled trigger for that page. */
export function isLiveTrigger(db: Db, id: number, pageId: number | null): boolean {
  return db.prepare('SELECT 1 FROM chat_triggers WHERE id = ? AND enabled = 1 AND (page_id IS NULL OR page_id = ?)').get(id, pageId ?? -1) !== undefined;
}

/** The practice month's first instant, as the ISO time events are written in. */
function monthStart(now: Date): string {
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  return zonedInstant(`${today.slice(0, 7)}-01`, '00:00', PRACTICE_TIME_ZONE).toISOString();
}

function view(db: Db, r: Row, since: string): ChatTrigger {
  const page = r.page_id === null ? null : pageById(db, r.page_id);
  const started = db
    .prepare("SELECT conversation_id FROM conversation_events WHERE type = 'chat_started' AND at >= ? AND json_extract(detail, '$.trigger') = ?")
    .pluck()
    .all(since, r.id) as number[];
  const booked = started.filter(
    (c) =>
      db.prepare("SELECT 1 FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked' AND at >= ? LIMIT 1").get(c, since) !== undefined ||
      db.prepare("SELECT 1 FROM booking_holds WHERE origin_conversation_id = ? AND state = 'booked' AND created_at >= ? LIMIT 1").get(c, since) !== undefined,
  ).length;
  return {
    id: r.id,
    name: r.name,
    page: page === null ? null : { id: page.id, path: page.path },
    message: r.message,
    delay_seconds: r.delay_seconds,
    hours: r.hours,
    enabled: r.enabled === 1,
    started_month: started.length,
    booked_month: booked,
  };
}

export function listTriggers(db: Db, now: Date = clockNow()): ChatTrigger[] {
  const since = monthStart(now);
  return (db.prepare(`SELECT ${COLUMNS} FROM chat_triggers ORDER BY id`).all() as Row[]).map((r) => view(db, r, since));
}

const rowOf = (db: Db, id: number): Row | undefined => db.prepare(`SELECT ${COLUMNS} FROM chat_triggers WHERE id = ?`).get(id) as Row | undefined;

/** The input checked: its shape, a published page, and words fit for the public site. */
function check(db: Db, raw: unknown): { ok: true; value: Input } | Extract<TriggerResult, { ok: false }> {
  const parsed = TriggerInput.safeParse(raw);
  if (!parsed.success) return { ok: false, code: 'invalid', fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')))] };
  const v = parsed.data;
  if (v.page_id !== null) {
    const page = pageById(db, v.page_id);
    if (!page || page.archived || page.published === null) return { ok: false, code: 'unknown_page' };
  }
  const hits = detectOutbound(v.message, { humanName: humanFirstName(getAssistantSettings(db)) });
  if (hits.length > 0) return { ok: false, code: 'guardrail', hits: [...new Set(hits.map((h) => h.key))] };
  return { ok: true, value: v };
}

export function createTrigger(db: Db, raw: unknown, actorId: number | null): TriggerResult {
  const c = check(db, raw);
  if (!c.ok) return c;
  const v = c.value;
  return db
    .transaction((): TriggerResult => {
      if ((db.prepare('SELECT count(*) FROM chat_triggers').pluck().get() as number) >= MAX_TRIGGERS) return { ok: false, code: 'limit' };
      const at = nowIso();
      const id = Number(
        db
          .prepare(
            'INSERT INTO chat_triggers (name, page_id, message, delay_seconds, hours, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(v.name, v.page_id, v.message, v.delay_seconds, v.hours, v.enabled ? 1 : 0, actorId, at, at).lastInsertRowid,
      );
      return { ok: true, trigger: view(db, rowOf(db, id) as Row, monthStart(clockNow())) };
    })
    .immediate();
}

export function updateTrigger(db: Db, id: number, raw: unknown): TriggerResult {
  const c = check(db, raw);
  if (!c.ok) return c;
  const v = c.value;
  const cur = rowOf(db, id);
  if (!cur) return { ok: false, code: 'not_found' };
  const next = { name: v.name, page_id: v.page_id, message: v.message, delay_seconds: v.delay_seconds, hours: v.hours, enabled: v.enabled ? 1 : 0 };
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== cur[k]);
  db.prepare('UPDATE chat_triggers SET name = ?, page_id = ?, message = ?, delay_seconds = ?, hours = ?, enabled = ?, updated_at = ? WHERE id = ?').run(
    next.name,
    next.page_id,
    next.message,
    next.delay_seconds,
    next.hours,
    next.enabled,
    nowIso(),
    id,
  );
  return { ok: true, trigger: view(db, rowOf(db, id) as Row, monthStart(clockNow())), changed };
}

export function setTriggerStatus(db: Db, id: number, enabled: boolean): TriggerResult {
  const r = db.prepare('UPDATE chat_triggers SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id);
  if (r.changes === 0) return { ok: false, code: 'not_found' };
  return { ok: true, trigger: view(db, rowOf(db, id) as Row, monthStart(clockNow())) };
}

export function deleteTrigger(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM chat_triggers WHERE id = ?').run(id).changes > 0;
}
