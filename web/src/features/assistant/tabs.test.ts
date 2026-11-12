import { describe, expect, it } from 'vitest';
import { NAV_ITEMS } from '../../app/nav';
import { assistantTabs, isCurrentTab } from './tabs';

describe('assistant tabs', () => {
  it("a role's Assistant tabs are its assistant-section nav items, in order", () => {
    for (const role of ['admin', 'staff'] as const) {
      const items = NAV_ITEMS.filter((i) => i.section === 'assistant' && i.roles.includes(role));
      expect(assistantTabs(role)).toEqual(items.map((i) => ({ path: i.path, label: i.label })));
      expect(assistantTabs(role).map((t) => t.path), role).toContain('/playground');
    }
    // Nothing from another section.
    expect(assistantTabs('admin').map((t) => t.path)).not.toContain('/inbox');
  });
});

describe('the current tab', () => {
  it('is marked on its own path and on any path below it, at a segment boundary', () => {
    expect(isCurrentTab('/assistant/scenarios', '/assistant/scenarios')).toBe(true);
    expect(isCurrentTab('/assistant/scenarios', '/assistant/scenarios/new-patient')).toBe(true);
    expect(isCurrentTab('/assistant/knowledge', '/assistant/knowledge/12')).toBe(true);
    expect(isCurrentTab('/assistant/scenarios', '/assistant/scenarios/')).toBe(true);
    // A longer name is another page, and a parent is not below its child.
    expect(isCurrentTab('/assistant/scenarios', '/assistant/scenariosx')).toBe(false);
    expect(isCurrentTab('/assistant/scenarios', '/assistant/scenariosx/new-patient')).toBe(false);
    expect(isCurrentTab('/assistant/scenarios/new-patient', '/assistant/scenarios')).toBe(false);
    expect(isCurrentTab('/assistant/scenarios', '/assistant/knowledge')).toBe(false);
    expect(isCurrentTab('/playground', '/')).toBe(false);
  });
});
