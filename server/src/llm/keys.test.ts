import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
import { parseEnv } from '../env.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { clearSecret, listIntegrations, readSecret, setEnabled, updateIntegration } from '../integrations/store.js';
import { createChatModel } from './index.js';
import { llmKeyFor, seedLlmFromEnv } from './keys.js';
import { getModelChoices } from './models.js';

// Invented stand-ins, not credentials, and shaped like no provider's keys.
const ENV_KEY = 'seed-key-for-tests-0451';
const OTHER_KEY = 'other-seed-key-0452';
const key = parseSettingsKey(testEnv().SETTINGS_KEY);

let t: TmpDb | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
});

const llmRows = (db: TmpDb['db']) => listIntegrations(db).filter((i) => i.kind === 'llm');
const auditOf = (db: TmpDb['db']) =>
  db.prepare("SELECT actor_kind, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'integration.%' ORDER BY id").all();

describe('seedLlmFromEnv', () => {
  it('seeds a key from env once and never again', () => {
    t = tmpDb();
    const env = testEnv({ DEEPINFRA_API_KEY: ENV_KEY });
    expect(seedLlmFromEnv(t.db, env, key)).toEqual({ created: ['deepinfra'] });
    const [row] = llmRows(t.db);
    expect(llmRows(t.db)).toHaveLength(1);
    expect(row).toMatchObject({ provider: 'deepinfra', name: 'DeepInfra', enabled: true, secrets: [{ name: 'api_key', set: true }] });
    expect(readSecret(t.db, key, row!.id, 'api_key')).toBe(ENV_KEY);
    expect(llmKeyFor(t.db, key, 'deepinfra')).toMatchObject({ id: row!.id, value: ENV_KEY });
    // The three writes, as the system, id-only.
    const target = { actor_kind: 'system', target_kind: 'integration', target_id: String(row!.id) };
    expect(auditOf(t.db)).toEqual([
      { ...target, action: 'integration.create', detail: JSON.stringify({ kind: 'llm', provider: 'deepinfra' }) },
      { ...target, action: 'integration.secret_set', detail: JSON.stringify({ secret: 'api_key' }) },
      { ...target, action: 'integration.enable', detail: '{}' },
    ]);

    // An admin clears the key: the next boot leaves the row as it is.
    clearSecret(t.db, row!.id, 'api_key');
    expect(seedLlmFromEnv(t.db, env, key)).toEqual({ created: [] });
    expect(llmRows(t.db)).toHaveLength(1);
    expect(llmRows(t.db)[0]).toMatchObject({ id: row!.id, secrets: [{ name: 'api_key', set: false }] });
    expect(llmKeyFor(t.db, key, 'deepinfra')).toBeNull();

    // Renamed and turned off too, and the env key changed: still no second row and no key.
    updateIntegration(t.db, row!.id, { name: 'Main model' });
    setEnabled(t.db, row!.id, false);
    expect(seedLlmFromEnv(t.db, testEnv({ DEEPINFRA_API_KEY: OTHER_KEY }), key)).toEqual({ created: [] });
    expect(llmRows(t.db).map((r) => [r.id, r.secrets[0]?.set])).toEqual([[row!.id, false]]);
    expect(auditOf(t.db)).toHaveLength(3);
  });

  it('seeds models from the old settings', () => {
    t = tmpDb();
    const setting = t.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
    setting.run('llm_provider', JSON.stringify('openai'));
    setting.run('llm_model', JSON.stringify('gpt-invented-1'));
    // Env names other choices: the old settings win.
    seedLlmFromEnv(t.db, testEnv({ LLM_PROVIDER: 'deepinfra', LLM_MODEL: 'env/model-x' }), key);
    const choices = getModelChoices(t.db);
    for (const task of ['patient_chat', 'voice_chat', 'classify', 'drafting', 'copilot', 'review_reply', 'content_generate', 'content_series'] as const) {
      expect(choices[task], task).toEqual({ provider: 'openai', model: 'gpt-invented-1' });
    }
    expect(choices.transcription).toEqual({ provider: 'openai', model: 'whisper-1' });

    // Written once: a later boot with other settings changes nothing.
    setting.run('llm_model', JSON.stringify('gpt-invented-2'));
    seedLlmFromEnv(t.db, testEnv(), key);
    expect(getModelChoices(t.db).patient_chat).toEqual({ provider: 'openai', model: 'gpt-invented-1' });

    // No old settings: env's; neither: the defaults.
    const fromEnv = tmpDb();
    const bare = tmpDb();
    try {
      fromEnv.db.prepare("DELETE FROM settings WHERE key IN ('llm_provider', 'llm_model')").run();
      seedLlmFromEnv(fromEnv.db, testEnv({ LLM_PROVIDER: 'deepinfra', LLM_MODEL: 'env/model-x' }), key);
      expect(getModelChoices(fromEnv.db).drafting).toEqual({ provider: 'deepinfra', model: 'env/model-x' });
      expect(getModelChoices(fromEnv.db).transcription).toEqual({ provider: 'deepinfra', model: 'openai/whisper-large-v3-turbo' });
      bare.db.prepare("DELETE FROM settings WHERE key IN ('llm_provider', 'llm_model')").run();
      seedLlmFromEnv(bare.db, testEnv({ LLM_PROVIDER: undefined, LLM_MODEL: undefined }), key);
      expect(getModelChoices(bare.db).patient_chat).toEqual({ provider: 'deepinfra', model: 'google/gemini-3.1-flash-lite' });
      expect(bare.db.prepare("SELECT value FROM settings WHERE key = 'integration.models'").pluck().get()).toBeTypeOf('string');
    } finally {
      fromEnv.cleanup();
      bare.cleanup();
    }
  });

  it('no env key boots and ready is false', () => {
    // The env as an operator writes it, with none of the four LLM variables.
    const source: Record<string, string> = {
      ADMIN_USERNAME: 'owner',
      ADMIN_PASSWORD: 'an invented password',
      WA_BUSINESS_NUMBER: '+16025550101',
      SESSION_SECRET: 'x'.repeat(40),
      SETTINGS_KEY: testEnv().SETTINGS_KEY,
      PUBLIC_URL: 'https://app.example.com',
      DATA_DIR: '/tmp/unused',
    };
    const parsed = parseEnv(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const made = makeDeps({ env: parsed.env });
    t = made.tmp;
    expect(seedLlmFromEnv(made.deps.db, parsed.env, key)).toEqual({ created: [] });
    expect(llmRows(made.deps.db)).toEqual([]);
    const model = createChatModel(made.deps);
    for (const task of ['patient_chat', 'voice_chat', 'classify', 'drafting', 'copilot', 'transcription', 'review_reply', 'content_generate', 'content_series'] as const) {
      expect(model.ready(task), task).toBe(false);
    }
  });
});
