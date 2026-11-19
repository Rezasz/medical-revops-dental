// The setup a suite run was made against (FD-42): a hash of every setting that changes what the assistant does. FD-40
// and FD-43 compare it with a suite's latest pass (store.ts passedOnSetup). Languages stay out on purpose: switching
// one on is what a suite gates, and must not make the suite that proves it stale.

import { createHash } from 'node:crypto';
import { listScenarios } from '../assistant/scenarios.js';
import { getAssistantSettings, guardrailEditsPart } from '../assistant/settings.js';
import { CALLBACK_HOURS_KEY } from '../callbacks/book.js';
import type { Db } from '../db/core.js';
import { knowledgePart } from '../knowledge/store.js';
import { getModelChoices } from '../llm/models.js';
import { getPracticeProfile } from '../practice/profile.js';

/** `<provider>:<model>` of the patient chat's task, as the chat model calls it (llm/models.ts, read on every call). */
export function runModel(db: Db): string {
  const { provider, model } = getModelChoices(db).patient_chat;
  return `${provider}:${model}`;
}

/**
 * The fingerprint's model part (FD-83): runModel, the format it had before the model per task, so an unchanged model
 * keeps its suites passing; `|classify=<provider>:<model>` is added only when the classifier's model differs.
 */
export function modelPart(db: Db): string {
  const { classify } = getModelChoices(db);
  const run = runModel(db);
  const sorting = `${classify.provider}:${classify.model}`;
  return sorting === run ? run : `${run}|classify=${sorting}`;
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
export const SETUP_PARTS: Record<string, (db: Db, model?: string) => unknown> = {
  scenarios: (db) => listScenarios(db),
  assistant: (db) => {
    const { languages: _languages, ...rest } = getAssistantSettings(db);
    return rest;
  },
  guardrails: (db) => rawSetting(db, 'guardrails'),
  guardrail_rules: (db) => guardrailEditsPart(db),
  callback_hours: (db) => rawSetting(db, CALLBACK_HOURS_KEY),
  practice_profile: (db) => getPracticeProfile(db),
  model: (db, model) => model ?? modelPart(db),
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

/**
 * Hex SHA-256 of the parts' canonical JSON. `model` replaces the model part: a comparison's run (FD-105) passes its own
 * `<provider>:<model>`, so it matches the current setup only when its model is the current one.
 */
export function setupFingerprint(db: Db, model?: string): string {
  const parts = Object.fromEntries(Object.entries(SETUP_PARTS).map(([k, read]) => [k, read(db, model)]));
  return createHash('sha256').update(canonical(parts)).digest('hex');
}
