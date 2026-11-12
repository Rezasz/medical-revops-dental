import { describe, expect, it } from 'vitest';
import { PATTERN_VIEWS } from './patterns';
import { WORKFLOW_PANELS } from './panels';
import { visibleTabs, WORKFLOW_TABS, type WorkflowTab } from './tabs';

const Tab: WorkflowTab['Tab'] = () => null;
const tabs: WorkflowTab[] = [
  { id: 'diagram', label: 'Diagram', adminOnly: false, Tab },
  { id: 'settings', label: 'Settings', adminOnly: true, Tab },
  { id: 'runs', label: 'Runs', adminOnly: false, patterns: ['cadence'], Tab },
];

describe('workflow tabs', () => {
  it('staff do not see an admin-only tab, and a tab with patterns shows only for them', () => {
    expect(visibleTabs(tabs, false, 'cadence').map((t) => t.id)).toEqual(['diagram', 'runs']);
    expect(visibleTabs(tabs, true, 'cadence').map((t) => t.id)).toEqual(['diagram', 'settings', 'runs']);
    expect(visibleTabs(tabs, true, 'exception').map((t) => t.id)).toEqual(['diagram', 'settings']);
    expect(visibleTabs(tabs, false, 'report').map((t) => t.id)).toEqual(['diagram']);
  });

  it('the page ships the Diagram tab, no panel yet, and the cadence view', () => {
    expect(WORKFLOW_TABS.map((t) => t.id)).toContain('diagram');
    expect(WORKFLOW_TABS[0]).toMatchObject({ id: 'diagram', label: 'Diagram', adminOnly: false });
    expect(WORKFLOW_PANELS).toEqual([]);
    expect(PATTERN_VIEWS.map((v) => v.pattern)).toEqual(['cadence']);
  });
});
