import type { CadenceStep, WorkflowDetail } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AudienceFields } from './AudienceFields';
import { PRACTICE, RECALL_AUDIENCE, RECALL_DETAIL, RECALL_STEPS } from './fixtures';
import { OtherSettings, OTHER_NOTICE, PHONE_NOTICE, SettingsSummary, SummaryLine } from './SettingsTab';
import { MISSING, StepCard, type StepCardProps } from './StepCard';
import { TemplateField } from './TemplateField';

const cadence = RECALL_DETAIL as WorkflowDetail & { pattern: 'cadence' };
const scenarios = [{ key: 'recall_reply', title: 'Recall reply' }];
const teams = [{ key: 'front_office', name: 'Front Office' }, { key: 'billing', name: 'Billing' }];
const step = (id: string): CadenceStep => RECALL_STEPS.find((s) => s.id === id) as CadenceStep;

const card = (s: CadenceStep, over: Partial<StepCardProps> = {}): string =>
  renderToStaticMarkup(
    <ol>
      <StepCard step={s} index={0} count={3} anchor="date" anchorLabel="the due date" fields={['first_name', 'practice_name']} scenarios={scenarios} teams={teams} practice={PRACTICE} disabled={false} errors={{}} onPatch={() => undefined} onMove={() => undefined} onRemove={() => undefined} {...over} />
    </ol>,
  );

