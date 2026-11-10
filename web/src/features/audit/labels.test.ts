import { AUDIT_ACTIONS, type AuditAction } from '@contracts';
import { describe, expect, it } from 'vitest';
import { actionLabel, AUDIT_ACTION_LABELS } from './labels';

describe('audit labels', () => {
  it('every action has a label', () => {
    const actions = Object.keys(AUDIT_ACTIONS) as AuditAction[];
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      const label = (AUDIT_ACTION_LABELS as Partial<Record<string, string>>)[action];
      expect(label, action).toBeTypeOf('string');
      expect(label!.trim(), action).not.toBe('');
    }
    // No label for an action that does not exist, and no two actions share one.
    expect(Object.keys(AUDIT_ACTION_LABELS).sort()).toEqual([...actions].sort());
    expect(new Set(Object.values(AUDIT_ACTION_LABELS)).size).toBe(actions.length);
  });

  it('an action the page does not know yet shows as its key', () => {
    expect(actionLabel('session.sign_in')).toBe(AUDIT_ACTION_LABELS['session.sign_in']);
    expect(actionLabel('future.unknown_action')).toBe('future.unknown_action');
  });
});
