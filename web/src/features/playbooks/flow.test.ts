import { describe, expect, it } from 'vitest';
import { buildFlow, FONT, truncate, wrap, type Flow, type FlowNode } from './flow';

const playbook = {
  label: 'Off-plan',
  fields: [
    { key: 'budget', label: 'Budget', required: true },
    { key: 'area', label: 'Area', required: true },
    { key: 'name', label: 'Name', required: false },
  ],
  opening_message: 'Hi {lead_name}!',
  handover_message_to_lead: '{agent_first_name} will call you.',
  agent_message_template: 'New lead {lead_name}',
};

const node = (flow: Flow, id: string): FlowNode => {
  const n = flow.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`no node ${id}`);
  return n;
};

describe('wrap', () => {
  it('breaks on words within the width', () => {
    const lines = wrap('All 12 required answered here', 80, FONT.label);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(Math.floor(80 / (FONT.label * 0.56)));
  });
  it('cuts a word longer than a line and caps the line count', () => {
    expect(wrap('a'.repeat(50), 60, 10)[0]?.endsWith('…')).toBe(true);
    const capped = wrap('one two three four five six seven eight nine ten', 40, 10, 2);
    expect(capped).toHaveLength(2);
    expect(capped[1]?.endsWith('…')).toBe(true);
  });
});

describe('truncate', () => {
  it('keeps short text and shortens long text to the limit', () => {
    expect(truncate(' Budget ', 10)).toBe('Budget');
    expect(truncate('Preferred move-in date', 10)).toBe('Preferred…');
  });
});

describe('buildFlow', () => {
  it('lists every playbook field in the ask step with its required flag', () => {
    const ask = node(buildFlow(playbook), 'ask');
    expect(ask.kind).toBe('subprocess');
    if (ask.kind !== 'subprocess') return;
    expect(ask.rows.map((r) => [r.label, r.required])).toEqual([['Budget', true], ['Area', true], ['Name', false]]);
  });

  it('names the number of required fields at the gateway', () => {
    const flow = buildFlow(playbook);
    expect(flow.requiredCount).toBe(2);
    const g = node(flow, 'g-required');
    expect(g.kind === 'gateway' && g.label.join(' ')).toBe('All 2 required answered?');
  });

  it('says when a playbook has no required fields', () => {
    const g = node(buildFlow({ ...playbook, fields: [{ key: 'name', label: 'Name', required: false }] }), 'g-required');
    expect(g.kind === 'gateway' && g.label.join(' ')).toContain('no required fields');
  });

  it('follows edits: a required field added or toggled changes the picture', () => {
    const more = buildFlow({ ...playbook, fields: [...playbook.fields, { key: 'beds', label: 'Bedrooms', required: true }] });
    expect(more.requiredCount).toBe(3);
    // Up to about 4 fields the box keeps the height its three boundary events need; past that it grows.
    const many = Array.from({ length: 8 }, (_, i) => ({ key: `f${i}`, label: `Field ${i}`, required: true }));
    expect(buildFlow({ ...playbook, fields: many }).height).toBeGreaterThan(buildFlow(playbook).height);
  });

  it('puts the type name in the AI lane and the messages in the send tooltips', () => {
    const flow = buildFlow(playbook);
    expect(flow.lanes.map((l) => l.title)).toEqual(['Lead', 'AI · Off-plan', 'Medical RevOps', 'Agent']);
    const opening = node(flow, 'opening');
    expect(opening.kind === 'send' && opening.tip).toBe('Hi {lead_name}!');
    const handover = node(flow, 'handover');
    expect(handover.kind === 'send' && handover.tip).toContain('{agent_first_name} will call you.');
    expect(handover.kind === 'send' && handover.tip).toContain('New lead {lead_name}');
  });

  it('shortens a long field label but keeps the full one for the tooltip', () => {
    const long = 'Preferred handover quarter for the unit';
    const ask = node(buildFlow({ ...playbook, fields: [{ key: 'q', label: long, required: true }] }), 'ask');
    if (ask.kind !== 'subprocess') throw new Error('not a subprocess');
    expect(ask.rows[0]?.label.length).toBeLessThanOrEqual(20);
    expect(ask.rows[0]?.full).toBe(long);
  });

  it('keeps every node and edge inside the canvas, and lanes stacked without gaps', () => {
    for (const fields of [[], playbook.fields, Array.from({ length: 15 }, (_, i) => ({ key: `f${i}`, label: `Field ${i}`, required: i % 2 === 0 }))]) {
      const flow = buildFlow({ ...playbook, fields });
      for (const e of flow.edges) {
        for (const [x, y] of e.points) {
          expect(x, e.id).toBeGreaterThanOrEqual(0);
          expect(x, e.id).toBeLessThanOrEqual(flow.width);
          expect(y, e.id).toBeGreaterThanOrEqual(0);
          expect(y, e.id).toBeLessThanOrEqual(flow.height);
        }
      }
      for (const n of flow.nodes) {
        const right = 'w' in n ? n.x + n.w : n.x;
        const bottom = 'h' in n ? n.y + n.h : n.y;
        expect(right, n.id).toBeLessThanOrEqual(flow.width);
        expect(bottom, n.id).toBeLessThanOrEqual(flow.height);
      }
      let y = 0;
      for (const l of flow.lanes) {
        expect(l.y).toBe(y);
        y += l.h;
      }
      expect(y).toBe(flow.height);
    }
  });

  it('gives every node and edge a unique id', () => {
    const flow = buildFlow(playbook);
    const ids = [...flow.nodes.map((n) => n.id), ...flow.edges.map((e) => e.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });
});
