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

  it('the page ships the Diagram tab, and each registry holds distinct entries with the cadence view', () => {
    expect(WORKFLOW_TABS.map((t) => t.id)).toContain('diagram');
    expect(WORKFLOW_TABS[0]).toMatchObject({ id: 'diagram', label: 'Diagram', adminOnly: false });
    // Union-merged lists that later tasks each add a line to: pin their shape, never their length.
    const panels = WORKFLOW_PANELS.map((p) => `${p.kind}:${p.title}`);
    const patterns = PATTERN_VIEWS.map((v) => v.pattern);
    expect(new Set(panels).size).toBe(panels.length);
    expect(new Set(patterns).size).toBe(patterns.length);
    expect(patterns).toContain('cadence');
  });

  it('Runs is a cadence tab for everyone, and sits after Diagram', () => {
    const runs = WORKFLOW_TABS.find((t) => t.id === 'runs');
    expect(runs).toMatchObject({ id: 'runs', label: 'Runs', adminOnly: false, patterns: ['cadence'] });
    expect(WORKFLOW_TABS.findIndex((t) => t.id === 'runs')).toBeGreaterThan(WORKFLOW_TABS.findIndex((t) => t.id === 'diagram'));
    expect(visibleTabs(WORKFLOW_TABS, false, 'cadence').map((t) => t.id)).toContain('runs');
    expect(visibleTabs(WORKFLOW_TABS, true, 'exception').map((t) => t.id)).not.toContain('runs');
  });
});
