import { describe, expect, it } from 'vitest';
import type { Category, Playbook } from '../contracts.js';
import { LOCAL_TOOL_NAMES, createMemoryHost, localToolDefs, runLocalTool } from './tools.js';

function pb(category: Category): Playbook {
  return {
    category,
    system_prompt: `${category} prompt`,
    fields: [
      { key: 'area', label: 'Area', required: true },
      { key: 'budget_aed', label: 'Budget (AED)', required: true },
      { key: 'name', label: 'Name', required: true },
      { key: 'timeline', label: 'Timeline', required: false },
    ],
    opening_message: 'x',
    handover_message_to_lead: 'x',
    agent_message_template: 'x',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

const playbookFor = (c: Category) => pb(c);

describe('localToolDefs', () => {
  it('offers only set_category and handover_to_admin without a category', () => {
    expect(localToolDefs(null).map((t) => t.name)).toEqual(['set_category', 'handover_to_admin']);
  });

  it('offers all four with a playbook and lists the allowed keys for save_fields', () => {
    const defs = localToolDefs(pb('rental'));
    expect(defs.map((t) => t.name).sort()).toEqual([...LOCAL_TOOL_NAMES].sort());
    const save = defs.find((d) => d.name === 'save_fields')!;
    expect(save.description).toContain('area, budget_aed, name, timeline');
  });
});

describe('set_category', () => {
  it('accepts a known category and rejects anything else', async () => {
    const host = createMemoryHost({ category: null, collected: {}, status: 'chatting', playbookFor });
    expect(await runLocalTool('set_category', { category: 'villa' }, host)).toMatch(/^error: category must be one of/);
    expect(host.state().category).toBeNull();
    expect(await runLocalTool('set_category', { category: 'rental' }, host)).toMatch(/^ok/);
    expect(host.state().category).toBe('rental');
  });
});

describe('save_fields', () => {
  it('saves known keys trimmed and refuses unknown keys by name', async () => {
    const host = createMemoryHost({ category: 'offplan', collected: {}, status: 'chatting', playbookFor });
    const res = await runLocalTool('save_fields', { fields: { area: '  JVC ', bedrooms: '2', pool: 'yes' } }, host);
    expect(res).toContain('saved: area');
    expect(res).toContain('refused unknown keys: bedrooms, pool');
    expect(host.state().collected).toEqual({ area: 'JVC' });
  });

  it('refuses every key when none is known and saves nothing', async () => {
    const host = createMemoryHost({ category: 'offplan', collected: {}, status: 'chatting', playbookFor });
    const res = await runLocalTool('save_fields', { fields: { colour: 'red' } }, host);
    expect(res).toMatch(/^error: .*refused unknown keys: colour/);
    expect(host.state().collected).toEqual({});
  });

  it('stringifies numbers and refuses non-text values', async () => {
    const host = createMemoryHost({ category: 'offplan', collected: {}, status: 'chatting', playbookFor });
    const res = await runLocalTool('save_fields', { fields: { budget_aed: 1500000, area: { x: 1 } } }, host);
    expect(res).toContain('saved: budget_aed');
    expect(res).toContain('refused invalid values: area');
    expect(host.state().collected).toEqual({ budget_aed: '1500000' });
  });

  it('needs a category first', async () => {
    const host = createMemoryHost({ category: null, collected: {}, status: 'chatting', playbookFor });
    expect(await runLocalTool('save_fields', { fields: { area: 'x' } }, host)).toMatch(/^error: call set_category first/);
  });
});

describe('mark_qualified', () => {
  it('refuses with "missing: …" listing every empty required key', async () => {
    const host = createMemoryHost({ category: 'offplan', collected: { area: 'JVC', budget_aed: ' ' }, status: 'chatting', playbookFor });
    expect(await runLocalTool('mark_qualified', { summary: 'wants JVC' }, host)).toBe('missing: budget_aed, name');
    expect(host.qualified).toBe(false);
  });

  it('qualifies once every required field is filled', async () => {
    const host = createMemoryHost({
      category: 'offplan',
      collected: { area: 'JVC', budget_aed: '1m', name: 'Sara' },
      status: 'chatting',
      playbookFor,
    });
    expect(await runLocalTool('mark_qualified', { summary: 'JVC 1m' }, host)).toMatch(/^ok/);
    expect(host.qualified).toBe(true);
    expect(host.state().status).toBe('qualified');
  });

  it('refuses when the lead is already qualified or further along', async () => {
    for (const status of ['qualified', 'needs_agent', 'handed_over', 'won'] as const) {
      const host = createMemoryHost({
        category: 'offplan',
        collected: { area: 'JVC', budget_aed: '1m', name: 'Sara' },
        status,
        playbookFor,
      });
      expect(await runLocalTool('mark_qualified', { summary: 'x' }, host)).toBe('error: already qualified');
    }
  });

  it('needs a summary', async () => {
    const host = createMemoryHost({
      category: 'offplan',
      collected: { area: 'JVC', budget_aed: '1m', name: 'Sara' },
      status: 'chatting',
      playbookFor,
    });
    expect(await runLocalTool('mark_qualified', { summary: '  ' }, host)).toBe('error: summary is required');
  });
});

describe('handover_to_admin and bad input', () => {
  it('records the handover in the memory host', async () => {
    const host = createMemoryHost({ category: null, collected: {}, status: 'chatting', playbookFor });
    expect(await runLocalTool('handover_to_admin', { reason: 'complaint' }, host)).toMatch(/^ok/);
    expect(host.handedOver).toBe('complaint');
  });

  it('answers invalid arguments with an error result instead of throwing', async () => {
    const host = createMemoryHost({ category: 'offplan', collected: {}, status: 'chatting', playbookFor });
    expect(await runLocalTool('save_fields', null, host)).toMatch(/^error:/);
    expect(await runLocalTool('save_fields', { fields: 'area=x' }, host)).toMatch(/^error:/);
  });
});
