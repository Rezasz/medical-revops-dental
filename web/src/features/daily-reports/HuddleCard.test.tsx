import type { DailyReport } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowsContext } from '../workflows/context';
import { PATTERN_VIEWS } from '../workflows/patterns';
import { BODY, DETAIL, failing, LIVE, REPORT, SUMMARY } from './fixtures';
import { HuddleCard } from './HuddleCard';
import { HuddleView } from './HuddleView';
import { ReportDiagram } from './ReportDiagram';
import { ReportWorkflowCard } from './ReportWorkflowCard';
import { REPORT_VIEWS } from './views';
import { DraftPreviewContext } from '../workflows/draftContext';
import { LiveContext } from '../workflows/context';

const card = (report: DailyReport | null = REPORT): string => renderToStaticMarkup(<HuddleCard report={report} />);

describe('the huddle card', () => {
  it('the header, three tiles, the fill rows and the footer, with names as links to the patient', () => {
    const html = card();
    expect(html).toContain('Morning huddle');
    expect(html).toContain('READ-ONLY');
    expect(html).toContain('Prepared from Dentrix at 7:00 AM · routed to Front Office');
    for (const text of ['Unconfirmed visits', 'Insurance unverified', 'Open balances', 'Fill the open time']) expect(html.toLowerCase()).toContain(text.toLowerCase());
    expect(html).toMatch(/rep-tile__value">2</);
    // "Call first: {name} (waitlist)" and "(90 days overdue)"; the minutes at the right; the emergency row's state.
    expect(html).toContain('Call first: Wilhelmina Strand (waitlist)');
    expect(html).toContain('href="/patients/p_w"');
    expect(html).toContain('Major production · Dr. Test');
    expect(html).toContain('Held until 1 PM');
    expect(html).toContain('2h');
    expect(html).toContain('No patient is contacted from the huddle. Front Office decides who to call.');
    expect(html).toContain('All 15 lines');
    // The lines stay closed until asked for.
    expect(html).not.toContain('rep-lines');
    expect(html).toContain('aria-expanded="false"');
  });

  it('before it is prepared it says when it will be', () => {
    expect(card(null)).toContain('The huddle is prepared at 07:00 on open days.');
    expect(card(null)).not.toContain('rep-tile');
  });

  it('a source that failed reads "Dentrix didn\'t answer" on its lines and the other tiles still read', () => {
    const html = card({ ...REPORT, sources: failing('book') });
    expect(html).toContain('Dentrix didn&#x27;t answer');
    expect(html).not.toContain('Call first');
    expect(html).toMatch(/rep-tile__value">2</);
    const mirror = card({ ...REPORT, sources: failing('mirror') });
    expect(mirror).toContain('rep-tile--failed');
    expect(mirror).toContain('Call first: Wilhelmina Strand');
  });

  it('a name with markup in it is text', () => {
    const html = card({ ...REPORT, body: { ...BODY, fill_the_open_time: [{ ...BODY.fill_the_open_time[1]!, call_first: { patient_id: 'p_w', name: '<b>Bold</b>', why: 'waitlist', days_overdue: null } }] } });
    expect(html).toContain('&lt;b&gt;Bold&lt;/b&gt;');
    expect(html).not.toContain('<b>');
  });
});

describe('the huddle view', () => {
  it('draws all fifteen lines as label and value, with None for an empty list and the alert count in words', () => {
    const html = renderToStaticMarkup(<HuddleView report={{ ...REPORT, body: { ...BODY, high_value: [], referrals_outstanding: 0 } }} />);
    expect(html.match(/rep-line"/g)).toHaveLength(15);
    for (const text of ['Patients today', 'Unconfirmed', 'Insurance unverified', 'High-value patients (priority A)', 'Open balances', 'Medical alerts', 'Open doctor time', 'Hygiene openings', 'Emergency block', 'Waitlist matches', 'Fill the open time', 'Unscheduled treatment', 'Prior authorizations outstanding', 'Referrals outstanding', 'Incomplete notes']) {
      expect(html).toContain(`<dt>${text}</dt>`);
    }
    expect(html).toContain('2 patients flagged in the app');
    expect(html).toContain('2h 10m');
    expect(html).toContain('>None<');
    expect(html).toContain('Zephyrine Quillfeather');
    expect(html).toContain('A patient · Crown prep'); // a name that is gone reads as a patient
  });

  it('is how the huddle is drawn by key', () => {
    expect(REPORT_VIEWS['morning_huddle']).toBe(HuddleView);
  });
});

describe('the report workflow on the Workflows pages', () => {
  const ctx = { admin: false, narrow: false, practice: 'Atlantic Dental', busyKey: null, onSwitch: () => undefined };
  it('the list card shows the schedule, when it was last prepared and the tiles, and opens the workflow', () => {
    const html = renderToStaticMarkup(
      <WorkflowsContext.Provider value={ctx}>
        <ReportWorkflowCard workflow={SUMMARY} />
      </WorkflowsContext.Provider>,
    );
    for (const text of ['Morning huddle', '07:00 · Mon–Fri', 'Tue 07:00', 'last prepared', 'unconfirmed']) expect(html).toContain(text);
    expect(html).toContain('href="/workflows/morning_huddle"');
  });

  it('is how the Workflows pages draw every report', () => {
    const view = PATTERN_VIEWS.find((v) => v.pattern === 'report');
    expect(view?.Card).toBe(ReportWorkflowCard);
    expect(view?.Diagram).toBe(ReportDiagram);
    expect(view?.Settings).toBeDefined();
    expect(PATTERN_VIEWS.find((v) => v.pattern === 'exception')?.Settings).toBe(view?.Settings);
  });

  it('the diagram draws the picture, and only a report workflow draws', () => {
    const live = { pattern: 'report' as const, report: LIVE };
    const html = renderToStaticMarkup(<LiveContext.Provider value={{ live, fetchedAt: 1, failed: false, admin: true }}><ReportDiagram workflow={DETAIL} live={live} /></LiveContext.Provider>);
    for (const text of ['07:00 · Mon–Fri', '✓ Patient schedule', 'Today card', 'Push to Front Office', 'Read-only', 'Prepare now']) expect(html).toContain(text);
    expect(renderToStaticMarkup(<ReportDiagram workflow={{ ...DETAIL, pattern: 'exception' } as typeof DETAIL} live={null} />)).toBe('');
    // Staff cannot prepare it.
    const staff = renderToStaticMarkup(<LiveContext.Provider value={{ live, fetchedAt: 1, failed: false, admin: false }}><ReportDiagram workflow={DETAIL} live={live} /></LiveContext.Provider>);
    expect(staff).not.toContain('Prepare now');
  });

  it('inside the settings form the picture is drawn from the unsaved values and has no list of days', () => {
    const live = { pattern: 'report' as const, report: LIVE };
    const draft = { ...DETAIL, settings: { ...(DETAIL.settings as object), push: 'off', at: '07:15' } } as typeof DETAIL;
    const html = renderToStaticMarkup(
      <DraftPreviewContext.Provider value={{ saved: DETAIL.settings as never }}>
        <ReportDiagram workflow={draft} live={live} />
      </DraftPreviewContext.Provider>,
    );
    expect(html).toContain('07:15 · Mon–Fri');
    expect(html).toContain('Unsaved change');
    expect(html).toContain('flow__task--dim');
    expect(html).not.toContain('Prepare now');
    expect(html).not.toContain('Prepared reports');
  });
});
