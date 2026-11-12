import type { DailyReport, TreatmentListBody, WeeklyBody } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { ArAgingView } from './ArAgingView';
import { AR_REPORT, TREATMENT_REPORT, WEEKLY_REPORT } from './kinds-fixtures';
import { TreatmentListView } from './TreatmentListView';
import { REPORT_VIEWS } from './views';
import { WeeklySummaryView } from './WeeklySummaryView';

// The server's clock says Monday 2026-11-16 07:30 in Phoenix: "last contact" is read against it, never the browser's.
beforeAll(() => noteServerTime('2026-11-16T14:30:00.000Z'));
afterAll(() => resetServerTime());

const html = (view: (p: { report: DailyReport }) => React.JSX.Element, report: DailyReport): string => renderToStaticMarkup(view({ report }));
const without = (r: DailyReport, ...ids: string[]): DailyReport => ({ ...r, sources: r.sources.map((s) => (ids.includes(s.id) ? { ...s, ok: false } : s)) });

describe('the report views of FD-52', () => {
  it('each key draws its own view on the workflow page', () => {
    expect(REPORT_VIEWS['treatment_list']).toBe(TreatmentListView);
    expect(REPORT_VIEWS['ar_aging']).toBe(ArAgingView);
    expect(REPORT_VIEWS['weekly_summary']).toBe(WeeklySummaryView);
  });

  it('the treatment list: tiles in short dollars, the funnel, a row per plan with the patient as a link, cards by data labels', () => {
    const out = html(TreatmentListView, TREATMENT_REPORT);
    expect(out).toContain('Treatment list');
    expect(out).toContain('READ-ONLY');
    expect(out).toContain('Prepared at 7:30 AM · for Front Office');
    for (const text of ['$12.4k', '$53k', 'Acceptance funnel', 'Presented', 'Gave a reason', 'Completed']) expect(out).toContain(text);
    expect(out).toContain('href="/patients/p_1"');
    expect(out).toContain('Zephyrine Quillfeather');
    // A name the mirror no longer has reads "a patient", still a link.
    expect(out).toContain('href="/patients/p_2"');
    expect(out).toContain('a patient');
    // 41 days; the next visit or None; the reason as words; follow-up only for the plan in a run; last contact from the server's clock.
    for (const text of ['41 days', 'Wed Nov 25', 'None', 'Cost', '3 days ago', 'No contact yet', 'Today']) expect(out).toContain(text);
    expect(out.match(/In follow-up/g)).toHaveLength(1);
    // Every cell says what it is, which is what the phone's cards print beside each value.
    for (const label of ['Priority', 'Patient', 'Items', 'Value', 'Plan age', 'Next visit', 'Reason', 'Follow-up', 'Last contact']) expect(out).toContain(`data-label="${label}"`);
    expect(out).toContain('Showing the first 2 of 63 plans');
    expect(out).toContain('No patient is contacted from this list. Front Office decides who to call.');
  });

  it('the treatment list: nothing open, a failed source and a name with markup in it', () => {
    const empty: TreatmentListBody = { ...(TREATMENT_REPORT.body as TreatmentListBody), rows: [], by_priority: { A: { plans: 0, value_cents: 0 }, B: { plans: 0, value_cents: 0 }, C: { plans: 0, value_cents: 0 } } };
    const none = html(TreatmentListView, { ...TREATMENT_REPORT, body: empty });
    expect(none).toContain('No open treatment plans.');
    expect(none).not.toContain('<table');
    expect(html(TreatmentListView, without(TREATMENT_REPORT, 'funnel'))).toContain('Couldn&#x27;t be read: Acceptance funnel');
    const body = TREATMENT_REPORT.body as TreatmentListBody;
    const bold = html(TreatmentListView, { ...TREATMENT_REPORT, body: { ...body, rows: [{ ...body.rows[0]!, patient_name: '<b>Bold</b>' }] } });
    expect(bold).toContain('&lt;b&gt;Bold&lt;/b&gt;');
    expect(bold).not.toContain('<b>');
  });

  it('AR aging: the stacked bar, each bucket with its change in its colour, and the oldest with "In reminders"', () => {
    const out = html(ArAgingView, AR_REPORT);
    expect(out).toContain('Prepared at 7:30 AM · for Billing');
    for (const text of ['$20k', '0–30 days', '31–60 days', '61–90 days', '90+ days', '12 accounts', '1 account', '3 accounts']) expect(out).toContain(text);
    // A rise in what is owed is the danger colour, a fall the success colour, no change a muted dash.
    expect(out).toMatch(/kv-tone--danger"[^>]*>▲ \$1\.2k</);
    expect(out).toMatch(/kv-tone--success"[^>]*>▼ \$600</);
    expect(out.match(/kv-tone--muted/g)).toHaveLength(2);
    expect(out).not.toMatch(/kv-tone--success"[^>]*>▲/);
    // The bar is one segment per bucket, wide by its share.
    expect(out.match(/kv-stack__seg/g)).toHaveLength(4);
    expect(out).toMatch(/kv-seg--d0_30" style="width:62%/);
    expect(out).toContain('role="img"');
    expect(out).toContain('Orsolya Bramblewick');
    expect(out.match(/In reminders/g)).toHaveLength(1);
    expect(out).toContain('href="/patients/p_1"');
    expect(out).toContain('Amounts are for staff.');
  });

  it('the weekly summary: six tiles with arrows against the week before, bookings by source, workflows, dashes for zeros', () => {
    const out = html(WeeklySummaryView, WEEKLY_REPORT);
    expect(out).toContain('Mon Nov 9 – Sun Nov 15 · Prepared at 7:30 AM · for the admins');
    for (const text of ['Conversations', 'Handled by the assistant', 'Booked', 'Recall booked', 'Exceptions cleared', 'Promises kept', '81%', '94%']) expect(out).toContain(text);
    expect(out).toMatch(/kv-tone--success"[^>]*>▲ 14</);
    expect(out).toMatch(/kv-tone--danger"[^>]*>▼ 3</);
    expect(out).toMatch(/kv-tone--danger"[^>]*>▼ 6 pts</);
    expect(out).toContain('vs the week before');
    expect(out).toContain('Six-month recall');
    expect(out).toMatch(/kv-bar__track[^>]*><span style="width:100%/);
    expect(out).toContain('Reactivation');
    expect(out).toContain('$124k');
    // The first week has nothing to compare with: no "vs the week before", and the tiles carry dashes.
    const first = html(WeeklySummaryView, { ...WEEKLY_REPORT, body: { ...(WEEKLY_REPORT.body as WeeklyBody), previous: null } });
    expect(first).not.toContain('vs the week before');
    expect(first).not.toContain('▲ 14');
    // A tile with no arrow does not say what it is against.
    expect(out.match(/vs the week before/g)).toHaveLength(4);
    expect(html(WeeklySummaryView, { ...WEEKLY_REPORT, body: { ...(WEEKLY_REPORT.body as WeeklyBody), booked: { total: 0, by_assistant: 0, by_via: [] } } })).toContain('Nothing booked by the assistant.');
  });
});
