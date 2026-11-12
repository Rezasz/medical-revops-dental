import type { ExceptionLive } from '@contracts';
import { describe, expect, it } from 'vitest';
import type { Flow, FlowNode } from '../workflows/diagram/flow';
import { buildExceptionFlow, EXCEPTION_WIDTH, exceptionDiagramLabel, exceptionDrawerInfo, exceptionNodeQuery, exceptionStamp } from './exceptionFlow';
import { FROB_DETAIL, FROB_LIVE } from './fixtures';

type Drawn = Extract<FlowNode, { kind: 'start' | 'end' | 'task' | 'send' }>;
const build = (live: ExceptionLive | null = FROB_LIVE, wf = FROB_DETAIL): Flow => buildExceptionFlow('frobnicate', wf, live);
const node = (f: Flow, id: string): Drawn => {
  const n = f.nodes.find((x) => x.id === id);
  expect(n, `node ${id}`).toBeDefined();
  return n as Drawn;
};
const has = (f: Flow, id: string): boolean => f.nodes.some((n) => n.id === id);
const chips = (f: Flow, id: string): string[] => (node(f, id).chips ?? []).map((c) => c.text);
const words = (n: Drawn): string => [...n.label, ...('sub' in n ? n.sub : [])].join(' ');
const ids = (f: Flow, prefix: string): string[] => f.nodes.filter((n) => n.id.startsWith(prefix)).map((n) => n.id);