describe('a step card', () => {
  it('a message: timing with its words, kind, channel, the text with chips, count and sample', () => {
    const html = card(step('s2'));
    expect(html).toContain('id="wf-card-s2"');
    expect(html).toContain('Time of day');
    expect(html).toContain('Reply STOP');
    // A chip per field, as a person says it.
    expect(html).toContain('>First name<');
    expect(html).toContain('>Practice name<');
    // The sample fills the placeholders.
    expect(html).toContain(`Hi Alex, your cleaning at ${PRACTICE} is due now.`);
    // The sample is 66 characters: one text.
    expect(html).toMatch(/wf-text__count">\d+ · 1 text</);
    expect(html).toContain('Spanish version');
    expect(html).toContain('aria-label="Move up"');
  });

  it('the first step cannot move up, the last cannot move down, a lone step cannot be removed', () => {
    expect(card(step('s2'), { index: 0 })).toMatch(/aria-label="Move up" disabled/);
    expect(card(step('s2'), { index: 2 })).toMatch(/aria-label="Move down" disabled/);
    expect(card(step('s2'), { count: 1 })).toMatch(/aria-label="Remove" disabled/);
  });

  it('an assistant step with a scenario that is gone keeps the key and says "Missing scenario"', () => {
    const html = card(step('s4'), { scenarios: [{ key: 'other', title: 'Other' }] });
    expect(html).toContain(MISSING);
    expect(html).toMatch(/<option value="recall_reply" selected="">Missing scenario</);
    expect(card(step('s4'))).not.toContain(MISSING);
  });

  it('a task step has a team and a title; staff see every field disabled and no move or remove buttons', () => {
    const html = card(step('s6'));
    expect(html).toContain('Task title');
    expect(html).toContain('Call about the overdue cleaning');
    expect(html).toContain('Front Office');
    const ro = card(step('s2'), { disabled: true });
    expect(ro).not.toContain('Move up');
    expect(ro).not.toContain('Remove');
    expect(ro).toMatch(/<textarea[^>]*disabled/);
  });

  it('errors show under their field, and a step with any is marked', () => {
    const html = card(step('s2'), { errors: { template: ["Texts must say how to opt out, e.g. 'Reply STOP to opt out.'"], other: ['Check this field.'] } });
    expect(html).toContain('wf-step--bad');
    expect(html).toContain('Reply STOP to opt out.&#x27;');
    expect(html).toContain('Check this field.');
    expect(card(step('s2'))).not.toContain('wf-step--bad');
  });

  it('a time outside 9:00 to 17:00 warns', () => {
    const late = { ...step('s2'), timing: { day: 0, at: '21:30' } } as CadenceStep;
    expect(card(late)).toMatch(/wf-step__warn/);
    expect(card(step('s2'))).not.toMatch(/wf-step__warn/);
  });
});

describe('the template field', () => {
  const field = (value: string, valueEs = '', errorsEs: string[] = []): string =>
    renderToStaticMarkup(<TemplateField id="t" value={value} valueEs={valueEs} onChange={() => undefined} onChangeEs={() => undefined} fields={['first_name']} practice={PRACTICE} channel="sms" disabled={false} errors={[]} errorsEs={errorsEs} />);

  it('the Spanish version is closed until it has text or an issue', () => {
    expect(field('Hi {first_name}')).not.toMatch(/<details[^>]* open/);
    expect(field('Hi {first_name}', 'Hola {first_name}')).toMatch(/<details[^>]* open/);
    expect(field('Hi {first_name}', '', ['Too long.'])).toMatch(/<details[^>]* open/);
  });

  it('the count reads the sample, and a Unicode text splits at 70', () => {
    expect(field('Hi {first_name}')).toContain('wf-text__count">7 · 1 text<');
    expect(field(`${'ó'.repeat(70)}`)).toContain('70 · 1 text<');
    expect(field(`${'ó'.repeat(71)}`)).toContain('71 · 2 texts<');
  });
});

describe('the audience', () => {
  it('a fixed chip with its description and a field per parameter, with units and range', () => {
    const html = renderToStaticMarkup(<AudienceFields audience={RECALL_AUDIENCE} params={{ before_due_days: 30, overdue_max_days: 365 }} onChange={() => undefined} disabled={false} errors={[]} />);
    expect(html).toContain('Recall due');
    expect(html).toContain('Patients due or overdue');
    expect(html).toContain('Start before the due date (days)');
    expect(html).toContain('Between 0 and 60.');
    expect(html).toMatch(/value="365"/);
  });
});

describe('the phone summary', () => {
  it('reads the audience and one line per step, with a note to use a computer and no form', () => {
    const html = renderToStaticMarkup(<SettingsSummary workflow={cadence} practice={PRACTICE} scenarios={scenarios} />);
    expect(html).toContain(PHONE_NOTICE);
    expect(html).toContain('Recall due');
    expect(html.match(/wf-summary__step"/g)?.length).toBe(RECALL_STEPS.length);
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('<input');
  });

  it('a step line: the mark, the words and the first line of the sample text, clipped', () => {
    const html = renderToStaticMarkup(<ul><SummaryLine step={step('s1')} practice={PRACTICE} scenarios={scenarios} teams={{}} /></ul>);
    expect(html).toContain('−30d');
    expect(html).toContain('Hi Alex');
    expect(html).toContain('…');
  });

  it('a missing scenario shows in the danger tone', () => {
    const html = renderToStaticMarkup(<ul><SummaryLine step={step('s4')} practice={PRACTICE} scenarios={[]} teams={{}} /></ul>);
    expect(html).toContain('wf-missing');
    expect(html).toContain(MISSING);
  });
});

describe('a pattern with no settings form yet', () => {
  it('shows the settings as read-only rows and says who edits them', () => {
    // FD-51 gave patterns 3 and 4 their form, so the fallback is for a pattern no view knows.
    const w: WorkflowDetail = { ...RECALL_DETAIL, pattern: 'future' as never, settings: { threshold_days: 7, notify: ['front_office'] }, params: [{ name: 'threshold_days', label: 'Days before it counts', type: 'int', default: 7 }] } as WorkflowDetail;
    if (w.pattern === 'cadence') throw new Error('fixture');
    const html = renderToStaticMarkup(<OtherSettings workflow={w} />);
    expect(html).toContain(OTHER_NOTICE);
    expect(html).toContain('Days before it counts');
    expect(html).toContain('front_office');
    expect(html).not.toContain('<input');
  });
});

describe('staff see the form read-only: no enabled select, no enabled chip button', () => {
  // A control is "enabled" when its opening tag carries no `disabled` attribute.
  const enabled = (html: string, tag: 'select' | 'chip'): string[] =>
    (html.match(tag === 'select' ? /<select\b[^>]*>/g : /<button\b[^>]*class="chip"[^>]*>/g) ?? []).filter((t) => !/\sdisabled(=|\s|>)/.test(t));

  const audience = {
    ...RECALL_AUDIENCE,
    params: [
      { name: 'tier', label: 'Balance age', type: 'enum' as const, options: [{ value: '30', label: '30 days' }, { value: '60', label: '60 days' }], default: '30' },
      { name: 'kinds', label: 'Visit kinds', type: 'multi' as const, options: [{ value: 'hygiene', label: 'Hygiene' }, { value: 'exam', label: 'Exam' }], default: ['hygiene'] },
    ],
  };
  const fields = (disabled: boolean): string =>
    renderToStaticMarkup(<AudienceFields audience={audience} params={{ tier: '30', kinds: ['hygiene'] }} onChange={() => undefined} disabled={disabled} errors={[]} />);

  it('an audience with an enum and a multi parameter: all disabled for staff, enabled for an admin', () => {
    const ro = fields(true);
    expect(ro).toContain('Balance age');
    expect(enabled(ro, 'select')).toEqual([]);
    expect(enabled(ro, 'chip')).toEqual([]);
    expect(enabled(fields(false), 'select')).toHaveLength(1);
    expect(enabled(fields(false), 'chip')).toHaveLength(2);
  });

  it('every kind of step card: Kind, Channel, Scenario and Team are disabled for staff', () => {
    for (const id of ['s2', 's4', 's6']) {
      const ro = card(step(id), { disabled: true });
      expect(ro).toContain('<select');
      expect(enabled(ro, 'select'), id).toEqual([]);
      expect(enabled(ro, 'chip'), id).toEqual([]);
    }
    expect(enabled(card(step('s4')), 'select').length).toBeGreaterThan(2);
  });

  it('the "Create a task for" select takes the read-only flag (the tab needs its hooks, so the source is read)', () => {
    const tab = readFileSync(new URL('./SettingsTab.tsx', import.meta.url), 'utf8');
    const select = /label="Create a task for"[\s\S]*?\n\s*\/>/.exec(tab)?.[0] ?? '';
    expect(select).toContain('disabled={readOnly}');
  });
});
