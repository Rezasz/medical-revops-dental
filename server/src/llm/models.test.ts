import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, tmpDb, type TmpDb } from '../../test/helpers.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { chatModelFor, getModelChoices, InvalidModelChoiceError, modelChoices, saveModelChoices } from './models.js';

let t: TmpDb | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
});

const stored = (db: TmpDb['db']) => db.prepare("SELECT value FROM settings WHERE key = 'integration.models'").pluck().get() as string | undefined;
const FLASH = { provider: 'deepinfra', model: 'google/gemini-3.1-flash-lite' };

describe('model choices', () => {
  it('defaults fill missing tasks', () => {
    t = tmpDb();
    // Nothing stored: every text task is DeepInfra's Flash Lite, transcription its Whisper (spec §11).
    expect(getModelChoices(t.db)).toEqual({
      patient_chat: FLASH,
      voice_chat: FLASH,
      classify: FLASH,
      drafting: FLASH,
      copilot: FLASH,
      transcription: { provider: 'deepinfra', model: 'openai/whisper-large-v3-turbo' },
      review_reply: FLASH,
      content_generate: FLASH,
      content_series: FLASH,
    });
    // One task stored, one stored badly, one unknown: the stored one only, defaults for the rest.
    t.db
      .prepare("INSERT INTO settings (key, value) VALUES ('integration.models', ?)")
      .run(JSON.stringify({ classify: { provider: 'openai', model: 'gpt-invented-mini' }, drafting: { provider: 'openai', model: 'has space' }, nope: FLASH }));
    const choices = getModelChoices(t.db);
    expect(choices.classify).toEqual({ provider: 'openai', model: 'gpt-invented-mini' });
    expect(choices.drafting).toEqual(FLASH);
    expect(Object.keys(choices)).toHaveLength(9);
  });

  it('save returns only changed tasks', () => {
    t = tmpDb();
    // Same as the default: nothing changes and nothing is written.
    expect(saveModelChoices(t.db, { patient_chat: { provider: 'deepinfra', model: 'google/gemini-3.1-flash-lite' } }).changed).toEqual([]);
    expect(stored(t.db)).toBeUndefined();

    const saved = saveModelChoices(t.db, {
      voice_chat: { provider: 'openai', model: 'gpt-invented-fast' },
      patient_chat: { provider: 'deepinfra', model: 'google/gemini-3.1-flash-lite' },
      classify: { provider: 'deepinfra', model: 'meta/invented-8b' },
    });
    expect(saved.changed).toEqual(['voice_chat', 'classify']);
    expect(saved.choices.voice_chat).toEqual({ provider: 'openai', model: 'gpt-invented-fast' });
    expect(saved.choices.patient_chat).toEqual(FLASH);
    // Written: only the changed tasks are stored, so the defaults still fill the others.
    expect(JSON.parse(stored(t.db)!)).toEqual({ voice_chat: { provider: 'openai', model: 'gpt-invented-fast' }, classify: { provider: 'deepinfra', model: 'meta/invented-8b' } });
    expect(getModelChoices(t.db)).toEqual(saved.choices);

    // Saving the same again changes nothing.
    expect(saveModelChoices(t.db, { voice_chat: { provider: 'openai', model: 'gpt-invented-fast' } }).changed).toEqual([]);
  });

  it('rejects a bad model name', () => {
    t = tmpDb();
    const bad = [
      { classify: { provider: 'openai', model: 'has space' } },
      { classify: { provider: 'openai', model: '' } },
      { classify: { provider: 'openai', model: 'x'.repeat(121) } },
      { classify: { provider: 'openai', model: 'semi;colon' } },
      { classify: { provider: 'other', model: 'gpt-x' } },
      { classify: { provider: 'openai', model: 'gpt-x', extra: 1 } },
      { not_a_task: { provider: 'openai', model: 'gpt-x' } },
    ];
    for (const patch of bad) {
      let thrown: unknown;
      try {
        // A good task first: nothing is written when any entry is bad.
        saveModelChoices(t.db, { drafting: { provider: 'openai', model: 'gpt-good' }, ...patch } as never);
      } catch (err) {
        thrown = err;
      }
      expect(thrown, JSON.stringify(patch)).toBeInstanceOf(InvalidModelChoiceError);
      expect((thrown as InvalidModelChoiceError).task).toBe(Object.keys(patch)[0]);
      expect(stored(t.db)).toBeUndefined();
    }
    // 120 characters of the allowed set is a model name.
    expect(saveModelChoices(t.db, { classify: { provider: 'openai', model: `a/b:c.d_e-${'x'.repeat(110)}` } }).changed).toEqual(['classify']);
  });

  it('modelChoices lists the distinct ready choices, and chatModelFor forces one on every request', async () => {
    const made = makeDeps();
    t = made.tmp;
    const { deps } = made;
    const key = parseSettingsKey(deps.env.SETTINGS_KEY);
    // No key: nothing to offer.
    expect(modelChoices(deps)).toEqual([]);
    const row = createIntegration(deps.db, { kind: 'llm', provider: 'deepinfra', name: 'Invented DeepInfra', config: {} });
    setSecret(deps.db, key, row.id, 'api_key', 'invented-key-0001');
    setEnabled(deps.db, row.id, true);
    saveModelChoices(deps.db, { classify: { provider: 'deepinfra', model: 'meta/invented-8b' }, drafting: { provider: 'openai', model: 'gpt-invented' } });
    expect(modelChoices(deps)).toEqual([
      { provider: 'deepinfra', model: 'google/gemini-3.1-flash-lite', label: 'DeepInfra · google/gemini-3.1-flash-lite' },
      { provider: 'deepinfra', model: 'meta/invented-8b', label: 'DeepInfra · meta/invented-8b' },
    ]);

    const forced = chatModelFor(deps, { provider: 'deepinfra', model: 'meta/invented-8b' });
    await forced.complete({ task: 'patient_chat', messages: [{ role: 'user', content: 'hello' }] });
    expect(deps.chatModel.requests[0]).toMatchObject({ task: 'patient_chat', provider: 'deepinfra', model: 'meta/invented-8b' });
    expect(forced.ready('patient_chat')).toBe(true);
    expect(chatModelFor(deps, { provider: 'openai', model: 'gpt-invented' }).ready('patient_chat')).toBe(false);
  });
});