describe('buildExceptionFlow', () => {
  it('one box per line; the failure fork is a person box; counts become chips', () => {
    const f = build();
    expect(f.width).toBe(EXCEPTION_WIDTH);
    // The trigger says the schedule; Gather says whether the connector is there.
    expect(words(node(f, 'trigger'))).toContain('Every 20 minutes while the office is open');
    expect(chips(f, 'gather')).toEqual(['Connected']);
    expect(node(f, 'gather').look).toBe('shared');
    // One shared box per line, in the live view's order, each with its how and its failing count.
    expect(ids(f, 'line:')).toEqual(['line:l_ok', 'line:l_bad', 'line:l_todo']);
    expect(node(f, 'line:l_bad').look).toBe('shared');
    expect(words(node(f, 'line:l_bad'))).toContain('Doohickey aligned');
    expect(words(node(f, 'line:l_bad'))).toContain('Compares the doohickey with its mount');
    expect(chips(f, 'line:l_bad')).toEqual(['4 failing']);
    expect(chips(f, 'line:l_ok')).toEqual(['0 failing']);
    // The fork: all clear is a won end, failure goes to the team's queue in a person box.
    const clear = node(f, 'clear');
    expect(clear.kind).toBe('end');
    expect(clear.kind === 'end' && clear.tone).toBe('won');
    expect(words(clear)).toContain('All clear → recorded');
    expect(chips(f, 'clear')).toEqual(['5 cleared']);
    const queue = node(f, 'queue');
    expect(queue.look).toBe('person');
    expect(words(queue)).toContain('Failure → Ops queue');
    expect(chips(f, 'queue')).toEqual(['4 open', '2 at risk']);
  });

  it('at risk above zero draws a danger chip and pulses the queue; at zero it draws neither', () => {
    const risky = build({ ...FROB_LIVE, at_risk: 3 });
    expect(chips(risky, 'queue')).toContain('3 at risk');
    expect(node(risky, 'queue').chips?.find((c) => c.text === '3 at risk')?.tone).toBe('danger');
    expect(node(risky, 'queue').pulse).toBe(true);
    const calm = build({ ...FROB_LIVE, at_risk: 0 });
    expect(chips(calm, 'queue')).toEqual(['4 open']);
    expect(node(calm, 'queue').pulse).toBeUndefined();
  });

  it('with no live yet the boxes draw with no counts', () => {
    const f = build(null);
    for (const n of f.nodes) expect(n.kind === 'subprocess' || n.kind === 'gateway' || n.kind === 'boundary' ? [] : (n.chips ?? []), n.id).toEqual([]);
    expect(has(f, 'trigger') && has(f, 'gather') && has(f, 'queue') && has(f, 'clear')).toBe(true);
    expect(node(f, 'queue').look).toBe('person');
    expect(ids(f, 'line:')).toEqual([]);
    expect(f.edges.every((e) => !e.traffic)).toBe(true);
  });

  it('edges carry traffic from the checks of the week, and none when nothing was checked', () => {
    const busy = build({ ...FROB_LIVE, checked_7d: 60 });
    const chain = busy.edges.filter((e) => !e.id.startsWith('e:act:'));
    expect(chain.length).toBeGreaterThanOrEqual(4);
    expect(chain.every((e) => e.traffic === 3)).toBe(true);
    expect(build({ ...FROB_LIVE, checked_7d: 5 }).edges.find((e) => e.id === 'e:gather-l_ok')?.traffic).toBe(1);
    expect(build({ ...FROB_LIVE, checked_7d: 0 }).edges.every((e) => !e.traffic)).toBe(true);
    // The actions' edges are not what the checks run through.
    expect(busy.edges.filter((e) => e.id.startsWith('e:act:')).every((e) => !e.traffic)).toBe(true);
  });

  it("the actions are small setting boxes with their labels and no counts, in the check's order, and only when it has some", () => {
    const f = build();
    expect(ids(f, 'act:')).toEqual(['act:twiddle', 'act:polish']);
    expect(node(f, 'act:twiddle').look).toBe('setting');
    expect(words(node(f, 'act:twiddle'))).toContain('Twiddle it');
    expect(chips(f, 'act:twiddle')).toEqual([]);
    expect(chips(f, 'act:polish')).toEqual([]);
    expect(f.edges.filter((e) => e.id.startsWith('e:act:')).map((e) => e.id)).toEqual(['e:act:twiddle', 'e:act:polish']);
    // The counts of what people did are not boxes.
    expect(ids(f, 'act:').join()).not.toContain('twiddled');
    expect(ids(build({ ...FROB_LIVE, actions: [] }), 'act:')).toEqual([]);
    expect(build({ ...FROB_LIVE, actions: [] }).lanes.map((l) => l.id)).not.toContain('lane-actions');
    expect(ids(build(null), 'act:')).toEqual([]);
  });

  it('only the queue and the line boxes can be picked', () => {
    const f = build();
    const pickable = f.nodes.filter((n) => 'selectable' in n && n.selectable).map((n) => n.id);
    expect(pickable.sort()).toEqual(['line:l_bad', 'line:l_ok', 'line:l_todo', 'queue']);
  });

  it('every node sits inside the picture, and the lanes tile it from top to bottom', () => {
    for (const live of [FROB_LIVE, null, { ...FROB_LIVE, lines: [], actions: [] }]) {
      const f = build(live);
      let y = 0;
      for (const l of f.lanes) {
        expect(l.y).toBe(y);
        y += l.h;
      }
      expect(y).toBe(f.height);
      for (const n of f.nodes) {
        expect(n.x, n.id).toBeGreaterThanOrEqual(0);
        if (n.kind === 'task' || n.kind === 'send') {
          expect(n.x + n.w, n.id).toBeLessThanOrEqual(f.width);
          expect(n.y + n.h, n.id).toBeLessThanOrEqual(f.height);
        }
      }
    }
  });

  it('a live answer for another check is not drawn, and a team with no name shows its key', () => {
    expect(chips(buildExceptionFlow('other_check', FROB_DETAIL, FROB_LIVE), 'queue')).toEqual([]);
    expect(words(node(build(FROB_LIVE, { ...FROB_DETAIL, teams: [] }), 'queue'))).toContain('Failure → ops_team queue');
    expect(words(node(build(FROB_LIVE, { ...FROB_DETAIL, settings: {} }), 'queue'))).toContain('Failure → queue');
  });

  it('a click opens the open list for the queue and for every line, and nothing for the rest', () => {
    expect(exceptionNodeQuery('frobnicate', 'queue')).toEqual({ check: 'frobnicate', state: 'open' });
    expect(exceptionNodeQuery('frobnicate', 'line:l_bad')).toEqual({ check: 'frobnicate', state: 'open' });
    for (const id of ['trigger', 'gather', 'clear', 'act:twiddled', 'lines', 'nope']) expect(exceptionNodeQuery('frobnicate', id), id).toBeNull();
    const queue = exceptionDrawerInfo('queue', FROB_DETAIL, FROB_LIVE);
    expect(queue?.title).toBe('Ops queue');
    expect(queue?.heading).toBe('Open items');
    expect(queue?.lines).toEqual(['4 open, 2 at risk of missing their reply time']);
    const line = exceptionDrawerInfo('line:l_bad', FROB_DETAIL, FROB_LIVE);
    expect(line?.title).toBe('Doohickey aligned');
    expect(line?.lines).toEqual(['Compares the doohickey with its mount', '4 failing']);
    expect(line?.heading).toBe('Open items');
    expect(exceptionDrawerInfo('line:gone', FROB_DETAIL, FROB_LIVE)).toBeNull();
    expect(exceptionDrawerInfo('trigger', FROB_DETAIL, FROB_LIVE)).toBeNull();
  });

  it('the picture has words for a screen reader, and a stamp that changes with the counts', () => {
    expect(exceptionDiagramLabel(FROB_DETAIL, FROB_LIVE)).toBe('How Frobnication check works: it runs every 20 minutes while the office is open, checks 3 things, and sends failures to the Ops queue.');
    expect(exceptionDiagramLabel(FROB_DETAIL, null)).toContain('Frobnication check');
    expect(exceptionStamp(null)).toBe('');
    expect(exceptionStamp(FROB_LIVE)).not.toBe(exceptionStamp({ ...FROB_LIVE, open: 5 }));
  });

  it('Gather says Connected or Not connected, by the live view, in a warning tone when it is not', () => {
    const gather = (live: ExceptionLive) => buildExceptionFlow('frobnicate', FROB_DETAIL, live).nodes.find((n) => n.id === 'gather') as { chips?: { text: string; tone: string }[] };
    expect(gather(FROB_LIVE).chips).toEqual([{ text: 'Connected', tone: 'success' }]);
    expect(gather({ ...FROB_LIVE, connected: false }).chips).toEqual([{ text: 'Not connected', tone: 'warning' }]);
  });
});
