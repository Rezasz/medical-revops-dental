import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowsContext, type WorkflowsCtx } from '../workflows/context';
import { PATTERN_VIEWS } from '../workflows/patterns';
import { PatternSettingsForm } from '../workflows/PatternSettingsForm';
import { ExceptionDiagram } from './ExceptionDiagram';
import { ExceptionWorkflowCard } from './ExceptionWorkflowCard';
import { FROB_SUMMARY } from './fixtures';

const ctx = (over: Partial<WorkflowsCtx> = {}): WorkflowsCtx => ({ admin: false, narrow: false, practice: 'Atlantic Dental', busyKey: null, onSwitch: () => undefined, ...over });
const draw = (over: Partial<WorkflowsCtx> = {}, w = FROB_SUMMARY): string =>
  renderToStaticMarkup(
    <WorkflowsContext.Provider value={ctx(over)}>
      <ExceptionWorkflowCard workflow={w} />
    </WorkflowsContext.Provider>,
  );

describe('the exception workflow card', () => {
  it('reads its name and status, shows the engine\'s figures, and opens the workflow', () => {
    const html = draw();
    expect(html).toContain('<li');
    expect(html).toContain('Frobnication check');
    expect(html).toContain('href="/workflows/frobnicate"');
    expect(html).toMatch(/wf-status wf-status--on[^>]*>On</);
    for (const text of ['>4<', '>open<', '>5<', '>cleared this week<', '>6 of 40<', '>failed<']) expect(html).toContain(text);
    expect(html).not.toContain('NaN');
    // The card is FD-45's: the name, the status and the figures, and no line of its own beyond them.
    expect(html).not.toContain('Every gizmo is checked before it is used.');
  });

  it('draws no numbers of its own: a card with no figures shows none', () => {
    const html = draw({}, { ...FROB_SUMMARY, figures: [] });
    expect(html).toContain('Frobnication check');
    expect(html).not.toContain('wf-stat__value');
  });

  it('an off workflow reads Off and is dimmed; the status is a chip, not a switch, for everyone', () => {
    const off = draw({ admin: true }, { ...FROB_SUMMARY, status: 'off' });
    expect(off).toMatch(/wf-status[^>]*>Off</);
    expect(off).toContain('wf-card--off');
    expect(off).not.toContain('role="switch"');
  });

  it('narrow: the name, the status and the figures in one row', () => {
    const html = draw({ narrow: true });
    expect(html).toContain('wf-card--narrow');
    for (const text of ['Frobnication check', '4 open', '5 cleared this week', '6 of 40 failed']) expect(html).toContain(text);
  });

  it('a name or figure with markup in it is text', () => {
    const html = draw({}, { ...FROB_SUMMARY, name: 'A <b>bold</b> name', figures: [{ value: '<i>1</i>', label: 'x' }] });
    expect(html).toContain('A &lt;b&gt;bold&lt;/b&gt; name');
    expect(html).toContain('&lt;i&gt;1&lt;/i&gt;');
    expect(html).not.toMatch(/<(b|i)>/);
  });

  it('is how the Workflows pages draw every pattern-3 workflow', () => {
    const view = PATTERN_VIEWS.find((v) => v.pattern === 'exception');
    expect(view?.Card).toBe(ExceptionWorkflowCard);
    expect(view?.Diagram).toBe(ExceptionDiagram);
    expect(view?.Settings).toBe(PatternSettingsForm);
  });
});
