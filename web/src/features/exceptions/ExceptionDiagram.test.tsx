import type { ExceptionSummary, PatternLive } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { DrawerBody } from '../workflows/NodeDrawer';
import { createDrawerDriver, ExceptionDiagram } from './ExceptionDiagram';
import { exceptionDrawerInfo } from './exceptionFlow';
import { FROB_DETAIL, FROB_LIVE, fakeCalls, NOW } from './fixtures';
import { exceptionRow } from './model';

const live = (over: Partial<typeof FROB_LIVE> = {}): PatternLive => ({ pattern: 'exception', exception: { ...FROB_LIVE, ...over } });
const draw = (l: PatternLive | null): string => renderToStaticMarkup(<ExceptionDiagram workflow={FROB_DETAIL} live={l} />);
const item = (id: number, over: Partial<ExceptionSummary> = {}): ExceptionSummary => ({
  conversation_id: id, check: 'frobnicate', check_label: 'Frobnicate', reason: 'Doohickey is crooked', patient_name: 'Zephyra Quill', visit_label: 'Thu 8:00 AM',
  promise: null, created_at: '2026-11-12T10:00:00.000Z', primary: null, ...over,
});

describe('the exception diagram as drawn', () => {
  it('draws the live counts as chips, with the queue as a person box and the queue and lines as buttons', () => {
    const html = draw(live());
    expect(html).toContain('role="group"');
    expect(html).toContain('flow__box--person');
    for (const text of ['Connected', '4 failing', '0 failing', '4 open', '2 at risk', '5 cleared', 'Twiddle it', 'Polish it']) expect(html).toContain(text);
    expect(html).toContain('Failure → Ops queue');
    expect(html.match(/role="button"/g)).toHaveLength(4); // the queue and three lines
    expect(html).toContain('flow__pulse');
  });

  it('at risk at zero draws no chip and no pulse', () => {
    const html = draw(live({ at_risk: 0 }));
    expect(html).not.toContain('at risk');
    expect(html).not.toContain('flow__pulse');
  });

  it('with no live yet the boxes draw with no counts', () => {
    const html = draw(null);
    expect(html).toContain('flow__box--person');
    expect(html).not.toContain('flow__chip');
    expect(html).not.toContain('flow__edge--traffic');
  });

  it('only an exception workflow draws, and a live answer of another pattern draws no counts', () => {
    expect(renderToStaticMarkup(<ExceptionDiagram workflow={{ ...FROB_DETAIL, pattern: 'report' }} live={null} />)).toBe('');
    expect(draw({ pattern: 'cadence', cadence: null as never })).toContain('flow__box--person');
    expect(draw({ pattern: 'cadence', cadence: null as never })).not.toContain('flow__chip');
  });

  it('a diagram of an invented check names its words from the workflow alone', () => {
    const html = renderToStaticMarkup(<ExceptionDiagram workflow={{ ...FROB_DETAIL, name: 'Other thing' }} live={live()} />);
    expect(html).toContain('How Other thing works');
  });
});

describe('the drawer\'s list', () => {
  const query = { check: 'frobnicate', state: 'open' as const };

  it('reads the open items of the check, and the next page from the cursor', async () => {
    const { calls, seen } = fakeCalls({ list: async (q) => (q.before === undefined ? { items: [item(12), item(11)], total: 3, next: '11' } : { items: [item(10)], total: 3, next: null }) });
    const d = createDrawerDriver({ calls, query });
    await d.load();
    expect(seen.list).toEqual([{ check: 'frobnicate', state: 'open' }]);
    expect(d.store.get().rows.map((r) => r.conversation_id)).toEqual([12, 11]);
    expect(d.store.get().next).toBe('11');
    await d.load('11');
    expect(seen.list[1]).toEqual({ check: 'frobnicate', state: 'open', before: '11' });
    expect(d.store.get().rows.map((r) => r.conversation_id)).toEqual([12, 11, 10]);
    expect(d.store.get().next).toBeNull();
    expect(d.store.get().loading).toBe(false);
    await d.load();
    expect(d.store.get().rows.map((r) => r.conversation_id)).toEqual([12, 11]);
  });

  it('an answer that comes back after a newer load, or after the drawer closed, is dropped', async () => {
    const waiting: ((v: { items: ExceptionSummary[]; total: number; next: string | null }) => void)[] = [];
    const { calls } = fakeCalls({ list: () => new Promise((res) => waiting.push(res)) });
    const d = createDrawerDriver({ calls, query });
    const first = d.load();
    const second = d.load();
    waiting[1]?.({ items: [item(2)], total: 1, next: null });
    await second;
    waiting[0]?.({ items: [item(1)], total: 1, next: null });
    await first;
    expect(d.store.get().rows.map((r) => r.conversation_id)).toEqual([2]);
    const third = d.load();
    d.dispose();
    waiting[2]?.({ items: [item(3)], total: 1, next: null });
    await third;
    expect(d.store.get().rows.map((r) => r.conversation_id)).toEqual([2]);
  });

  it('a failed read shows the error and keeps what was there', async () => {
    let fail = false;
    const { calls } = fakeCalls({ list: async () => { if (fail) throw new ApiError(500, 'internal', 'The list is down.'); return { items: [item(1)], total: 1, next: null }; } });
    const d = createDrawerDriver({ calls, query });
    await d.load();
    fail = true;
    await d.load('1');
    expect(d.store.get().error).toBe('The list is down.');
    expect(d.store.get().rows).toHaveLength(1);
    expect(d.store.get().loading).toBe(false);
  });

  it('the drawer body lists each item with its patient, why and when, linking to the item in the inbox', () => {
    const info = exceptionDrawerInfo('line:l_bad', FROB_DETAIL, FROB_LIVE);
    expect(info).not.toBeNull();
    const html = renderToStaticMarkup(
      <DrawerBody info={info as NonNullable<typeof info>} rows={[exceptionRow(item(12, { promise: { due_at: '2026-11-12T19:00:00.000Z', state: 'at_risk', business_minutes_left: 25 } }), NOW)]} loading={false} error={null} more={false} onMore={() => undefined} editHref={null} />,
    );
    expect(html).toContain('Compares the doohickey with its mount');
    expect(html).toContain('4 failing');
    expect(html).toContain('href="/inbox/12"');
    expect(html).toContain('Zephyra Quill');
    expect(html).toContain('Doohickey is crooked · visit Thu 8:00 AM');
    expect(html).toContain('25m left');
  });
});
