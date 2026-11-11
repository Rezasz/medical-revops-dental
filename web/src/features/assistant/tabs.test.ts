import { describe, expect, it } from 'vitest';
import { NAV_ITEMS } from '../../app/nav';
import { assistantTabs } from './tabs';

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
