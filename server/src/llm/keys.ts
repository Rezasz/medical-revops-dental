// The LLM keys in FD-11's encrypted store (FD-83, spec §6.2). The env keys seed the store once, at the first boot that
// has them: a provider with any `llm` row is never seeded again, so clearing its key or turning it off does not bring
// the env key back. Apart from env.ts, this is the only file that names the four LLM env variables (envScan.test.ts).

import { recordAudit } from '../audit/index.js';
import type { LlmProvider, ModelChoice, ModelChoices } from '../contracts.js';
import { tx, type Db } from '../db/core.js';
import type { Env } from '../env.js';
import { createIntegration, integrationRevision, NameTakenError, readSecret, setEnabled, setSecret } from '../integrations/store.js';
import { PROVIDERS } from '../integrations/providers.js';
import { DEFAULT_MODELS, MODELS_SETTING, modelChoiceSchema, modelsStored, TEXT_TASKS, TRANSCRIBE_MODELS } from './models.js';

const LLM_PROVIDERS: readonly LlmProvider[] = ['openai', 'deepinfra'];

const envKeyOf = (env: Env, provider: LlmProvider): string | undefined => (provider === 'openai' ? env.OPENAI_API_KEY : env.DEEPINFRA_API_KEY) || undefined;

/** The env's LLM keys that are set, for scrub(): an error must not quote one even after the store holds the key. */
export function envLlmKeys(env: Env): string[] {
  return LLM_PROVIDERS.map((p) => envKeyOf(env, p)).filter((k): k is string => k !== undefined);
}

/**
 * The enabled `llm` row of the provider with api_key set (the lowest id, should there be two), opened; else null.
 * `revision` changes whenever the key is set again. SecretOpenError when the sealed key does not open.
 */
export function llmKeyFor(db: Db, key: Buffer, provider: LlmProvider): { id: number; value: string; revision: string } | null {
  const id = db
    .prepare(
      `SELECT i.id FROM integrations i JOIN integration_secrets s ON s.integration_id = i.id AND s.name = 'api_key'
       WHERE i.kind = 'llm' AND i.provider = ? AND i.enabled = 1 ORDER BY i.id LIMIT 1`,
    )
    .pluck()
    .get(provider) as number | undefined;
  if (id === undefined) return null;
  const value = readSecret(db, key, id, 'api_key');
  return value === null ? null : { id, value, revision: integrationRevision(db, id) };
}

/** An old settings row as stored (JSON); undefined when absent or unreadable. */
function oldSetting(db: Db, name: 'llm_provider' | 'llm_model'): unknown {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(name) as string | undefined;
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

const choiceOf = (provider: unknown, model: unknown): ModelChoice | null => {
  const parsed = modelChoiceSchema.safeParse({ provider, model });
  return parsed.success ? parsed.data : null;
};

/** The first models: the old settings' provider and model, else env's, else the defaults; transcription follows. */
function firstModels(db: Db, env: Env): ModelChoices {
  const text = choiceOf(oldSetting(db, 'llm_provider'), oldSetting(db, 'llm_model')) ?? choiceOf(env.LLM_PROVIDER, env.LLM_MODEL);
  if (text === null) return DEFAULT_MODELS;
  const out = { transcription: { provider: text.provider, model: TRANSCRIBE_MODELS[text.provider] } } as ModelChoices;
  for (const t of TEXT_TASKS) out[t] = text;
  return out;
}

/**
 * At boot, after the migrations and before any service starts. For each provider whose env key is set and which has no
 * `llm` row at all: creates the row, seals the key and enables it, audited as the system's doing, in one transaction.
 * When `integration.models` was never written, writes it once. Returns the providers it created a row for.
 */
export function seedLlmFromEnv(db: Db, env: Env, key: Buffer): { created: LlmProvider[] } {
  const created: LlmProvider[] = [];
  const system = { kind: 'system' as const };
  for (const provider of LLM_PROVIDERS) {
    const value = envKeyOf(env, provider);
    if (value === undefined) continue;
    if (db.prepare("SELECT 1 FROM integrations WHERE kind = 'llm' AND provider = ? LIMIT 1").get(provider)) continue;
    try {
      tx(db, () => {
        const view = createIntegration(db, { kind: 'llm', provider, name: PROVIDERS[provider]?.label ?? provider, config: {} });
        const target = { kind: 'integration', id: view.id };
        recordAudit(db, { actor: system, action: 'integration.create', target, detail: { kind: view.kind, provider: view.provider } });
        setSecret(db, key, view.id, 'api_key', value);
        recordAudit(db, { actor: system, action: 'integration.secret_set', target, detail: { secret: 'api_key' } });
        setEnabled(db, view.id, true);
        recordAudit(db, { actor: system, action: 'integration.enable', target });
      });
      created.push(provider);
    } catch (err) {
      // Another integration already has the provider's name: leave it to the admin rather than stop the boot.
      if (err instanceof NameTakenError) continue;
      throw err;
    }
  }
  if (!modelsStored(db)) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run(MODELS_SETTING, JSON.stringify(firstModels(db, env)));
  }
  return { created };
}
