import type { CadenceLive, RunRow, WorkflowSummary } from '@contracts';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowsContext, type WorkflowsCtx } from './context';
import { member, NAMES, NOW, PREVIEW, PRACTICE, RECALL_DETAIL, RECALL_LIVE, RECALL_SETTINGS, RECALL_SUMMARY } from './fixtures';
import { drawerInfo, runLine } from './model';
import { DrawerBody } from './NodeDrawer';
import { ResultsStrip } from './ResultsStrip';
import { DialogFooter, DialogLayout, SwitchOnBody } from './SwitchDialog';
import { DiagramBox } from './LiveDiagram';
import { TriageCard } from './TriageCard';
import { PageHeader } from './WorkflowPage';
import { WorkflowCard } from './WorkflowCard';
import { WorkflowsView } from './index';

const ctx = (over: Partial<WorkflowsCtx> = {}): WorkflowsCtx => ({
  admin: false,
  narrow: false,
  practice: PRACTICE,
  busyKey: null,
  onSwitch: () => undefined,
  ...over,
});
const card = (over: Partial<WorkflowsCtx> = {}, w: WorkflowSummary = RECALL_SUMMARY): string =>
  renderToStaticMarkup(
    <WorkflowsContext.Provider value={ctx(over)}>
      <WorkflowCard workflow={w} />
    </WorkflowsContext.Provider>,
  );

