import type { AppSettings } from '../contracts.js';
import { parseJson, type Db } from './core.js';

export type SettingKey = keyof AppSettings;

/**
 * Writes first-boot defaults for keys that do not exist yet. The model per task is llm/models.ts' (FD-83): the old
 * `llm_provider` and `llm_model` rows are left as they are, read once by llm/keys.ts' seed and never again.
 */
export function initSettings(db: Db): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run('ignore_numbers', JSON.stringify([]));
}

/** Reads all settings. Values are stored as JSON. Call it on every use: settings change at runtime. */
export function getSettings(db: Db): AppSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    ignore_numbers: parseJson<string[]>(map.get('ignore_numbers'), []),
  };
}

export function setSetting<K extends SettingKey>(db: Db, key: K, value: AppSettings[K]): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}
