import { parseJson, type Db } from '../db/core.js';
import { setDemoOffsetMs } from '../lib/clock.js';

// The demo offset moves practice time (never security timers) so a demo can show tomorrow's reminders
// today. It is stored in the settings table, outside AppSettings and the settings API.
const KEY = 'demo_offset_ms';
export const MAX_OFFSET_MS = 30 * 86_400_000;

/** Applies the stored offset at boot; zero when none is stored (or the stored value is unusable). */
export function loadDemoOffset(db: Db): void {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  const ms = parseJson<unknown>(row?.value, 0);
  setDemoOffsetMs(typeof ms === 'number' && Number.isInteger(ms) && Math.abs(ms) <= MAX_OFFSET_MS ? ms : 0);
}

/** Persists and applies an offset of at most 30 days either way. Throws otherwise, changing nothing. */
export function saveDemoOffset(db: Db, ms: number): void {
  if (!Number.isInteger(ms) || Math.abs(ms) > MAX_OFFSET_MS) throw new RangeError('demo offset must be a whole number of ms, at most 30 days');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    KEY,
    JSON.stringify(ms),
  );
  setDemoOffsetMs(ms);
}
