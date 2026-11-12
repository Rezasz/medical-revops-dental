import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowsContext } from './context';
import { NOW, PRACTICE, RECALL_DETAIL, RECALL_SUMMARY } from './fixtures';
import { WorkflowsView } from './index';
import { PageHeader } from './WorkflowPage';

const list = (over: Partial<Parameters<typeof WorkflowsView>[0]> = {}): string =>
  renderToStaticMarkup(
    <WorkflowsContext.Provider value={{ admin: true, narrow: over.narrow === true, practice: PRACTICE, busyKey: null, onSwitch: () => undefined }}>
      <WorkflowsView workflows={[RECALL_SUMMARY]} outreachPaused={false} scenarios={[]} narrow={false} view="outreach" onView={() => undefined} {...over} />
    </WorkflowsContext.Provider>,
  );

describe('New workflow on the list', () => {
  it('is a button when the page gives one (an admin), and is not there without it', () => {
    expect(list({ onNew: () => undefined })).toContain('>New workflow<');
    expect(list()).not.toContain('New workflow');
  });

  it('is hidden on a narrow screen even for an admin', () => {
    expect(list({ onNew: () => undefined, narrow: true })).not.toContain('New workflow');
  });
});

describe('Archive', () => {
  it('sits in the header for an admin on a workflow that is off and not seeded, and nowhere else', () => {
    const off = { ...RECALL_DETAIL, status: 'off' as const, seeded: false };
    const withMenu = renderToStaticMarkup(<PageHeader workflow={off} now={NOW} menu={<button type="button">Archive</button>} />);
    expect(withMenu).toContain('wf-head__menu');
    expect(withMenu).toContain('>Archive<');
    expect(renderToStaticMarkup(<PageHeader workflow={off} now={NOW} />)).not.toContain('Archive');
  });
});
