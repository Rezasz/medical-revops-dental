import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowsContext } from './context';
import { RECALL_SUMMARY } from './fixtures';
import { WorkflowsView } from './index';

describe('Play the night on the Workflows list', () => {
  const view = (over: Partial<Parameters<typeof WorkflowsView>[0]> = {}): string =>
    renderToStaticMarkup(
      <WorkflowsContext.Provider value={{ admin: true, narrow: false, practice: 'Test Dental', busyKey: null, onSwitch: () => undefined }}>
        <WorkflowsView workflows={[RECALL_SUMMARY]} outreachPaused={false} scenarios={[]} narrow={false} view="outreach" onView={() => undefined} {...over} />
      </WorkflowsContext.Provider>,
    );

  it('the header links to Recall\'s page only when it is asked to (admins on fictional data)', () => {
    const on = view({ playNight: true });
    expect(on).toContain('Play the night →');
    expect(on).toContain('href="/workflows/recall"');
    expect(view()).not.toContain('Play the night');
  });
});
