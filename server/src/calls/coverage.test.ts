import { describe, expect, it } from 'vitest';
import { VOICE_COVERAGES, type VoiceCoverage } from '../contracts.js';
import { agentAnswers, DEFAULT_VOICE_SETTINGS, greetingProblem, voiceSettingsSchema } from './coverage.js';

const HUMAN = 'Lorna';

describe('who answers a call', () => {
  it('each coverage mode answers by open hours and the desk', () => {
    const cases = [
      { open: true, desk: 'free' },
      { open: true, desk: 'busy' },
      { open: false, desk: 'free' },
      { open: false, desk: 'busy' },
    ] as const;
    const want: Record<VoiceCoverage, boolean[]> = {
      off: [false, false, false, false],
      after_hours: [false, false, true, true],
      overflow: [false, true, false, false],
      after_hours_overflow: [false, true, true, true],
      always: [true, true, true, true],
    };
    for (const coverage of VOICE_COVERAGES) {
      expect(cases.map((f) => agentAnswers(coverage, f)), coverage).toEqual(want[coverage]);
    }
    // The default is §11's: after hours, plus overflow while open.
    expect(DEFAULT_VOICE_SETTINGS.coverage).toBe('after_hours_overflow');
  });

  it('settings refuse a greeting without virtual assistant or with an outbound hit', () => {
    expect(greetingProblem(DEFAULT_VOICE_SETTINGS.greeting, HUMAN)).toBeNull();
    // Case-folded: the disclosure may be written in any case.
    expect(greetingProblem("Hi, you've reached the practice's VIRTUAL Assistant.", HUMAN)).toBeNull();
    expect(greetingProblem("Hi, you've reached the front desk. How can I help?", HUMAN)).toBe('greeting_disclosure');
    // An outbound hit: a price, or the assistant passing itself off as the human.
    expect(greetingProblem("Hi, I'm the virtual assistant. A cleaning is only $89 this month.", HUMAN)).toBe('greeting_unsafe');
    expect(greetingProblem(`Hi, this is ${HUMAN}, your virtual assistant.`, HUMAN)).toBe('greeting_unsafe');
    // The shape: 1 to 400 characters, a known coverage, nothing else.
    expect(voiceSettingsSchema.safeParse({ coverage: 'always', greeting: '' }).success).toBe(false);
    expect(voiceSettingsSchema.safeParse({ coverage: 'always', greeting: 'a'.repeat(401) }).success).toBe(false);
    expect(voiceSettingsSchema.safeParse({ coverage: 'sometimes', greeting: 'Hi.' }).success).toBe(false);
    expect(voiceSettingsSchema.safeParse({ coverage: 'always', greeting: 'Hi.', extra: 1 }).success).toBe(false);
    expect(voiceSettingsSchema.safeParse({ coverage: 'always', greeting: 'Hi.' }).success).toBe(true);
  });
});
