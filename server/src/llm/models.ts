// The model each task calls (FD-83, spec §11): one provider and model per task, kept in the settings row
// `integration.models`, with DEFAULT_MODELS filling any task it does not name. Read on every call, so a change applies
// to the next one. Nothing here imports llm/index.ts or llm/keys.ts: they import this.

import { z } from 'zod';
import { MODEL_TASKS, type ChatModel, type LlmProvider, type ModelChoice, type ModelChoices, type ModelTask } from '../contracts.js';
import { tx, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { PROVIDERS } from '../integrations/providers.js';

/** The settings row that holds the stored choices. */
export const MODELS_SETTING = 'integration.models';

/** Speech-to-text model per provider. */
export const TRANSCRIBE_MODELS: Record<LlmProvider, string> = {
  openai: 'whisper-1',
  deepinfra: 'openai/whisper-large-v3-turbo',
};

const DEFAULT_TEXT: ModelChoice = { provider: 'deepinfra', model: 'google/gemini-3.1-flash-lite' };

/** Every task but transcription answers in text. */
export const TEXT_TASKS: readonly ModelTask[] = MODEL_TASKS.filter((t) => t !== 'transcription');

/** DeepInfra's Gemini Flash Lite for every text task, and its Whisper for transcription (spec §11). */
export const DEFAULT_MODELS: ModelChoices = Object.fromEntries(
  MODEL_TASKS.map((t) => [t, t === 'transcription' ? { provider: 'deepinfra', model: TRANSCRIBE_MODELS.deepinfra } : DEFAULT_TEXT]),
) as ModelChoices;

export const modelChoiceSchema = z
  .object({
    provider: z.enum(['openai', 'deepinfra']),
    model: z.string().min(1).max(120).regex(/^[A-Za-z0-9._:/-]+$/),
  })
  .strict();

/** A patch that names a task it does not know, or a choice that fails the schema. Carries the task's key only. */
export class InvalidModelChoiceError extends Error {
  override name = 'InvalidModelChoiceError';
  constructor(readonly task: string) {
    super(`invalid model choice: ${task}`);
  }
}

const isTask = (key: string): key is ModelTask => (MODEL_TASKS as readonly string[]).includes(key);

/** The stored row's valid entries; an entry that fails the schema, or a row that is not JSON, counts as unset. */
function storedChoices(db: Db): Partial<ModelChoices> | null {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(MODELS_SETTING) as string | undefined;
  if (raw === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  const out: Partial<ModelChoices> = {};
  if (typeof parsed !== 'object' || parsed === null) return out;
  for (const [task, value] of Object.entries(parsed as Record<string, unknown>)) {
    const choice = modelChoiceSchema.safeParse(value);
    if (isTask(task) && choice.success) out[task] = choice.data;
  }
  return out;
}

/** Whether `integration.models` has ever been written (the boot seed writes it once). */
export function modelsStored(db: Db): boolean {
  return storedChoices(db) !== null;
}

/** Every task's choice: the stored one, else the default. */
export function getModelChoices(db: Db): ModelChoices {
  const stored = storedChoices(db) ?? {};
  return Object.fromEntries(MODEL_TASKS.map((t) => [t, stored[t] ?? DEFAULT_MODELS[t]])) as ModelChoices;
}

const same = (a: ModelChoice, b: ModelChoice): boolean => a.provider === b.provider && a.model === b.model;

/**
 * Validates every entry first (InvalidModelChoiceError names the first bad task, and nothing is written), then writes
 * the tasks whose choice differs from the current one, in one transaction. `changed` lists those tasks, in task order.
 */
export function saveModelChoices(db: Db, patch: Partial<ModelChoices>): { choices: ModelChoices; changed: ModelTask[] } {
  const valid: Partial<ModelChoices> = {};
  for (const [task, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) continue;
    const choice = modelChoiceSchema.safeParse(value);
    if (!isTask(task) || !choice.success) throw new InvalidModelChoiceError(task);
    valid[task] = choice.data;
  }
  return tx(db, () => {
    const current = getModelChoices(db);
    const changed = MODEL_TASKS.filter((t) => valid[t] !== undefined && !same(valid[t], current[t]));
    if (changed.length > 0) {
      const next: Partial<ModelChoices> = { ...(storedChoices(db) ?? {}) };
      for (const t of changed) next[t] = valid[t];
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(MODELS_SETTING, JSON.stringify(next));
    }
    return { choices: getModelChoices(db), changed };
  });
}

/**
 * The provider has an enabled `llm` row with its api_key set: the store only, no secret opened and no network. Every
 * "is there a model key" question reads this, through ChatModel.ready.
 */
export function providerReady(db: Db, provider: LlmProvider): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM integrations i JOIN integration_secrets s ON s.integration_id = i.id AND s.name = 'api_key'
         WHERE i.kind = 'llm' AND i.provider = ? AND i.enabled = 1 LIMIT 1`,
      )
      .get(provider) !== undefined
  );
}

export type ModelOption = ModelChoice & { label: string };

const labelOf = (c: ModelChoice): string => `${PROVIDERS[c.provider]?.label ?? c.provider} · ${c.model}`;

/** The distinct text-task choices, then the defaults, whose provider is ready (FD-105's model comparison). */
export function modelChoices(deps: AppDeps): ModelOption[] {
  const choices = getModelChoices(deps.db);
  const out: ModelOption[] = [];
  for (const c of [...TEXT_TASKS.map((t) => choices[t]), ...TEXT_TASKS.map((t) => DEFAULT_MODELS[t])]) {
    if (out.some((o) => same(o, c)) || !providerReady(deps.db, c.provider)) continue;
    out.push({ ...c, label: labelOf(c) });
  }
  return out;
}

/** deps.chatModel, read at call time, with `c` forced on every request (FD-105). Ready when c's provider is. */
export function chatModelFor(deps: AppDeps, c: ModelChoice): ChatModel {
  return {
    complete: (req) => deps.chatModel.complete({ ...req, provider: c.provider, model: c.model }),
    check: (provider, model) => deps.chatModel.check(provider, model),
    transcribe: (audio, mime, signal) => deps.chatModel.transcribe(audio, mime, signal),
    ready: () => providerReady(deps.db, c.provider),
  };
}
