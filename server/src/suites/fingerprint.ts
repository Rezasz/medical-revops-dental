// The setup a suite run was made against (FD-42): a hash of every setting that changes what the assistant does. FD-40
// and FD-43 compare it with a suite's latest pass (store.ts passedOnSetup). Languages stay out on purpose: switching
// one on is what a suite gates, and must not make the suite that proves it stale.

import { createHash } from 'node:crypto';
import { listScenarios } from '../assistant/scenarios.js';
import { getAssistantSettings } from '../assistant/settings.js';
import { CALLBACK_HOURS_KEY } from '../callbacks/book.js';
import type { Db } from '../db/core.js';
import { getSettings } from '../db/settings.js';
import { knowledgePart } from '../knowledge/store.js';
import { getPracticeProfile } from '../practice/profile.js';

/** `<provider>:<model>` as the chat model calls it: the settings' (llm/index.ts reads them on every call). */
export function runModel(db: Db): string {
  const s = getSettings(db);
  return `${s.llm_provider}:${s.llm_model}`;
}

/** A settings row as stored, parsed; null when absent. */
function rawSetting(db: Db, key: string): unknown {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key) as string | undefined;
  if (value === undefined) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** One entry per line: FD-39 adds `knowledge`. */
export const SETUP_PARTS: Record<string, (db: Db) => unknown> = {
  scenarios: (db) => listScenarios(db),
  assistant: (db) => {
    const { languages: _languages, ...rest } = getAssistantSettings(db);
    return rest;
  },
  guardrails: (db) => rawSetting(db, 'guardrails'),
  callback_hours: (db) => rawSetting(db, CALLBACK_HOURS_KEY),
  practice_profile: (db) => getPracticeProfile(db),
  model: (db) => runModel(db),
  knowledge: (db) => knowledgePart(db),
};

/** JSON with every object's keys sorted, so the same setup always hashes the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Hex SHA-256 of the parts' canonical JSON. */
export function setupFingerprint(db: Db): string {
  const parts = Object.fromEntries(Object.entries(SETUP_PARTS).map(([k, read]) => [k, read(db)]));
  return createHash('sha256').update(canonical(parts)).digest('hex');
}
