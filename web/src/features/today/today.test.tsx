import type { TodayException, TodayGreeting, TodayResponse } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DemoTime } from './DemoTime';
import { Engines } from './Engines';
import { Exceptions } from './Exceptions';
import { NeedsPerson } from './NeedsPerson';
import { PausedBar, PauseButton } from './OutreachSwitch';
import { QuickActions } from './QuickActions';
import { SinceYouLeft } from './SinceYouLeft';
import { WorkflowTasks } from './WorkflowTasks';

const phx = (date: string, time: string): string => new Date(`${date}T${time}:00-07:00`).toISOString();
const NOW = phx('2026-11-11', '07:05');
const nothing = async (): Promise<void> => undefined;
const clock = { serverNow: Date.parse(NOW), elapsedMs: 0, open: false };

const ex = (over: Partial<TodayException> = {}): TodayException => ({
  conversation_id: 21,
  check: 'eligibility',
  check_label: 'Insurance eligibility',
  reason: 'Coverage not active',
  patient_name: 'Odile Pell',
  visit_label: 'Thu 8:00 AM',
  promise: null,
  created_at: phx('2026-11-10', '17:00'),
  primary: null,
  is_new: false,
  ...over,
});
const exceptionsOf = (...items: TodayException[]): TodayResponse['exceptions'] => ({ items, total: items.length, new_total: items.filter((i) => i.is_new).length });
const drawExceptions = (e: TodayResponse['exceptions']): string => renderToStaticMarkup(<Exceptions exceptions={e} clock={clock} onChanged={nothing} />);

describe('the exceptions card', () => {
  it('a row has the one-click button only with a primary, otherwise Open; new rows carry the dot', () => {
    const html = drawExceptions(
      exceptionsOf(
        ex({ conversation_id: 1, patient_name: 'Quen Rhea', primary: { name: 'recheck', label: 'Run the check again', primary: true, confirm: null }, is_new: true }),
        ex({ conversation_id: 2, patient_name: 'Pim Odile' }),
      ),
    );
    const rows = html.split('<li ').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Run the check again');
    expect(rows[0]).not.toContain('>Open<');
    expect(rows[0]).toContain('today-dot');
    expect(rows[1]).toContain('>Open<');
    expect(rows[1]).toContain('href="/inbox/2"');
    expect(rows[1]).not.toContain('<button');
    expect(rows[1]).not.toContain('today-dot');
    expect(html).toContain('Insurance is checked 72 hours before each visit. Only failures land here.');
    expect(html).toContain('Coverage not active · visit Thu 8:00 AM');
  });

  it('says so when empty, and View all {total} when more than are shown', () => {
    expect(drawExceptions(exceptionsOf())).toContain('No exceptions right now.');
    expect(drawExceptions({ items: [ex()], total: 12, new_total: 0 })).toContain('View all 12');
    expect(drawExceptions(exceptionsOf(ex()))).not.toContain('View all');
  });
});

describe('pause all outreach', () => {
  const draw = (o: { paused: boolean; can_change: boolean }) => ({
    button: renderToStaticMarkup(<PauseButton outreach={o} onChanged={nothing} />),
    bar: renderToStaticMarkup(<PausedBar outreach={o} onChanged={nothing} />),
  });
  it('admins see the button while it runs; the bar shows to everyone while paused, with Resume for admins', () => {
    expect(draw({ paused: false, can_change: true })).toEqual({ button: expect.stringContaining('Pause all outreach'), bar: '' });
    expect(draw({ paused: false, can_change: false })).toEqual({ button: '', bar: '' });
    const adminPaused = draw({ paused: true, can_change: true });
    expect(adminPaused.button).toBe('');
    expect(adminPaused.bar).toContain('All outreach is paused. Workflows wait where they are.');
    expect(adminPaused.bar).toContain('Resume');
    const staffPaused = draw({ paused: true, can_change: false });
    expect(staffPaused.bar).toContain('All outreach is paused. Workflows wait where they are.');
    expect(staffPaused.bar).not.toContain('Resume');
  });
});

describe('the demo strip', () => {
  const demo = (over: Partial<TodayResponse['demo']> = {}): TodayResponse['demo'] => ({ fictional: true, offset_ms: 0, can_control: true, night_running: false, ...over });
  const draw = (d: TodayResponse['demo']) => renderToStaticMarkup(<DemoTime demo={d} now={phx('2026-11-10', '21:41')} onChanged={nothing} />);
  it('is for admins on fictional data only, and says the practice time with its two jumps and the way to the night', () => {
    const html = draw(demo());
    expect(html).toContain('DEMO TIME · TUE NOV 10 · 9:41 PM');
    expect(html).toContain('Jump to 7:00');
    expect(html).toContain('+1 day');
    expect(html).toContain('Play the night →');
    expect(html).toContain('href="/workflows/recall"');
    expect(draw(demo({ fictional: false }))).toBe('');
    expect(draw(demo({ can_control: false }))).toBe('');
  });
  it('holds the jumps while a night plays', () => {
    const html = draw(demo({ night_running: true }));
    expect(html).toContain('A night is playing');
    expect(html.match(/disabled/g)?.length).toBe(2);
    expect(draw(demo())).not.toContain('disabled');
  });
});

