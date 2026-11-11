import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { getAssistantSettings, saveAssistantSettings, saveGuardrailToggles } from '../assistant/settings.js';
import { saveCallbackHours } from '../callbacks/book.js';
import { setSetting } from '../db/settings.js';
import { createDoc, updateDoc } from '../knowledge/store.js';
import { getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { runModel, SETUP_PARTS, setupFingerprint } from './fingerprint.js';

let tmp: TmpDb | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
});

describe('setupFingerprint', () => {
  it('the fingerprint moves with scenarios, persona, guardrail toggles, practice profile, callback hours or model, and not with languages', () => {
    tmp = tmpDb();
    const { db } = tmp;
    expect(Object.keys(SETUP_PARTS).sort()).toEqual(['assistant', 'callback_hours', 'guardrails', 'knowledge', 'model', 'practice_profile', 'scenarios']);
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

    // The model the chat model calls: the settings', not the env's first-boot default.
    expect(runModel(db)).toBe('openai:gpt-test');
    setSetting(db, 'llm_model', 'gpt-other');
    expect(runModel(db)).toBe('openai:gpt-other');
    moved('model');
    setSetting(db, 'llm_provider', 'deepinfra');
    expect(runModel(db)).toBe('deepinfra:gpt-other');
    moved('provider');

    // And languages again, from a changed setup.
    saveAssistantSettings(db, { ...getAssistantSettings(db), languages: ['es'] });
    expect(setupFingerprint(db), 'languages again').toBe(last);
  });
});
