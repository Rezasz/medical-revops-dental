import type { CadenceSettings } from '@contracts';
import { RUN_EXIT_REASONS } from '@contracts';
import { describe, expect, it } from 'vitest';
import { CHIP_FONT, FONT, type Flow, type FlowNode } from './diagram/flow';

/** The nodes a workflow diagram draws with words: events and boxes. */
type Drawn = Extract<FlowNode, { kind: 'start' | 'end' | 'task' | 'send' }>;
import { buildCadenceFlow, CADENCE_WIDTH, diagramLabel, MIN_DIAGRAM_WIDTH, MIN_PHONE_DIAGRAM_WIDTH, nodeQuery } from './cadenceFlow';
import { NAMES, RECALL_AUDIENCE, RECALL_LIVE, RECALL_SETTINGS } from './fixtures';
import { stepKindWords } from './model';

const build = (s: CadenceSettings = RECALL_SETTINGS, live: typeof RECALL_LIVE | null = RECALL_LIVE): Flow => buildCadenceFlow(s, RECALL_AUDIENCE, live, NAMES);
const node = (f: Flow, id: string): Drawn => {
  const n = f.nodes.find((x) => x.id === id);
  expect(n, `node ${id}`).toBeDefined();
  return n as Drawn;
};
const drawn = (f: Flow): Drawn[] => f.nodes.filter((n): n is Drawn => n.kind === 'start' || n.kind === 'end' || n.kind === 'task' || n.kind === 'send');
const has = (f: Flow, id: string): boolean => f.nodes.some((n) => n.id === id);
const words = (n: Drawn): string => [...n.label, ...('sub' in n ? n.sub : [])].join(' ');
const chips = (f: Flow, id: string): string[] => (node(f, id).chips ?? []).map((c) => c.text);
const stepIds = (f: Flow): string[] => f.nodes.filter((n) => n.id.startsWith('step:')).map((n) => n.id);
const edge = (f: Flow, id: string): Flow['edges'][number] => {
  const e = f.edges.find((x) => x.id === id);
  expect(e, `edge ${id}`).toBeDefined();
  return e as Flow['edges'][number];
};
const centreY = (n: Drawn): number => ('h' in n ? n.y + n.h / 2 : n.y);

