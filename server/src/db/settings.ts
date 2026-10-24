import type { AppSettings, LlmProvider } from '../contracts.js';
import { parseJson, type Db } from './core.js';

export type SettingKey = keyof AppSettings;

/** Writes first-boot defaults for keys that do not exist yet (LLM_PROVIDER/LLM_MODEL from env). */
export function initSettings(db: Db, defaults: { llm_provider: LlmProvider; llm_model: string }): void {
  const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING');
  db.transaction(() => {
    insert.run('llm_provider', JSON.stringify(defaults.llm_provider));
    insert.run('llm_model', JSON.stringify(defaults.llm_model));
    insert.run('auto_assign_round_robin', JSON.stringify(false));
    insert.run('ignore_numbers', JSON.stringify([]));
  })();
}

/** Reads all settings. Values are stored as JSON. Call it on every use: settings change at runtime. */
export function getSettings(db: Db): AppSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    llm_provider: parseJson<LlmProvider>(map.get('llm_provider'), 'openai'),
    llm_model: parseJson<string>(map.get('llm_model'), ''),
    auto_assign_round_robin: parseJson<boolean>(map.get('auto_assign_round_robin'), false),
    ignore_numbers: parseJson<string[]>(map.get('ignore_numbers'), []),
  };
}

export function setSetting<K extends SettingKey>(db: Db, key: K, value: AppSettings[K]): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}
