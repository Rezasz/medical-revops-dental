import { describe, expect, it } from 'vitest';
import { visiblePanels, WORKFLOW_PANELS, type WorkflowPanel } from './panels';

const Panel: WorkflowPanel['Panel'] = () => null;
const panels: WorkflowPanel[] = [
  { kind: 'recall', title: 'Everyone', Panel },
  { kind: 'recall', title: 'Admins', adminOnly: true, Panel },
  { kind: 'treatment', title: 'Other kind', Panel },
];

describe('workflow panels', () => {
  it('staff get only the unflagged panels of the kind, an admin gets both, another kind gets its own', () => {
    expect(visiblePanels(panels, false, 'recall').map((p) => p.title)).toEqual(['Everyone']);
    expect(visiblePanels(panels, true, 'recall').map((p) => p.title)).toEqual(['Everyone', 'Admins']);
    expect(visiblePanels(panels, true, 'balance').map((p) => p.title)).toEqual([]);
    expect(visiblePanels(panels, true, null)).toEqual([]);
  });

  it('the registry hides Play the night from staff and shows it to an admin', () => {
    expect(visiblePanels(WORKFLOW_PANELS, false, 'recall').map((p) => p.title)).not.toContain('Play the night');
    expect(visiblePanels(WORKFLOW_PANELS, true, 'recall').map((p) => p.title)).toContain('Play the night');
  });
});