describe('buildCadenceFlow', () => {
  it('one spine node per step, in order, with a day mark each', () => {
    const f = build();
    expect(f.width).toBe(CADENCE_WIDTH);
    expect(CADENCE_WIDTH).toBe(560);
    // Array order, top to bottom: the ids as the nodes are listed, and their y.
    expect(stepIds(f)).toEqual(['step:s1', 'step:s2', 'step:s3', 'step:s4', 'step:s5', 'step:s6', 'step:s7']);
    const ys = stepIds(f).map((id) => node(f, id).y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(new Set(ys).size).toBe(7);
    // A mark per step, at the step's own height: −30d, Due, then +14d and on.
    expect((f.marks ?? []).map((m) => m.text)).toEqual(['−30d', 'Due', '+14d', '+30d', '+45d', '+60d', '+90d']);
    expect((f.marks ?? []).map((m) => m.y)).toEqual(stepIds(f).map((id) => centreY(node(f, id))));
    // An hours step reads in hours, not days.
    const hourly: CadenceSettings = { ...RECALL_SETTINGS, steps: [{ id: 's1', timing: { hours: 0 }, kind: 'message', channel: 'sms', template: 'Hi {first_name}. Reply STOP to opt out.' }, { id: 's2', timing: { hours: 1 }, kind: 'message', channel: 'sms', template: 'Hi {first_name}. Reply STOP to opt out.' }] };
    expect((build(hourly).marks ?? []).map((m) => m.text)).toEqual(['+0h', '+1h']);
    // The steps follow the array, whatever their ids say.
    const swapped: CadenceSettings = { ...RECALL_SETTINGS, steps: [...RECALL_SETTINGS.steps.slice(0, 2)].reverse().map((s, i) => ({ ...s, timing: { day: i * 5 } })) };
    expect(stepIds(build(swapped))).toEqual(['step:s2', 'step:s1']);
  });

  it('every node sits inside the picture, and the lanes tile it from top to bottom', () => {
    const f = build();
    let y = 0;
    for (const l of f.lanes) {
      expect(l.y).toBe(y);
      y += l.h;
    }
    expect(y).toBe(f.height);
    for (const n of f.nodes) {
      expect(n.x, n.id).toBeGreaterThanOrEqual(0);
      expect(n.y, n.id).toBeGreaterThanOrEqual(0);
      if ('w' in n) {
        expect(n.x + n.w, n.id).toBeLessThanOrEqual(CADENCE_WIDTH);
        expect(n.y + n.h, n.id).toBeLessThanOrEqual(f.height);
      }
    }
    expect(f.lanes.map((l) => [l.title, l.tone])).toEqual([
      ['Audience', 'accent-2'],
      ['Code checks', 'accent'],
      ['Cadence', 'accent'],
      ['Assistant', 'accent-2'],
      ['Staff', 'warning'],
    ]);
    // Ids are stable.
    expect(f.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['audience', 'checks', 'step:s1', 'exits', 'exit:booked', 'assistant', 'goal', 'staff']));
  });

  it('the audience and steps are setting boxes, checks and the assistant shared, the exhausted task person', () => {
    const f = build();
    expect(node(f, 'audience')).toMatchObject({ kind: 'start', look: 'setting' });
    for (const id of stepIds(f)) expect(node(f, id), id).toMatchObject({ kind: 'task', look: 'setting' });
    expect(node(f, 'checks')).toMatchObject({ kind: 'task', look: 'shared' });
    expect(node(f, 'assistant')).toMatchObject({ look: 'shared' });
    expect(node(f, 'staff')).toMatchObject({ look: 'person' });
    // The words each box carries.
    expect(words(node(f, 'audience'))).toContain('Recall due');
    expect(words(node(f, 'audience'))).toContain('Start before the due date: 30 days');
    expect(words(node(f, 'checks'))).toContain('Before every send');
    expect(words(node(f, 'checks'))).toContain('booked? replied? opted out?');
    expect(words(node(f, 'checks'))).toContain('Send window, daily caps');
    expect(words(node(f, 'assistant'))).toBe('Patient replies → Recall reply');
    expect(words(node(f, 'goal'))).toBe('Booked');
    expect(words(node(f, 'staff'))).toContain('Recall: no reply after 90 days · Front Office');
    expect(node(f, 'goal')).toMatchObject({ kind: 'end', tone: 'won' });
    // The audience and every box that has a drawer can be selected; the exits header, the goal and the staff task cannot.
    for (const id of ['audience', 'checks', 'assistant', 'step:s1', 'exit:booked']) expect(node(f, id).selectable, id).toBe(true);
    for (const id of ['exits', 'goal', 'staff']) expect(node(f, id).selectable, id).toBeFalsy();
  });

  it('a step reads by its kind: its label and its first line through the sample', () => {
    const f = build();
    expect(words(node(f, 'step:s1'))).toContain('SMS or email');
    expect(words(node(f, 'step:s2'))).toContain('Hi Alex, your cleaning at Atlantic Dental is due now');
    expect(words(node(f, 'step:s2'))).not.toMatch(/[{}]/);
    expect(words(node(f, 'step:s4'))).toContain('Assistant conversation · Recall reply');
    expect(words(node(f, 'step:s6'))).toContain('Task · Front Office');
    expect(words(node(f, 'step:s6'))).toContain('Call about the overdue cleaning');
    // The practice's own label leads; what the step is still reads under it.
    expect(node(f, 'step:s7').label.join(' ')).toBe('Reactivation');
    expect(words(node(f, 'step:s7'))).toContain('SMS');
    // A long template is cut.
    const long: CadenceSettings = { ...RECALL_SETTINGS, steps: [{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: `Hi {first_name}, ${'word '.repeat(60)}Reply STOP.` }] };
    expect(words(node(build(long), 'step:s1')).length).toBeLessThan(160);
    expect(stepKindWords(RECALL_SETTINGS.steps[0]!)).toBe('SMS or email');
  });

  it('live counts become chips; a step with due_today pulses; without live data the diagram draws with no chips', () => {
    const f = build();
    expect(chips(f, 'step:s1')).toEqual(['40 waiting', '6 due today', '120 sent', '52 replied']);
    expect(chips(f, 'step:s2')).toEqual(['22 waiting', '0 due today', '49 sent', '20 replied']);
    expect(node(f, 'step:s1').chips?.map((c) => c.tone)).toEqual(['muted', 'accent', 'muted', 'success']);
    expect(node(f, 'step:s2').chips?.[1]?.tone).toBe('muted');
    expect(chips(f, 'audience')).toEqual(['212 eligible', '15 left out']);
    expect(chips(f, 'checks')).toEqual(['3 held back']);
    expect(chips(f, 'assistant')).toEqual(['7 talking']);
    expect(chips(f, 'goal')).toEqual(['61 in 30 days']);
    expect(chips(f, 'staff')).toEqual(['3 open']);
    // Only the step with something due today pulses.
    expect(drawn(f).filter((n) => n.pulse).map((n) => n.id)).toEqual(['step:s1']);
    // Without live data: no chips, no pulse, no traffic, no exit rows.
    const bare = build(RECALL_SETTINGS, null);
    for (const n of drawn(bare)) {
      expect(n.chips ?? [], n.id).toEqual([]);
      expect(n.pulse, n.id).toBeFalsy();
    }
    for (const e of bare.edges) expect(e.traffic, e.id).toBeUndefined();
    expect(bare.nodes.some((n) => n.id.startsWith('exit:'))).toBe(false);
    expect(words(node(bare, 'step:s2'))).toContain('Hi Alex');
  });

  it('the exits box lists only reasons with counts', () => {
    const f = build();
    const rows = f.nodes.filter((n) => n.id.startsWith('exit:')).map((n) => n.id);
    // The contract's order; the replied row with a zero count and every other zero are left out.
    expect(rows).toEqual(['exit:booked', 'exit:opted_out', 'exit:exhausted', 'exit:not_eligible']);
    expect(words(node(f, 'exit:opted_out'))).toBe('Opted out 4');
    expect(words(node(f, 'exit:not_eligible'))).toBe('No longer due 12');
    expect(has(f, 'exits')).toBe(true);
    expect(words(node(f, 'exits'))).toContain('Exits');
    // Nobody has left: the box says so instead of listing zeros.
    const none = build(RECALL_SETTINGS, { ...RECALL_LIVE, exits_30d: { booked: 0, opted_out: 0 } });
    expect(none.nodes.some((n) => n.id.startsWith('exit:'))).toBe(false);
    expect(words(node(none, 'exits'))).toContain('Nobody has left in 30 days');
    expect(RUN_EXIT_REASONS).toContain('opted_out');
  });

  it('edges carry traffic tiers from 30-day sends', () => {
    const f = build();
    // Each edge between steps leaves the step before it: 120 → 3, 49 → 2, 10 → 2, 3 → 1, 0 → 0.
    expect(['s1-s2', 's2-s3', 's3-s4', 's4-s5', 's5-s6', 's6-s7'].map((k) => edge(f, `e:${k}`).traffic)).toEqual([3, 2, 2, 1, 0, 0]);
    expect(edge(f, 'e:s1-s2').label).toBe('no reply');
    // A step with 50 sends is the top tier, and a step with 1 is the lowest that moves.
    const at = (sent: number) => build(RECALL_SETTINGS, { ...RECALL_LIVE, steps: RECALL_LIVE.steps.map((s) => (s.step_id === 's1' ? { ...s, sent_30d: sent } : s)) });
    expect([0, 1, 9, 10, 49, 50].map((n) => edge(at(n), 'e:s1-s2').traffic)).toEqual([0, 1, 1, 2, 2, 3]);
  });

  it('a call step reads Call · text if no answer; no on_exhausted means no Staff lane node', () => {
    const f = build();
    // s5 has a label of its own, and still says what it is.
    expect(words(node(f, 'step:s5'))).toContain('Assistant call');
    expect(words(node(f, 'step:s5'))).toContain('Call · text if no answer');
    const plain: CadenceSettings = { ...RECALL_SETTINGS, steps: [{ id: 's1', timing: { day: 0 }, kind: 'call', fallback: { template: 'Hi {first_name}. Reply STOP to opt out.' } }] };
    expect(node(build(plain), 'step:s1').label.join(' ')).toBe('Call · text if no answer');
    // Without on_exhausted: no Staff node, no Staff lane, no edge to it.
    const quiet = build({ ...RECALL_SETTINGS, on_exhausted: null });
    expect(has(quiet, 'staff')).toBe(false);
    expect(quiet.lanes.map((l) => l.title)).toEqual(['Audience', 'Code checks', 'Cadence', 'Assistant']);
    expect(quiet.edges.some((e) => e.id === 'e:exhausted')).toBe(false);
    expect(has(f, 'staff') && f.edges.some((e) => e.id === 'e:exhausted')).toBe(true);
  });

  it('the assistant names the scenario that answers a reply, or says the assistant does', () => {
    const noAssistant: CadenceSettings = { ...RECALL_SETTINGS, steps: RECALL_SETTINGS.steps.filter((s) => s.kind !== 'assistant') };
    // (An audience with no reply scenario of its own: with one, that scenario answers: see the test below.)
    expect(words(node(buildCadenceFlow(noAssistant, { ...RECALL_AUDIENCE, reply_scenario: null }, RECALL_LIVE, NAMES), 'assistant'))).toBe('Patient replies → your assistant');
    // A scenario with no title in the list reads by its key.
    expect(words(node(buildCadenceFlow(RECALL_SETTINGS, RECALL_AUDIENCE, null, { ...NAMES, scenarios: {} }), 'assistant'))).toBe('Patient replies → recall_reply');
    // The goal follows the audience.
    expect(words(node(buildCadenceFlow(RECALL_SETTINGS, { ...RECALL_AUDIENCE, goal: 'paid' }, null, NAMES), 'goal'))).toBe('Paid');
    expect(words(node(buildCadenceFlow(RECALL_SETTINGS, { ...RECALL_AUDIENCE, goal: null }, null, NAMES), 'goal'))).toBe('Goal reached');
  });
});

