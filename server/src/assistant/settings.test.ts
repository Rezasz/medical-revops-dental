import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { GUARDRAIL_CARDS } from './guardrails/cards.js';
import {
  DEFAULT_ASSISTANT_SETTINGS,
  enabledCards,
  getAssistantSettings,
  getGuardrailToggles,
  humanFirstName,
  saveAssistantSettings,
  saveGuardrailToggles,
} from './settings.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

describe('assistant settings', () => {
  it('the default is neutral, and saved settings read back; a bad saved value reads as the default', () => {
    tmp = tmpDb();
    const { db } = tmp;
    expect(DEFAULT_ASSISTANT_SETTINGS.human_name).toBe('Dana');
    expect(DEFAULT_ASSISTANT_SETTINGS.languages).toEqual(['en']);
    expect(JSON.stringify(DEFAULT_ASSISTANT_SETTINGS)).not.toMatch(/Atlantic|Benita|Ashtiani|Erika/);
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
