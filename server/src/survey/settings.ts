// The survey's two rows of `settings` (FD-84): its settings, and the job's cursor. Read and written here directly, as
// gate/gate.ts reads its own rows, because db/settings.ts belongs to another task. job.test.ts and routes.test.ts cover it.

import type { SurveySettings } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';

const SETTINGS_KEY = 'survey_settings';
const CURSOR_KEY = 'survey_cursor';

/** The delay's range in minutes: 15 minutes to a day. */
export const MIN_DELAY_MINUTES = 15;
export const MAX_DELAY_MINUTES = 1440;

const OFF: SurveySettings = { enabled: false, delay_minutes: 60 };

function row(db: Db, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

function put(db: Db, key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

/**
 * The settings as stored. A missing or unreadable value is off with a 60-minute delay: a bad value never turns the
 * survey on.
 */
export function readSurveySettings(db: Db): SurveySettings {
  const v = parseJson<unknown>(row(db, SETTINGS_KEY), null);
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ...OFF };
  const { enabled, delay_minutes: delay } = v as Record<string, unknown>;
  if (typeof enabled !== 'boolean') return { ...OFF };
  if (typeof delay !== 'number' || !Number.isInteger(delay) || delay < MIN_DELAY_MINUTES || delay > MAX_DELAY_MINUTES) return { ...OFF };
  return { enabled, delay_minutes: delay };
}

export function writeSurveySettings(db: Db, s: SurveySettings): void {
  put(db, SETTINGS_KEY, { enabled: s.enabled, delay_minutes: s.delay_minutes });
}

/** The last `conversation_events.id` the job has passed over; null before its first tick. */
export function readCursor(db: Db): number | null {
  const v = parseJson<unknown>(row(db, CURSOR_KEY), null);
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

export function writeCursor(db: Db, id: number): void {
  put(db, CURSOR_KEY, id);
}
