import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildCadenceFlow } from '../cadenceFlow';
import { NAMES, RECALL_AUDIENCE, RECALL_LIVE, RECALL_SETTINGS } from '../fixtures';
import { existingDiagrams } from './goldenInputs';
import { FlowSvg } from './FlowDiagram';
import { MARK_X, nodeAriaLabel, type Flow } from './flow';

const golden = (name: string): string => readFileSync(fileURLToPath(new URL(`./golden/${name}.html`, import.meta.url)), 'utf8');
const cadence = (live = true): Flow => buildCadenceFlow(RECALL_SETTINGS, RECALL_AUDIENCE, live ? RECALL_LIVE : null, NAMES);
const draw = (flow: Flow, extra: { selected?: string | null; onSelect?: (id: string) => void } = {}): string =>
  renderToStaticMarkup(<FlowSvg flow={flow} label="A cadence" {...extra} />);

describe('FlowSvg grows without changing a diagram that sets none of the new fields', () => {
  // The goldens are the markup the renderer drew at 35ed146, before it grew: Lead Desk's lead flow and FD-37's three scenario flows.
  it.each(['lead', 'scenario-auto', 'scenario-draft', 'scenario-human'])('the %s diagram is byte for byte what it was', (name) => {
    const now = existingDiagrams()[name];
    expect(now).toBeDefined();
    expect(now?.length).toBeGreaterThan(1000);
    expect(now === golden(name), `${name}: the markup differs from the golden`).toBe(true);
  });
});

describe('FlowSvg, as the workflow diagrams use it', () => {
  it('draws chips only for a node that has some', () => {
    const live = draw(cadence(true));
    expect(live).toContain('flow__chips');
    expect(live).toContain('40 waiting');
    expect(live).toContain('212 eligible');
    const bare = draw(cadence(false));
    expect(bare).not.toContain('flow__chips');
    expect(bare).not.toContain('waiting');
  });

  it('rings a node that pulses, and only that node', () => {
    const html = draw(cadence(true));
    expect(html.match(/flow__pulse"/g)).toHaveLength(1);
    expect(draw(cadence(false))).not.toContain('flow__pulse');
  });

  it('marches the dashes of a busy edge, faster the busier, and draws the others still', () => {
    const html = draw(cadence(true));
    expect(html.match(/flow__edge--t3/g)).toHaveLength(1);
    expect(html.match(/flow__edge--t2/g)).toHaveLength(2);
    expect(html.match(/flow__edge--t1/g)).toHaveLength(1);
    expect(draw(cadence(false))).not.toContain('flow__edge--t');
  });

  it('draws the day ruler in the gutter, one mark a step', () => {
    const html = draw(cadence(true));
    for (const m of ['−30d', 'Due', '+14d', '+90d']) expect(html).toContain(`>${m}</text>`);
    expect(html).toContain(`x="${MARK_X}"`);
    expect(html.match(/class="flow__mark"/g)).toHaveLength(7);
  });

  it('draws each look in its own class', () => {
    const html = draw(cadence(true));
    expect(html).toContain('flow__box--setting');
    expect(html).toContain('flow__box--shared');
    expect(html).toContain('flow__box--person');
  });

  it('a selectable node is a focusable button that names itself with its counts; the others are not', () => {
    const html = draw(cadence(true), { onSelect: () => undefined });
    expect(html).toContain('role="button"');
    expect(html).toContain('aria-label="SMS or email. 40 waiting, 6 due today, 120 sent, 52 replied"');
    // Seven steps, the audience, the checks, the assistant and four exit rows.
    expect(html.match(/role="button"/g)).toHaveLength(14);
    expect(html.match(/tabindex="0"/g)).toHaveLength(14);
    // Without a handler nothing is a button.
    expect(draw(cadence(true))).not.toContain('role="button"');
  });

  it('the selected node has a ring and says it is pressed', () => {
    const html = draw(cadence(true), { selected: 'step:s2', onSelect: () => undefined });
    expect(html.match(/flow__ring/g)).toHaveLength(1);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(13);
    expect(draw(cadence(true), { onSelect: () => undefined })).not.toContain('flow__ring');
  });

  it('a node names itself by its label and its counts', () => {
    expect(nodeAriaLabel({ label: ['Patient replies →', 'Recall reply'], chips: [{ text: '7 talking', tone: 'accent' }] })).toBe('Patient replies → Recall reply. 7 talking');
    expect(nodeAriaLabel({ label: ['Before every send'] })).toBe('Before every send');
  });
});