describe('the assistant box names the audience\'s reply scenario first', () => {
  const box = (a: Partial<typeof RECALL_AUDIENCE>, s: CadenceSettings = RECALL_SETTINGS, names = NAMES): string =>
    words(node(buildCadenceFlow(s, { ...RECALL_AUDIENCE, ...a }, null, names), 'assistant'));
  const other: CadenceSettings = { ...RECALL_SETTINGS, steps: RECALL_SETTINGS.steps.map((x) => (x.kind === 'assistant' ? { ...x, scenario_key: 'balance_reply' } : x)) };

  it('reply_scenario first, then the last assistant step\'s scenario, then "your assistant"', () => {
    // The audience's own scenario wins over a step's.
    expect(box({ reply_scenario: 'recall_reply' }, other)).toBe('Patient replies → Recall reply');
    expect(box({ reply_scenario: 'balance_reply' }, RECALL_SETTINGS)).toBe('Patient replies → Balance reply');
    // None on the audience: the last assistant step's.
    expect(box({ reply_scenario: null }, other)).toBe('Patient replies → Balance reply');
    // Neither: the assistant, in words.
    const noAssistant: CadenceSettings = { ...RECALL_SETTINGS, steps: RECALL_SETTINGS.steps.filter((s) => s.kind !== 'assistant') };
    expect(box({ reply_scenario: null }, noAssistant)).toBe('Patient replies → your assistant');
    // A reply scenario the list does not title reads by its key.
    expect(box({ reply_scenario: 'gone_reply' }, RECALL_SETTINGS)).toBe('Patient replies → gone_reply');
  });
});

