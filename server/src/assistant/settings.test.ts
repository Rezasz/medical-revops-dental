import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { ATLANTIC_STAFF } from '../seed/atlantic.js';
import { ATLANTIC_ASSISTANT } from '../seed/atlanticSetup.js';
import { GUARDRAIL_CARDS } from './guardrails/cards.js';
import {
  DEFAULT_ASSISTANT_SETTINGS,
  enabledCards,
  getAssistantSettings,
  getGuardrailToggles,
  humanFirstName,
  saveAssistantSettings,
  saveGuardrailEdits,
  saveGuardrailToggles,
} from './settings.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

describe('assistant settings', () => {
  it('the save refuses a wording for a card whose wording is fixed (FD-169)', () => {
    tmp = tmpDb();
    const { db } = tmp;
    expect(() => saveGuardrailEdits(db, { rules: { patient_privacy: 'Anything goes.' }, custom: [], next: 1 })).toThrow();
    expect(() => saveGuardrailEdits(db, { rules: { minimum_necessary: 'Anything goes.' }, custom: [], next: 1 })).toThrow();
    saveGuardrailEdits(db, { rules: { money: 'Never quote a price.' }, custom: [], next: 1 });
    expect(enabledCards(db).find((c) => c.id === 'money')?.rule).toBe('Never quote a price.');
  });

  it('the default is neutral, and saved settings read back; a bad saved value reads as the default', () => {
    tmp = tmpDb();
    const { db } = tmp;
    expect(DEFAULT_ASSISTANT_SETTINGS.human_name).toBe('Dana');
    expect(DEFAULT_ASSISTANT_SETTINGS.languages).toEqual(['en']);
    // The install's words come from its seed, so no name is typed here to prove the default leaves it out.
    const installWords = [...new Set([...ATLANTIC_STAFF.flatMap((m) => [m.first_name, m.last_name]).filter((w) => w !== '' && w !== 'Dr.'), ATLANTIC_ASSISTANT.human_name, 'Atlantic'])];
    expect(installWords.length).toBeGreaterThanOrEqual(4);
    const defaults = JSON.stringify(DEFAULT_ASSISTANT_SETTINGS);
    for (const word of installWords) expect(defaults).not.toContain(word);
    expect(getAssistantSettings(db)).toEqual(DEFAULT_ASSISTANT_SETTINGS);

    const mine = { ...DEFAULT_ASSISTANT_SETTINGS, human_name: 'Rosa Vint', languages: ['en', 'es'] as ('en' | 'es')[] };
    saveAssistantSettings(db, mine);
    expect(getAssistantSettings(db)).toEqual(mine);
    expect(humanFirstName(getAssistantSettings(db))).toBe('Rosa');
    expect(() => saveAssistantSettings(db, { ...mine, languages: [] })).toThrow();

    db.prepare("UPDATE settings SET value = '{\"name\":1}' WHERE key = 'assistant'").run();
    expect(getAssistantSettings(db)).toEqual(DEFAULT_ASSISTANT_SETTINGS);
  });

  it('switched-off cards leave enabledCards; an always-on card cannot be switched off', () => {
    tmp = tmpDb();
    const { db } = tmp;
    expect(getGuardrailToggles(db)).toEqual({ off: [] });
    expect(enabledCards(db)).toEqual(GUARDRAIL_CARDS);
    saveGuardrailToggles(db, { off: ['off_topic', 'money'] });
    expect(getGuardrailToggles(db)).toEqual({ off: ['off_topic'] });
    expect(enabledCards(db).map((c) => c.id)).toEqual(GUARDRAIL_CARDS.filter((c) => c.id !== 'off_topic').map((c) => c.id));
    expect(() => saveGuardrailToggles(db, { off: ['nonsense' as 'money'] })).toThrow();
  });
});
