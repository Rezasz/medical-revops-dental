import { describe, expect, it } from 'vitest';
import type { Channel } from '../contracts.js';
import { GUARDRAIL_CARDS } from '../assistant/guardrails/cards.js';
import { NO_SCENARIO_VIA } from '../assistant/policy.js';
import { SCREENING_SCENARIO } from '../assistant/screening.js';
import { ATLANTIC_SCENARIOS } from '../seed/atlanticSetup.js';
import { WORKFLOW_SEEDS } from '../workflows/seeds.js';
import { neverSurveyAfter, surveySkip } from './eligible.js';

const NOW = new Date('2026-11-10T17:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const ok = { channel: 'sms' as Channel | null, demo: false, vias: [] as string[], lastSurveyAt: null as string | null, optedOut: false };

describe('surveySkip', () => {
  it('only sms, email and whatsapp; never after an emergency or a complaint; once per address in 30 days; never demo; never opted out', () => {
    expect(surveySkip(ok, NOW)).toBeNull();
    for (const channel of ['sms', 'email', 'whatsapp'] as const) expect(surveySkip({ ...ok, channel }, NOW)).toBeNull();
    for (const channel of ['webchat', 'voice', 'social', 'form', null] as const) expect(surveySkip({ ...ok, channel }, NOW)).toBe('channel');

    expect(surveySkip({ ...ok, vias: ['card:emergency'] }, NOW)).toBe('emergency_or_complaint');
    expect(surveySkip({ ...ok, vias: ['reschedule', 'card:complaint'] }, NOW)).toBe('emergency_or_complaint');
    expect(surveySkip({ ...ok, vias: ['emergency_broken_tooth'] }, NOW)).toBe('emergency_or_complaint');
    expect(surveySkip({ ...ok, vias: ['complaint'] }, NOW)).toBe('emergency_or_complaint');
    // other cards (money, clinical) and other scenarios do not stop a survey
    expect(surveySkip({ ...ok, vias: ['card:money', 'card:clinical', 'reschedule'] }, NOW)).toBeNull();

    // 30 days is the line: a survey 29 days 23 hours ago is recent, one 30 days ago is not
    expect(surveySkip({ ...ok, lastSurveyAt: ago(29 * DAY + 23 * 3_600_000) }, NOW)).toBe('recent');
    expect(surveySkip({ ...ok, lastSurveyAt: ago(30 * DAY) }, NOW)).toBeNull();
    expect(surveySkip({ ...ok, lastSurveyAt: ago(31 * DAY) }, NOW)).toBeNull();
    expect(surveySkip({ ...ok, lastSurveyAt: ago(0) }, NOW)).toBe('recent');

    expect(surveySkip({ ...ok, demo: true }, NOW)).toBe('demo');
    expect(surveySkip({ ...ok, optedOut: true }, NOW)).toBe('opted_out');
  });

  it('names the first reason when several apply, in the order channel, demo, emergency_or_complaint, recent, opted_out', () => {
    const all = { channel: 'voice' as Channel | null, demo: true, vias: ['card:emergency'], lastSurveyAt: ago(DAY), optedOut: true };
    expect(surveySkip(all, NOW)).toBe('channel');
    expect(surveySkip({ ...all, channel: 'sms' }, NOW)).toBe('demo');
    expect(surveySkip({ ...all, channel: 'sms', demo: false }, NOW)).toBe('emergency_or_complaint');
    expect(surveySkip({ ...all, channel: 'sms', demo: false, vias: [] }, NOW)).toBe('recent');
    expect(surveySkip({ ...all, channel: 'sms', demo: false, vias: [], lastSurveyAt: null }, NOW)).toBe('opted_out');
  });

  it('one matcher says which hand-offs a survey never follows, for every via the engine can write', () => {
    // The engine's hand-off vias: a card's, a placed scenario's key (or none), the screening's, a workflow hint's, and its
    // own literals (assistant/engine.ts)
    const vias = [
      ...GUARDRAIL_CARDS.map((c) => `card:${c.id}`),
      ...ATLANTIC_SCENARIOS.map((s) => s.key),
      SCREENING_SCENARIO,
      NO_SCENARIO_VIA,
      ...WORKFLOW_SEEDS.map((w) => `wf:${w.key}`),
      ...['blocked_reply', 'card:clinical', 'failed', 'flag', 'keyword', 'language', 'media', 'opt_out', 'phrase', 'reply_cap'],
    ];
    expect(vias.length).toBeGreaterThan(40);
    expect([...new Set(vias.filter(neverSurveyAfter))].sort()).toEqual(['card:complaint', 'card:emergency', 'complaint', 'emergency_broken_tooth']);
  });
});