describe('the diagram never draws below a readable scale (m3)', () => {
  it('its minimum width keeps a label at 9 px or more, which is about 0.82 of the flow', () => {
    expect(MIN_DIAGRAM_WIDTH).toBe(459);
    expect(MIN_DIAGRAM_WIDTH / CADENCE_WIDTH).toBeGreaterThan(0.81);
    expect(MIN_DIAGRAM_WIDTH / CADENCE_WIDTH).toBeLessThan(0.83);
    expect(FONT.label * (MIN_DIAGRAM_WIDTH / CADENCE_WIDTH)).toBeGreaterThanOrEqual(9);
    // One pixel narrower would be under 9 px.
    expect(FONT.label * ((MIN_DIAGRAM_WIDTH - 1) / CADENCE_WIDTH)).toBeLessThan(9);
  });
});

describe('the diagram on a phone', () => {
  it('below 768px chips and sub lines are 9px or more', () => {
    // The smallest text the renderer draws, written here as literals: sub lines 9.5px, chips 8.5px, on a 560-wide flow.
    expect(CADENCE_WIDTH).toBe(560);
    expect(MIN_PHONE_DIAGRAM_WIDTH).toBe(593);
    expect(Math.min(9.5, 8.5) * (MIN_PHONE_DIAGRAM_WIDTH / 560)).toBeGreaterThanOrEqual(9);
    // One pixel narrower and the chips are under 9px.
    expect(8.5 * ((MIN_PHONE_DIAGRAM_WIDTH - 1) / 560)).toBeLessThan(9);
    // The renderer's own sizes are those literals, so a change to them fails here and not on a phone.
    expect(FONT.sub).toBe(9.5);
    expect(CHIP_FONT).toBe(8.5);
    // From 768px the desktop minimum stands.
    expect(MIN_DIAGRAM_WIDTH).toBe(459);
  });
});

