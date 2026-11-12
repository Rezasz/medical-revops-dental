import type { ActionInfo, Scenario } from '@contracts';
import { describe, expect, it } from 'vitest';
import { EVENT_RADIUS, FLOW_WIDTH, GATEWAY_RADIUS, LANE_LABEL_W, type Flow, type FlowNode } from '../workflows/diagram/flow';
import { buildScenarioFlow } from './flow';

const action = (name: string, kind: 'read' | 'write', group: 'builtin' | 'practice' = 'practice'): ActionInfo => ({
  name,
  kind,
  description: `Does ${name}.`,
  group,
  tiers: ['verified'],
  channels: ['phone', 'other'],
});
const actions = [action('find_slots', 'read'), action('book_slot', 'write'), action('add_note', 'write', 'builtin'), action('hand_off', 'write', 'builtin')];
const cards = [
  { title: 'Emergency', team: 'Clinical' },
  { title: 'Money', team: 'Billing' },
  { title: 'Off topic', team: null },
];
const ctx = { teamName: 'Front Office', humanName: 'Dana', actions, cards };

const base: Scenario = {
  key: 'running_late',
  title: 'Running late',
  when_applies: 'The patient says they will be late for a visit.',
  steps: '1. Offer times with @find_slots.\n2. Book it with @book_slot.\n3. Say thanks.',
  policy: 'auto',
  team_key: 'front_office',
  priority: 'normal',
  holding: null,
  completes_with: 'book_slot',
  channels: ['sms', 'webchat'],
  openers: [],
  enabled: true,
};

const nodeOf = (flow: Flow, id: string): FlowNode => {
  const n = flow.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`no node ${id}`);
  return n;
};
const has = (flow: Flow, id: string): boolean => flow.nodes.some((n) => n.id === id);
const text = (n: FlowNode): string => ('label' in n ? n.label.join(' ') : n.title) + ('sub' in n ? ` ${n.sub.join(' ')}` : '');
const lanes = (flow: Flow): string[] => flow.lanes.map((l) => l.title);

