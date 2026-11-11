import { PLAYGROUND_CHANNELS, type TurnStep } from '@contracts';
import { describe, expect, it } from 'vitest';
import { CHANNEL_OPTIONS, OUTCOME_LABELS, STEP_LABELS } from './labels';

// Every kind, checked against the type both ways: a kind added to TurnStep fails to compile here until it is listed.
const KINDS = {
  identified: true,
  guard_in: true,
  responder: true,
  classified: true,
  policy: true,
  action: true,
  completion: true,
  reply: true,
  guard_out: true,
  gate: true,
  handoff: true,
  error: true,
} satisfies Record<TurnStep['kind'], true>;

describe('playground labels', () => {
  it('every step kind has a label and an icon', () => {
    const kinds = Object.keys(KINDS) as TurnStep['kind'][];
    expect(Object.keys(STEP_LABELS).sort()).toEqual([...kinds].sort());
    expect(kinds.map((k) => STEP_LABELS[k].label)).toEqual([
      'Identified',
      'Guardrail in',
      'Responder',
      'Classified',
      'Policy',
      'Action',
      'Completion',
      'Reply',
      'Guardrail out',
      'Gate',
      'Handoff',
      'Error',
    ]);
    for (const k of kinds) expect(STEP_LABELS[k].icon, k).toBeTruthy();
    // Each kind is told apart by its icon too.
    expect(new Set(kinds.map((k) => STEP_LABELS[k].icon)).size).toBe(kinds.length);
    for (const o of ['replied', 'drafted', 'handed_off', 'blocked', 'skipped', 'failed', 'opted_out'] as const) expect(OUTCOME_LABELS[o].label, o).toMatch(/\S/);
  });

  it('the channel control offers SMS, WhatsApp, Email, Website chat and Call, each with an icon', () => {
    expect(CHANNEL_OPTIONS.map((c) => c.value)).toEqual([...PLAYGROUND_CHANNELS]);
    expect(CHANNEL_OPTIONS.map((c) => c.label)).toEqual(['SMS', 'WhatsApp', 'Email', 'Website chat', 'Call']);
    for (const c of CHANNEL_OPTIONS) expect(c.icon, c.value).toBeTruthy();
  });
});
