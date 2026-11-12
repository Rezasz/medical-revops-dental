import type { TreatmentFunnel, TreatmentOpenItem } from '@contracts';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WORKFLOW_PANELS } from '../panels';
import { FunnelBars, ReasonChips, TreatmentPanel, WaitingRow } from './TreatmentPanel';

const funnel: TreatmentFunnel = {
  days: 90,
  priority: null,
  stages: [
    { key: 'presented', count: 160 },
    { key: 'contacted', count: 100 },
    { key: 'replied', count: 61 },
    { key: 'reason', count: 40 },
    { key: 'scheduled', count: 61 },
    { key: 'completed', count: 20 },
  ],
  reasons: { cost: 12, timing: 5 },
};
const item: TreatmentOpenItem = { run_id: 4, patient_id: 'pat_1', name: 'Quill Testperson', plan_id: 'plan_1', priority: 'A', step_label: 'Day 14', reason: null, reason_at: null, follow_up_on: null };
const NOW = new Date('2026-11-10T17:00:00.000Z');
const noop = (): void => undefined;

describe('the Acceptance panel', () => {
  it('is registered once, for treatment follow-up, under the title Acceptance', () => {
    expect(WORKFLOW_PANELS.filter((p) => p.kind === 'treatment').map((p) => [p.title, p.Panel])).toEqual([['Acceptance', TreatmentPanel]]);
  });

  it('draws six bars with their counts and shares in mono, the conversions between them, and the acceptance in the accent', () => {
    const html = renderToStaticMarkup(<FunnelBars funnel={funnel} />);
    for (const text of ['160 · 100%', '100 · 63%', '61 · 38%', '40 · 25%', '20 · 13%', '63% of Presented', '61% of Contacted', '33% of Scheduled']) expect(html).toContain(text);
    expect((html.match(/class="tp-bar[ "]/g) ?? []).length).toBe(6);
    // Only the scheduled bar carries the accent; the headline repeats it.
    expect((html.match(/tp-bar--accent/g) ?? []).length).toBe(1);
    expect(html).toMatch(/tp-bar--accent[^>]*>(?:(?!<\/li>).)*Scheduled/);
    expect(html).toContain('Acceptance 38%: 61 of 160 presented plans are scheduled');
    // Bar widths are shares of presented.
    expect(html).toContain('style="width:100%"');
    expect(html).toContain('style="width:63%"');
  });

  it('an empty window reads in zeros and dashes', () => {
    const html = renderToStaticMarkup(<FunnelBars funnel={{ ...funnel, stages: funnel.stages.map((s) => ({ ...s, count: 0 })) }} />);
    expect(html).toContain('0 · —');
    expect(html).toContain('Acceptance —: no plans presented in this window');
    expect(html).not.toMatch(/NaN|Infinity/);
    expect(renderToStaticMarkup(<ReasonChips funnel={{ ...funnel, reasons: {} }} />)).toContain('No reasons recorded in this window.');
  });

  it('the reasons are chips with their counts', () => {
    const html = renderToStaticMarkup(<ReasonChips funnel={funnel} />);
    expect(html).toContain('Cost 12');
    expect(html).toContain('Timing 5');
    expect(html).not.toContain('Fear');
  });

  it('a waiting row links the name to the patient page, shows the priority and the step, and offers every reason', () => {
    const html = renderToStaticMarkup(<WaitingRow item={item} now={NOW} onSave={noop} busy={false} error={null} />);
    expect(html).toContain('href="/patients/pat_1"');
    expect(html).toContain('>Quill Testperson</a>');
    expect(html).toContain('>A</span>');
    expect(html).toContain('Day 14');
    for (const label of ['Choose a reason', 'Cost', 'Fear or anxiety', 'Timing', 'Insurance', 'Needs to talk to family', 'Wants to wait', 'Second opinion']) expect(html).toContain(`>${label}</option>`);
    expect(html).not.toContain('No response</option>');
    // No reason chosen: no date field, and Save is off.
    expect(html).not.toContain('Follow up on');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Save/);
  });

  it('a name is text, never markup; a patient with no name shows the id; an error shows in the row', () => {
    const hostile = renderToStaticMarkup(<WaitingRow item={{ ...item, name: '<img src=x onerror=alert(1)>' }} now={NOW} onSave={noop} busy={false} error={null} />);
    expect(hostile).not.toContain('<img');
    expect(hostile).toContain('&lt;img');
    expect(renderToStaticMarkup(<WaitingRow item={{ ...item, name: null }} now={NOW} onSave={noop} busy={false} error={null} />)).toContain('>pat_1</a>');
    const failed = renderToStaticMarkup(<WaitingRow item={item} now={NOW} onSave={noop} busy={false} error="no_plan" />);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('no_plan');
  });
  // FD-123: the row's reason, date and problem are model.ts's reducer; here a row is rendered part way through.
  it('a row shows the date field, with its hint, for family and wait only; a problem shows under it', () => {
    const row = (reason: string, date = '', problem: string | null = null): string => renderToStaticMarkup(<WaitingRow item={item} now={NOW} onSave={noop} busy={false} error={null} initial={{ reason, date, problem }} />);
    expect(row('spouse')).toContain('Follow up on');
    expect(row('spouse')).toContain('2026-11-11 to 2027-02-08');
    expect(row('wait')).toContain('Follow up on');
    expect(row('wait')).toContain('2026-11-11 to 2027-11-10');
    for (const reason of ['cost', 'fear', 'timing', 'insurance', 'second_opinion', '']) expect(row(reason), reason).not.toContain('Follow up on');
    expect(row('spouse', '2027-02-09', 'Pick a date up to 90 days ahead.')).toContain('Pick a date up to 90 days ahead.');
    expect(row('spouse', '2026-12-01')).toContain('value="2026-12-01"');
    // A chosen reason turns Save on.
    expect(row('cost')).not.toMatch(/<button[^>]*disabled/);
  });
});
