import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { getAssistantSettings, saveAssistantSettings, saveGuardrailToggles } from '../assistant/settings.js';
import { saveCallbackHours } from '../callbacks/book.js';
import { createDoc, updateDoc } from '../knowledge/store.js';
import { saveModelChoices } from '../llm/models.js';
import { getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { modelPart, runModel, SETUP_PARTS, setupFingerprint } from './fingerprint.js';

let tmp: TmpDb | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
});

describe('setupFingerprint', () => {
  it('the fingerprint moves with scenarios, persona, guardrail toggles, practice profile, callback hours or model, and not with languages', () => {
    tmp = tmpDb();
    const { db } = tmp;
    expect(Object.keys(SETUP_PARTS).sort()).toEqual(['assistant', 'callback_hours', 'guardrail_rules', 'guardrails', 'knowledge', 'model', 'practice_profile', 'scenarios']);
    const first = setupFingerprint(db);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(setupFingerprint(db)).toBe(first);

    let last = first;
    const moved = (what: string): void => {
      const now = setupFingerprint(db);
      expect(now, what).not.toBe(last);
      last = now;
    };

    // Languages are what a suite gates (FD-43): switching one leaves a passing suite current.
    saveAssistantSettings(db, { ...getAssistantSettings(db), languages: ['en', 'es'] });
    expect(setupFingerprint(db), 'languages').toBe(last);

    upsertScenario(db, ScenarioInput.parse({ key: 'hours', title: 'Hours', when_applies: 'Asks when the practice is open.', steps: '1. Answer.', policy: 'auto', team_key: null }));
    moved('a new scenario');
    upsertScenario(db, ScenarioInput.parse({ key: 'hours', title: 'Hours', when_applies: 'Asks when the practice is open.', steps: '1. Answer.', policy: 'draft', team_key: null }));
    moved("a scenario's policy");

    saveAssistantSettings(db, { ...getAssistantSettings(db), name: 'Juniper' });
    moved('persona name');
    saveAssistantSettings(db, { ...getAssistantSettings(db), guidelines: ['Brief.'] });
    moved('persona guidelines');

    saveGuardrailToggles(db, { off: ['off_topic'] });
    moved('a guardrail switched off');

    savePracticeProfile(db, { ...getPracticeProfile(db), name: 'Saguaro Dental' });
    moved('practice profile');

    saveCallbackHours(db, { teams: {}, lead_minutes: 45 });
    moved('callback hours');

    const doc = { title: 'Hours', source: 'text' as const, source_name: null, body: 'We open early.', enabled: true, review_every_days: 180 as const };
    const made = createDoc(db, doc, null);
    moved('a document added');
    updateDoc(db, made === 'full' ? 0 : made.id, { ...doc, body: 'We open early on weekdays.' });
    moved('a document edited');

    // The model the patient chat calls (FD-83's model per task), not the env's first-boot default.
    expect(runModel(db)).toBe('deepinfra:google/gemini-3.1-flash-lite');
    saveModelChoices(db, { patient_chat: { provider: 'deepinfra', model: 'gpt-other' } });
    expect(runModel(db)).toBe('deepinfra:gpt-other');
    moved('model');
    saveModelChoices(db, { patient_chat: { provider: 'openai', model: 'gpt-other' } });
    expect(runModel(db)).toBe('openai:gpt-other');
    moved('provider');

    // And languages again, from a changed setup.
    saveAssistantSettings(db, { ...getAssistantSettings(db), languages: ['es'] });
    expect(setupFingerprint(db), 'languages again').toBe(last);
  });

  it("the model part is the patient chat's <provider>:<model>, with |classify= only when the classifier's model differs", () => {
    tmp = tmpDb();
    const { db } = tmp;
    // Every text task on one model: the part reads as it did before the model per task.
    saveModelChoices(db, { patient_chat: { provider: 'openai', model: 'gpt-invented' }, classify: { provider: 'openai', model: 'gpt-invented' } });
    expect(modelPart(db)).toBe('openai:gpt-invented');
    expect(SETUP_PARTS.model?.(db)).toBe('openai:gpt-invented');
    const same = setupFingerprint(db);
    // Another task's model is not the assistant's: the fingerprint stays.
    saveModelChoices(db, { drafting: { provider: 'deepinfra', model: 'meta/invented-70b' }, voice_chat: { provider: 'deepinfra', model: 'meta/invented-8b' }, transcription: { provider: 'openai', model: 'whisper-1' } });
    expect(setupFingerprint(db)).toBe(same);
    // The classifier's model differs: appended, and the fingerprint moves.
    saveModelChoices(db, { classify: { provider: 'deepinfra', model: 'meta/invented-8b' } });
    expect(modelPart(db)).toBe('openai:gpt-invented|classify=deepinfra:meta/invented-8b');
    expect(runModel(db)).toBe('openai:gpt-invented');
    expect(setupFingerprint(db)).not.toBe(same);
    // Back to the same model: the part and the fingerprint are as before.
    saveModelChoices(db, { classify: { provider: 'openai', model: 'gpt-invented' } });
    expect(setupFingerprint(db)).toBe(same);
  });
});