describe('buildScenarioFlow', () => {
  it('auto shows the steps, the completion check and the send', () => {
    const flow = buildScenarioFlow(base, ctx);
    expect(lanes(flow)).toEqual(['Patient', 'Code checks', 'Assistant', 'Checks out']);
    expect(text(nodeOf(flow, 'start'))).toBe('Message on SMS · Website chat');
    expect(text(nodeOf(flow, 'guard-in'))).toContain('Guardrails in');
    expect(text(nodeOf(flow, 'guard-in'))).toContain('3 cards');
    // The tip lists each card and its team.
    expect(nodeOf(flow, 'guard-in')).toMatchObject({ kind: 'send', tip: expect.stringContaining('Money · Billing') });
    expect(nodeOf(flow, 'guard-in')).toMatchObject({ tip: expect.stringContaining('Off topic') });
    expect(text(nodeOf(flow, 'g-card'))).toBe('A card fires?');
    expect(has(flow, 'end-fixed')).toBe(true);
    expect(text(nodeOf(flow, 'match'))).toContain('Matches Running late');
    expect(nodeOf(flow, 'match')).toMatchObject({ tip: 'The patient says they will be late for a visit.' });
    expect(text(nodeOf(flow, 'g-policy'))).toBe('Policy: Auto');
    expect(nodeOf(flow, 'steps')).toMatchObject({ kind: 'subprocess', title: 'How to handle' });
    // The three boundary events, in the scenario's terms.
    expect([0, 1, 2].map((i) => text(nodeOf(flow, `b-${i}`)))).toEqual(['Asks for Dana → hand off', 'Staff replies → reply dropped', '5 rounds → final reply']);
    expect(text(nodeOf(flow, 'completion'))).toContain('Completion check');
    expect(text(nodeOf(flow, 'completion'))).toContain('book_slot');
    expect(text(nodeOf(flow, 'guard-out'))).toContain('Guardrails out');
    expect(nodeOf(flow, 'guard-out')).toMatchObject({ tip: expect.stringContaining('"I\'m Dana"') });
    expect(text(nodeOf(flow, 'g-safe'))).toBe('Reply safe?');
    expect(text(nodeOf(flow, 'end-held'))).toContain('Front Office');
    expect(text(nodeOf(flow, 'send'))).toContain('Send through the gate');
    expect(text(nodeOf(flow, 'end-sent'))).toBe('Reply sent');
    expect(has(flow, 'approve')).toBe(false);
    expect(has(flow, 'handoff')).toBe(false);
    // Without a completing action there is no completion check.
    expect(has(buildScenarioFlow({ ...base, completes_with: null }, ctx), 'completion')).toBe(false);
    // No channel listed, or every one, reads as any channel.
    expect(text(nodeOf(buildScenarioFlow({ ...base, channels: [] }, ctx), 'start'))).toBe('Message on any channel');
    expect(text(nodeOf(buildScenarioFlow({ ...base, channels: ['sms', 'whatsapp', 'email', 'webchat', 'voice', 'social', 'form'] }, ctx), 'start'))).toBe('Message on any channel');
  });

  it('draft adds the staff lane; human goes straight to the handoff with its holding message', () => {
    const draft = buildScenarioFlow({ ...base, policy: 'draft' }, ctx);
    expect(lanes(draft)).toEqual(['Patient', 'Code checks', 'Assistant', 'Checks out', 'Staff']);
    expect(text(nodeOf(draft, 'g-policy'))).toBe('Policy: Draft');
    expect(text(nodeOf(draft, 'approve'))).toContain('Staff approve');
    expect(text(nodeOf(draft, 'approve'))).toContain('writes run on approval');
    expect(text(nodeOf(draft, 'end-staff'))).toBe('Sent by staff');
    expect(has(draft, 'send')).toBe(false);
    expect(has(draft, 'end-sent')).toBe(false);
    expect(has(draft, 'steps')).toBe(true);

    const human = buildScenarioFlow({ ...base, policy: 'human', holding: 'money_holding', completes_with: null }, ctx);
    expect(lanes(human)).toEqual(['Patient', 'Code checks', 'Assistant']);
    expect(text(nodeOf(human, 'g-policy'))).toBe('Policy: Human');
    expect(text(nodeOf(human, 'handoff'))).toContain('Hand off to Front Office with a holding message');
    // The holding message is named in the step's tip.
    expect(nodeOf(human, 'handoff')).toMatchObject({ kind: 'send', tip: expect.stringContaining('Money') });
    expect(has(human, 'end-handoff')).toBe(true);
    for (const id of ['steps', 'guard-out', 'g-safe', 'send', 'approve', 'completion', 'b-0']) expect(has(human, id), id).toBe(false);
    // No holding set: the person hand-off message.
    expect(nodeOf(buildScenarioFlow({ ...base, policy: 'human', holding: null, completes_with: null }, ctx), 'handoff')).toMatchObject({ tip: expect.stringContaining('Asked for a person') });
    // No team chosen yet.
    expect(text(nodeOf(buildScenarioFlow({ ...base, policy: 'human' }, { ...ctx, teamName: null }), 'handoff'))).toContain('to a team');
  });

  it('each step is a row and write actions are marked', () => {
    const flow = buildScenarioFlow(base, ctx);
    const steps = nodeOf(flow, 'steps');
    if (steps.kind !== 'subprocess') throw new Error('not a subprocess');
    expect(steps.rows.map((r) => [r.full, r.required])).toEqual([
      ['Offer times with @find_slots.', false],
      ['Book it with @book_slot.', true],
      ['Say thanks.', false],
    ]);
    for (const r of steps.rows) expect(r.label.length).toBeLessThanOrEqual(21);
    expect(flow.requiredCount).toBe(1);
    // A built-in write counts too; an unknown mention is not a write.
    const more = buildScenarioFlow({ ...base, steps: '1. Note it with @add_note.\n2. Try @launch_rockets.' , completes_with: null }, ctx);
    const rows = nodeOf(more, 'steps');
    if (rows.kind !== 'subprocess') throw new Error('not a subprocess');
    expect(rows.rows.map((r) => r.required)).toEqual([true, false]);
    // No steps: no rows. Many steps: the first seven, then a count of the rest.
    const none = nodeOf(buildScenarioFlow({ ...base, steps: '', completes_with: null }, ctx), 'steps');
    if (none.kind !== 'subprocess') throw new Error('not a subprocess');
    expect(none.rows).toEqual([]);
    const many = nodeOf(buildScenarioFlow({ ...base, steps: Array.from({ length: 12 }, (_, i) => `${i + 1}. Step number ${i + 1}.`).join('\n'), completes_with: null }, ctx), 'steps');
    if (many.kind !== 'subprocess') throw new Error('not a subprocess');
    expect(many.rows).toHaveLength(8);
    expect(many.rows[7]?.label).toBe('+ 5 more steps');
  });

  it('every node lies inside the width and lanes stack without gaps or overlap', () => {
    const long = 'A very long scenario title that goes on and on well past any box';
    const cases: Scenario[] = [
      base,
      { ...base, policy: 'draft' },
      { ...base, policy: 'human', holding: 'complaint_handoff', completes_with: null },
      { ...base, title: long, when_applies: long.repeat(3), steps: Array.from({ length: 20 }, (_, i) => `${i + 1}. ${long} @book_slot`).join('\n'), channels: ['sms', 'whatsapp', 'email', 'webchat', 'voice'] },
      { ...base, title: long, policy: 'draft', steps: '', completes_with: null, channels: [] },
    ];
    const wide = { ...ctx, teamName: 'The Front Office And Billing Desk', humanName: 'Bartholomew' };
    for (const s of cases) {
      for (const c of [ctx, wide]) {
        const flow = buildScenarioFlow(s, c);
        const label = `${s.policy} ${s.title.length}`;
        expect(flow.width, label).toBe(FLOW_WIDTH);
        let y = 0;
        for (const lane of flow.lanes) {
          expect(lane.y, `${label} ${lane.id} starts where the last ended`).toBe(y);
          expect(lane.h, label).toBeGreaterThan(0);
          y += lane.h;
        }
        expect(flow.height, label).toBe(y);
        for (const n of flow.nodes) {
          const box =
            n.kind === 'task' || n.kind === 'send' || n.kind === 'subprocess'
              ? { x0: n.x, x1: n.x + n.w, y0: n.y, y1: n.y + n.h }
              : { x0: n.x - radius(n), x1: n.x + radius(n), y0: n.y - radius(n), y1: n.y + radius(n) };
          expect(box.x0, `${label} ${n.id} left`).toBeGreaterThanOrEqual(LANE_LABEL_W);
          expect(box.x1, `${label} ${n.id} right`).toBeLessThanOrEqual(FLOW_WIDTH);
          expect(box.y0, `${label} ${n.id} top`).toBeGreaterThanOrEqual(0);
          expect(box.y1, `${label} ${n.id} bottom`).toBeLessThanOrEqual(flow.height);
          // Its centre sits in a lane.
          const cy = (box.y0 + box.y1) / 2;
          expect(flow.lanes.some((l) => cy >= l.y && cy <= l.y + l.h), `${label} ${n.id} in a lane`).toBe(true);
        }
        for (const e of flow.edges) for (const [px, py] of e.points) {
          expect(px, `${label} ${e.id}`).toBeGreaterThanOrEqual(0);
          expect(px, `${label} ${e.id}`).toBeLessThanOrEqual(FLOW_WIDTH);
          expect(py, `${label} ${e.id}`).toBeGreaterThanOrEqual(0);
          expect(py, `${label} ${e.id}`).toBeLessThanOrEqual(flow.height);
        }
        // Node ids are unique: the renderer keys on them.
        expect(new Set(flow.nodes.map((n) => n.id)).size, label).toBe(flow.nodes.length);
      }
    }
  });
});

function radius(n: FlowNode): number {
  if (n.kind === 'gateway') return GATEWAY_RADIUS;
  if (n.kind === 'boundary') return 10;
  return EVENT_RADIUS;
}