describe('nodeQuery', () => {
  it('nodeQuery maps steps, exits and the assistant node to run queries', () => {
    expect(nodeQuery('step:s2')).toEqual({ step: 's2', state: 'active' });
    expect(nodeQuery('step:s12')).toEqual({ step: 's12', state: 'active' });
    expect(nodeQuery('exit:opted_out')).toEqual({ exit: 'opted_out' });
    expect(nodeQuery('exit:not_eligible')).toEqual({ exit: 'not_eligible' });
    // The Assistant node is the patients who replied.
    expect(nodeQuery('assistant')).toEqual({ exit: 'replied' });
    // Everything else has no list of people.
    for (const id of ['audience', 'checks', 'exits', 'goal', 'staff', 'step:', 'exit:', 'exit:bogus', 'step:x1', 'nope']) expect(nodeQuery(id), id).toBeNull();
  });
});

describe('diagramLabel', () => {
  it('says in words what the picture shows, for a screen reader', () => {
    expect(diagramLabel(RECALL_SETTINGS, RECALL_AUDIENCE)).toBe(
      'How Recall due works: 7 steps from −30d to +90d, replies go to the assistant, and what runs out of steps becomes a task for a person.',
    );
    expect(diagramLabel({ ...RECALL_SETTINGS, on_exhausted: null }, RECALL_AUDIENCE)).toBe('How Recall due works: 7 steps from −30d to +90d, and replies go to the assistant.');
    expect(diagramLabel({ ...RECALL_SETTINGS, steps: [RECALL_SETTINGS.steps[1]!], on_exhausted: null }, RECALL_AUDIENCE)).toBe('How Recall due works: 1 step at Due, and replies go to the assistant.');
  });
});