describe('the cadence card', () => {
  it('reads its name, audience, schedule, a sample message and the week\'s three results', () => {
    const html = card();
    expect(html).toContain('Recall');
    expect(html).toContain('Recall due');
    expect(html).toContain('7 steps · −30d to +90d · 10:00');
    expect(html).toContain("Hi Alex, it&#x27;s Atlantic Dental. Your next cleaning is due next month.");
    for (const text of ['212', 'sent', '38%', 'replied', '61', 'booked']) expect(html).toContain(text);
    expect(html).toContain('href="/workflows/recall"');
    expect(html).not.toMatch(/[{}]/);
  });

  it('the third result follows the audience\'s goal, from the summary: no flip from "booked" once a detail lands (m5)', () => {
    // Every field the card reads is on the summary, so the first paint is the final one: there is no detail to wait for.
    const paid = { ...RECALL_SUMMARY, goal: 'paid' as const, results_7d: { sent: 212, replied: 81, booked: 0, goals: 7 } };
    const html = card({}, paid);
    expect(html).toContain('>paid<');
    expect(html).not.toContain('>booked<');
    expect(html).toMatch(/wf-stat__value">7</);
    expect(card({}, { ...RECALL_SUMMARY, goal: null })).toContain('>booked<');
  });

  it('staff see a status chip where an admin has the toggle', () => {
    const staff = card({ admin: false });
    expect(staff).not.toContain('role="switch"');
    expect(staff).toContain('wf-status');
    expect(staff).toMatch(/wf-status[^>]*>On</);
    expect(card({ admin: false }, { ...RECALL_SUMMARY, status: 'off' })).toMatch(/wf-status[^>]*>Off</);
    const admin = card({ admin: true });
    expect(admin).toContain('role="switch"');
    expect(admin).toContain('checked');
    expect(admin).not.toContain('wf-status');
    expect(card({ admin: true }, { ...RECALL_SUMMARY, status: 'off' })).not.toContain('checked');
  });

  it('an amber chip says how many wait on a person, only when some do', () => {
    expect(card()).toContain('3 waiting on a person');
    expect(card({}, { ...RECALL_SUMMARY, waiting_on_person: 0 })).not.toContain('waiting on a person');
  });

  it('shows the banner under the name, and a card whose settings have not loaded yet', () => {
    expect(card({}, { ...RECALL_SUMMARY, banner: 'Paused while the phones are being moved.' })).toContain('Paused while the phones are being moved.');
    // Settings are on the summary (`cadence`): the schedule and the sample message are there from the first paint. A
    // summary without them (an exception workflow's) shows its step count and an empty box.
    const loading = card({}, { ...RECALL_SUMMARY, cadence: null });
    expect(loading).toContain('Recall due');
    expect(loading).toContain('7 steps');
    expect(loading).not.toContain('·');
    expect(loading).not.toContain('NaN');
  });

  it('narrow: name, status and the three results in one row, without the message box', () => {
    const html = card({ narrow: true });
    expect(html).toContain('wf-card--narrow');
    expect(html).not.toContain('wf-card__preview');
    for (const text of ['Recall', '212', '38%', '61']) expect(html).toContain(text);
  });
});

describe('the Workflows list', () => {
  const view = (over: Partial<Parameters<typeof WorkflowsView>[0]> = {}): string =>
    renderToStaticMarkup(
      <WorkflowsContext.Provider value={ctx({ narrow: over.narrow === true })}>
        <WorkflowsView workflows={[RECALL_SUMMARY]} outreachPaused={false} scenarios={[]} narrow={false} view="outreach" onView={() => undefined} {...over} />
      </WorkflowsContext.Provider>,
    );

  it('has the eyebrow, the headline with its accent, the subline and the footnote', () => {
    const html = view();
    expect(html).toContain('WORKFLOWS');
    expect(html).toContain('Work that runs it');
    expect(html).toMatch(/wf-accent[^>]*>self\.</);
    expect(html).toContain('Outreach, triage, exceptions and reports. Each one is a pattern with your settings.');
    expect(html).toContain('Previews show a sample first name. Audiences come from Dentrix, synced every 5 minutes.');
    expect(html).not.toContain('Create and edit workflows on a computer.');
  });

  it('shows the paused notice only while outreach is paused', () => {
    expect(view({ outreachPaused: true })).toContain('All outreach is paused. Workflows wait where they are until it is resumed.');
    expect(view({ outreachPaused: false })).not.toContain('All outreach is paused');
  });

  it('tabs carry counts; Exceptions and Reports are hidden while empty', () => {
    const html = view();
    expect(html).toContain('Outreach · 1');
    expect(html).toContain('Inbound triage · 0');
    expect(html).not.toContain('Exceptions');
    expect(html).not.toContain('Reports');
    const more = view({ workflows: [RECALL_SUMMARY, { ...RECALL_SUMMARY, key: 'x', pattern: 'exception', kind: null, audience_label: null, figures: [{ value: '4', label: 'open' }] }] });
    expect(more).toContain('Exceptions · 1');
  });

  it('narrow: the footnote tells the phone where to create and edit', () => {
    const html = view({ narrow: true });
    expect(html).toContain('Create and edit workflows on a computer.');
    expect(html).toContain('wf-card--narrow');
  });

  it('the triage tab shows its card, and nothing of the outreach cards', () => {
    const html = view({ view: 'triage', scenarios: [{ policy: 'auto', enabled: true }, { policy: 'human', enabled: true }] });
    expect(html).toContain('Calls, texts, chat, email and lead forms run through your scenarios');
    expect(html).toContain('2 scenarios: 1 answered automatically · 0 drafted for approval · 1 handed to a person');
    expect(html).toContain('href="/assistant/scenarios"');
    expect(html).not.toContain('wf-card__main');
  });

  it('an empty outreach tab says so', () => {
    expect(view({ workflows: [] })).toContain('No outreach workflows yet.');
  });
});

describe('the triage card', () => {
  it('reads its lead, its counts and links to the scenarios', () => {
    const html = renderToStaticMarkup(<TriageCard scenarios={[{ policy: 'draft', enabled: true }]} />);
    expect(html).toContain('1 scenario: 0 answered automatically · 1 drafted for approval · 0 handed to a person');
    expect(html).toContain('Open scenarios');
    expect(renderToStaticMarkup(<TriageCard scenarios={null} />)).not.toContain('NaN');
  });
});

describe('the results strip', () => {
  it('shows Sent, Replied and Booked with conversions and the assistant line', () => {
    const html = renderToStaticMarkup(<ResultsStrip live={RECALL_LIVE} goal="booked" />);
    for (const text of ['Sent', '183', 'Replied', '81', '44%', 'Booked', '61', '75%', '44 booked by your assistant · 3 waiting on a person']) expect(html).toContain(text);
  });

  it('zeros read as dashes and never NaN', () => {
    const none: CadenceLive = { ...RECALL_LIVE, steps: RECALL_LIVE.steps.map((s) => ({ ...s, sent_30d: 0, replied_30d: 0 })), goals_30d: 0 };
    const html = renderToStaticMarkup(<ResultsStrip live={none} goal="paid" />);
    expect(html).not.toContain('NaN');
    expect(html).toContain('—');
    expect(html).toContain('Paid');
    expect(renderToStaticMarkup(<ResultsStrip live={null} goal="booked" />)).not.toContain('NaN');
  });
});

describe('the switch-on dialog body', () => {
  const body = (over: Partial<Parameters<typeof SwitchOnBody>[0]> = {}): string =>
    renderToStaticMarkup(<SwitchOnBody preview={PREVIEW} stepLabel={(id) => (id === 's1' ? 'SMS or email' : id)} {...over} />);

  it('says who starts, how fast, who is left out and shows the first batch', () => {
    const html = body();
    expect(html).toContain('50 today (the daily cap), then 50 a day');
    expect(html).toContain('Left out: 12 opted out · 3 with no mobile number');
    expect(html).toContain('Jordan Rivera');
    expect(html).toContain('SMS or email');
    expect(html).toContain('Your next cleaning is due next month.');
  });

  it('a member the gate will refuse is shown as skipped, never as a message to be sent', () => {
    const preview = { ...PREVIEW, first_batch: [member({ skipped: 'opted_out', message: 'Hi Casey, this must never show' , name: 'Casey Nguyen' })] };
    const html = body({ preview });
    expect(html).toContain('Casey Nguyen');
    expect(html).toContain('Skipped: opted out of SMS');
    expect(html).toContain('wf-row--skipped');
    expect(html).not.toContain('this must never show');
  });

  it('shows the channel the API returned, and at most ten rows', () => {
    const many = { ...PREVIEW, count: 400, batch: 50, first_batch: Array.from({ length: 12 }, (_, i) => member({ patient_id: `p${i}`, name: `Patient ${i}`, channel: i === 0 ? 'email' : i === 1 ? 'call' : 'sms' })) };
    const html = body({ preview: many });
    expect(html.match(/wf-row"/g)?.length ?? 0).toBeLessThanOrEqual(10);
    expect(html).toContain('Patient 9');
    expect(html).not.toContain('Patient 10');
    expect(html).toContain('>Email<');
    // A call row shows the phone icon beside "Call".
    expect(html).toMatch(/<svg[^>]*lucide-phone[^>]*>.*?<\/svg> Call</s);
    expect(html).toContain('First batch · 10 of 50');
  });

  it('names a field the practice cannot fill and says so before anything is sent', () => {
    const html = body({ preview: { ...PREVIEW, unavailable_fields: ['pay_link'] } });
    expect(html).toContain("This workflow uses pay link, which isn&#x27;t connected.");
  });
});

describe('the node drawer', () => {
  const run: RunRow = { id: 4, patient_id: 'p4', conversation_id: null, name: 'Riley Chen', step_id: 's2', step_label: null, state: 'active', next_due_at: '2026-11-12T17:00:00.000Z', next_action: 'Send a message', exit_reason: null, goal: null, goal_at: null, started_at: '2026-11-01T17:00:00.000Z', ended_at: null };
  const info = drawerInfo('step:s2', { settings: RECALL_SETTINGS, audience: RECALL_DETAIL.pattern === 'cadence' ? RECALL_DETAIL.audience : (null as never), live: RECALL_LIVE, names: NAMES });
  const body = (over: Partial<Parameters<typeof DrawerBody>[0]> = {}): string =>
    renderToStaticMarkup(<DrawerBody info={info!} rows={[runLine(run, NOW)]} loading={false} error={null} more={false} onMore={() => undefined} editHref={null} {...over} />);

  it('lists who is there: the name as a link to the patient, the next action and when', () => {
    const html = body();
    expect(html).toContain('Waiting at this step');
    expect(html).toContain('href="/patients/p4"');
    expect(html).toContain('Riley Chen');
    expect(html).toContain('Send a message');
    expect(html).not.toContain('Load more');
  });

  it('pages with Load more when the API has a next page; says so when nobody is there', () => {
    expect(body({ more: true })).toContain('Load more');
    expect(body({ rows: [] })).toContain('Nobody is here right now.');
    expect(body({ rows: [], loading: true })).not.toContain('Nobody is here right now.');
  });

  it('shows an error in a notice, and Edit this step only where it is given', () => {
    expect(body({ error: 'forbidden' })).toContain('forbidden');
    expect(body({ editHref: '/workflows/recall?tab=settings&step=s2' })).toContain('Edit this step');
    expect(body({ editHref: '/workflows/recall?tab=settings&step=s2' })).toContain('href="/workflows/recall?tab=settings&amp;step=s2"');
    expect(body()).not.toContain('Edit this step');
  });

  it('the audience drawer explains itself and lists who is left out by reason', () => {
    const a = drawerInfo('audience', { settings: RECALL_SETTINGS, audience: RECALL_DETAIL.pattern === 'cadence' ? RECALL_DETAIL.audience : (null as never), live: RECALL_LIVE, names: NAMES });
    const html = renderToStaticMarkup(<DrawerBody info={a!} rows={null} loading={false} error={null} more={false} onMore={() => undefined} editHref={null} />);
    expect(html).toContain('Left out: 12 opted out · 3 with no mobile number');
    expect(html).not.toContain('Nobody is here right now.');
    expect(html).not.toContain('Load more');
  });
});

describe('the workflow page header', () => {
  const head = (w = RECALL_DETAIL): string => renderToStaticMarkup(<PageHeader workflow={w} now={NOW} />);

  it('has the eyebrow, the name, the live pill, the banner and who last updated it', () => {
    const html = head({ ...RECALL_DETAIL, banner: 'Calls are not set up yet.' });
    expect(html).toContain('OUTREACH CADENCE · RECALL DUE');
    expect(html).toContain('Recall');
    expect(html).toMatch(/wf-pill--live[^>]*>[^<]*<span[^>]*><\/span>Live/);
    expect(html).toContain('Calls are not set up yet.');
    expect(html).toContain('Last updated by Sam Rivera, 4 h ago');
  });

  it('an off workflow reads Off, muted, and a workflow with no banner has no notice', () => {
    const html = head({ ...RECALL_DETAIL, status: 'off' });
    expect(html).toContain('wf-pill--off');
    expect(html).not.toContain('wf-pill--live');
    expect(html).not.toContain('notice');
  });
});

const source = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8');
/** The declarations of the first rule whose selector is exactly `selector`. */
const rule = (css: string, selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(at + selector.length + 3, css.indexOf('}', at));
};

describe('the dialogs keep their buttons in view (m1)', () => {
  const tenRows = { ...PREVIEW, count: 400, batch: 50, first_batch: Array.from({ length: 10 }, (_, i) => member({ patient_id: `p${i}`, name: `Patient ${i}` })) };
  const dialog = (again: boolean): string =>
    renderToStaticMarkup(
      <DialogLayout footer={<DialogFooter onCancel={() => undefined} confirm={{ label: 'Switch on', onClick: () => undefined }} again={again ? { onClick: () => undefined } : null} />}>
        <SwitchOnBody preview={tenRows} stepLabel={(id) => id} />
      </DialogLayout>,
    );

  it('Cancel and the confirm sit in a footer after the rows, outside the region that scrolls', () => {
    const html = dialog(false);
    expect(html.indexOf('Cancel')).toBeGreaterThan(html.lastIndexOf('Patient 9'));
    expect(html.indexOf('Switch on')).toBeGreaterThan(html.lastIndexOf('Patient 9'));
    // The scrolling region has closed before the footer opens: its divs balance.
    const before = html.slice(html.indexOf('<div class="wf-switch__scroll"'), html.indexOf('<div class="wf-switch__footer"'));
    expect(before.length).toBeGreaterThan(0);
    expect(before.match(/<div/g)?.length).toBe(before.match(/<\/div>/g)?.length);
    expect(html.indexOf('wf-switch__footer')).toBeGreaterThan(html.indexOf('wf-switch__scroll'));
  });

  it('the footer stays at the bottom of the sheet at any width: sticky, on the surface, never scrolled away', () => {
    const css = source('./workflows.css');
    const footer = rule(css, '.wf-switch__footer');
    expect(footer).toMatch(/position:\s*sticky/);
    expect(footer).toMatch(/bottom:\s*0/);
    expect(footer).toMatch(/background:\s*var\(--surface\)/);
    expect(footer).toMatch(/z-index:/);
    // Chrome keeps a sticky box inside its container, so a negative bottom margin on the footer pulled it over the last
    // lines of text (seen in the FD-46 rig); the sheet's bottom padding is removed instead.
    expect(footer).not.toMatch(/margin:[^;]*calc\(-/);
    expect(css).toMatch(/\.sheet__body:has\(> \.wf-switch\)\s*\{[^}]*padding-bottom:\s*0/);
  });

  it('a second stale preview offers Review again; the first time and every other refusal do not (m7)', () => {
    expect(dialog(true)).toContain('Review again');
    expect(dialog(false)).not.toContain('Review again');
  });
});

describe("a run's Outcome cell is plain; only a goal takes the success colour", () => {
  it('the table cell and the card line carry no colour of their own; the goal modifier is the success colour', () => {
    const css = source('./workflows.css');
    for (const base of ['.wf-runtable__outcome', '.wf-runcard__outcome']) {
      expect(rule(css, base), base).not.toMatch(/color:/);
      expect(rule(css, `${base}--goal`), `${base}--goal`).toMatch(/color:\s*var\(--success\)/);
    }
  });
});

describe('the diagram scrolls sideways inside its own box (m3)', () => {
  it('the box is focusable and named, and carries the minimum width the SVG keeps', () => {
    const html = renderToStaticMarkup(<DiagramBox>x</DiagramBox>);
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Diagram, scroll sideways"');
    expect(html).toContain('role="region"');
    expect(html).toContain('--flow-min:459px');
  });

  it('its CSS scrolls the box sideways and holds the SVG at the minimum, so the page never does', () => {
    const css = source('./diagram/diagram.css');
    expect(rule(css, '.flow-scroll')).toMatch(/overflow-x:\s*auto/);
    expect(rule(css, '.flow-scroll .flow__svg')).toMatch(/min-width:\s*var\(--flow-min\)/);
    expect(rule(css, '.flow-scroll')).toMatch(/max-width:\s*100%/);
  });
});

describe('one request for the list, one refetch on a tab return (A15, m2)', () => {
  it('the list asks for the summaries only: it never fetches a workflow\'s detail', () => {
    const list = source('./index.tsx');
    expect(list).not.toMatch(/fetchWorkflow\b(?!s)/);
    expect(list).not.toContain('useDetails');
    expect(source('./context.ts')).not.toContain('details');
  });

  it('usePolling already refetches on visibilitychange: no page adds a focus listener for the same data', () => {
    for (const file of ['./index.tsx', './WorkflowPage.tsx', './useLiveData.ts']) {
      const text = source(file);
      expect(text, file).not.toContain('useRefreshOnFocus');
      expect(text, file).not.toMatch(/addEventListener\(\s*'focus'/);
    }
  });
});