describe('the other parts', () => {
  it('since you left: nothing when nothing is new; numbered chips in order and the older line otherwise', () => {
    const g = (over: Partial<TodayGreeting>): TodayGreeting => ({ new_items: [], new_total: 0, older_open: 0, headline: '', subline: '', ...over });
    expect(renderToStaticMarkup(<SinceYouLeft greeting={g({ older_open: 4 })} />)).toBe('');
    const html = renderToStaticMarkup(
      <SinceYouLeft
        greeting={g({
          new_total: 2,
          older_open: 12,
          new_items: [
            { conversation_id: 3, kind: 'needs_person', title: 'Crown payment question', label: 'Billing', at: NOW },
            { conversation_id: 9, kind: 'exception', title: 'Coverage not active', label: 'Insurance eligibility', at: NOW },
          ],
        })}
      />,
    );
    expect(html.indexOf('1 · Billing · Crown payment question')).toBeGreaterThan(-1);
    expect(html.indexOf('2 · Insurance eligibility · Coverage not active')).toBeGreaterThan(html.indexOf('1 · Billing'));
    expect(html).toContain('href="/inbox/3"');
    expect(html).toContain('animation-delay:120ms');
    expect(html).toContain('+ 12 still open from before');
  });

  it('quick actions: a link for the live one, a disabled button with its reason for the other', () => {
    const html = renderToStaticMarkup(<QuickActions />);
    expect(html).toContain('href="/workflows/content_approval"');
    expect(html).toContain('Approve content');
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain('Arrives with Reputation');
  });

  it('engines: each line with its pill, and the live total', () => {
    const html = renderToStaticMarkup(
      <Engines
        engines={{
          live_total: 1,
          cards: [
            {
              key: 'growth',
              number: '02',
              name: 'Growth & Scale',
              lines: [
                { key: 'recall', label: 'Recall', state: 'live', detail: '12 sent · 4 replied', href: '/workflows/recall' },
                { key: 'reactivation', label: 'Reactivation', state: 'setting_up', detail: null, href: null },
                { key: 'noshow', label: 'No-show follow-up', state: 'available', detail: null, href: null },
              ],
            },
          ],
        }}
      />,
    );
    expect(html).toContain('02');
    expect(html).toContain('Growth &amp; Scale');
    expect(html).toContain('today-pill--success');
    expect(html).toContain('today-pill--warning');
    expect(html).toContain('today-pill--muted');
    expect(html).toContain('href="/workflows/recall"');
    expect(html).toContain('1 engine live across your practice');
  });

  it('workflow tasks by team open that team\'s operations items', () => {
    const html = renderToStaticMarkup(<WorkflowTasks tasks={[{ team_key: 'front_desk', team_name: 'Front desk', count: 4 }]} />);
    expect(html).toContain('Front desk · 4 tasks');
    expect(html).toContain('href="/inbox?view=all&amp;kind=operations&amp;team=front_desk"');
    expect(renderToStaticMarkup(<WorkflowTasks tasks={[]} />)).toContain('No workflow tasks are waiting.');
  });

  it('needs a person: the heading waits for the office, and a counted row carries the dot', () => {
    const base = {
      now: NOW,
      office: { state: 'before_open' as const, opens_at: phx('2026-11-11', '07:30'), closes_at: null },
      needs: {
        total: 2,
        at_risk: 0,
        items: [3, 4].map((id) => ({
          conversation_id: id,
          title: `Patient ${id}`,
          channel: 'sms' as const,
          team: null,
          priority: 'normal' as const,
          reason: null,
          preview: 'Hello',
          promise: { kind: 'first_reply' as const, due_at: phx('2026-11-11', '08:00'), state: 'on_track' as const, business_minutes_left: 30 },
        })),
      },
    } as unknown as TodayResponse;
    const html = renderToStaticMarkup(<NeedsPerson today={base} nowMs={Date.parse(NOW)} newIds={new Set([3])} />);
    expect(html).toContain('The assistant handed these off. Reply-time clocks start when the office opens.');
    const rows = html.split('<li>').slice(1);
    expect(rows[0]).toContain('today-dot');
    expect(rows[1]).not.toContain('today-dot');
    const open = renderToStaticMarkup(<NeedsPerson today={{ ...base, office: { state: 'open', opens_at: null, closes_at: phx('2026-11-11', '16:30') } }} nowMs={Date.parse(NOW)} newIds={new Set()} />);
    expect(open).toContain('Reply-time clocks are running.');
  });
});
