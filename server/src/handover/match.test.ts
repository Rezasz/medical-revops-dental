import { describe, expect, it } from 'vitest';
import type { Agent, Lead } from '../contracts.js';
import { buildTemplateValues, matchPortalAgent, pickRoundRobin } from './match.js';

function agent(over: Partial<Agent> & { id: number }): Agent {
  return {
    first_name: 'A',
    last_name: 'B',
    email: null,
    whatsapp: `+97150000${String(over.id).padStart(4, '0')}`,
    categories: ['offplan', 'secondary', 'rental'],
    bitrix_user_id: null,
    bayut_agent_ref: null,
    pf_agent_ref: null,
    active: true,
    last_assigned_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    pin_void: false,
    pin_locked_until: null,
    demo: false,
    ...over,
  };
}

describe('matchPortalAgent', () => {
  it('matches a bayut lead on bayut_agent_ref by id, not on pf_agent_ref', () => {
    const agents = [agent({ id: 1, pf_agent_ref: 'X9' }), agent({ id: 2, bayut_agent_ref: 'X9' })];
    expect(matchPortalAgent(agents, 'bayut', 'id=X9')?.id).toBe(2);
    expect(matchPortalAgent(agents, 'propertyfinder', 'id=X9')?.id).toBe(1);
  });

  it('falls back to email (case-insensitive) when the id does not match', () => {
    const agents = [agent({ id: 1, email: 'Sara@Prima.test' })];
    expect(matchPortalAgent(agents, 'bayut', 'id=nope;email=SARA@prima.test')?.id).toBe(1);
  });

  it('falls back to phone against the agent whatsapp', () => {
    const agents = [agent({ id: 1, whatsapp: '+971501234567' })];
    expect(matchPortalAgent(agents, 'propertyfinder', 'phone=+971501234567')?.id).toBe(1);
  });

  it('prefers id over email over phone', () => {
    const agents = [
      agent({ id: 1, whatsapp: '+971501234567' }),
      agent({ id: 2, email: 'x@prima.test' }),
      agent({ id: 3, bayut_agent_ref: 'B1' }),
    ];
    const ref = 'id=B1;email=x@prima.test;phone=+971501234567';
    expect(matchPortalAgent(agents, 'bayut', ref)?.id).toBe(3);
    expect(matchPortalAgent(agents.slice(0, 2), 'bayut', ref)?.id).toBe(2);
  });

  it('skips inactive agents and returns null without a match or ref', () => {
    const agents = [agent({ id: 1, bayut_agent_ref: 'B1', active: false })];
    expect(matchPortalAgent(agents, 'bayut', 'id=B1')).toBeNull();
    expect(matchPortalAgent(agents, 'bayut', null)).toBeNull();
  });

  it('never matches a whatsapp lead', () => {
    const agents = [agent({ id: 1, email: 'x@prima.test' })];
    expect(matchPortalAgent(agents, 'whatsapp', 'email=x@prima.test')).toBeNull();
  });
});

describe('pickRoundRobin', () => {
  it('picks the oldest last_assigned_at, nulls first, then lowest id', () => {
    const agents = [
      agent({ id: 3, last_assigned_at: '2026-02-01T00:00:00.000Z' }),
      agent({ id: 2, last_assigned_at: '2026-01-01T00:00:00.000Z' }),
      agent({ id: 5 }),
      agent({ id: 4 }),
    ];
    expect(pickRoundRobin(agents, 'offplan')?.id).toBe(4);
    expect(pickRoundRobin(agents.filter((a) => a.id !== 4 && a.id !== 5), 'offplan')?.id).toBe(2);
  });

  it('only considers active agents that cover the category', () => {
    const agents = [
      agent({ id: 1, categories: ['rental'] }),
      agent({ id: 2, active: false }),
      agent({ id: 3, categories: ['offplan'], last_assigned_at: '2026-03-01T00:00:00.000Z' }),
    ];
    expect(pickRoundRobin(agents, 'offplan')?.id).toBe(3);
    expect(pickRoundRobin(agents, 'secondary')).toBeNull();
  });
});

describe('buildTemplateValues', () => {
  const lead = {
    id: 7,
    name: null,
    phone: '+971551234567',
    category: 'offplan',
    summary: 'Wants a 2BR',
    listing_ref: 'MR-12',
    source: 'bayut',
  } as Lead;

  it('builds every placeholder, falling back to the phone for a missing name', () => {
    const v = buildTemplateValues(lead, agent({ id: 1, first_name: 'Sara' }), 'https://x.test', 'Off-plan');
    expect(v).toEqual({
      lead_name: '+971551234567',
      lead_phone: '+971551234567',
      category: 'Off-plan',
      summary: 'Wants a 2BR',
      listing_ref: 'MR-12',
      source: 'Bayut',
      wa_link: 'https://wa.me/971551234567',
      app_link: 'https://x.test/my-leads/7',
      agent_first_name: 'Sara',
    });
  });

  it('leaves category, summary and listing_ref empty when the lead has none', () => {
    const v = buildTemplateValues({ ...lead, category: null, summary: null, listing_ref: null }, agent({ id: 1 }), 'https://x.test', '');
    expect(v.category).toBe('');
    expect(v.summary).toBe('');
    expect(v.listing_ref).toBe('');
  });
});

describe('demo agents (LD-28)', () => {
  // Stored inactive, but these hold even if one were active: a real lead must never reach a demo agent.
  const demo = agent({ id: 1, demo: true, active: true, bayut_agent_ref: 'X9', email: 'd@example.com', last_assigned_at: null });
  const real = agent({ id: 2, last_assigned_at: '2026-01-02T00:00:00.000Z' });

  it('are never matched to a portal lead', () => {
    expect(matchPortalAgent([demo], 'bayut', 'id=X9')).toBeNull();
    expect(matchPortalAgent([demo], 'bayut', 'email=d@example.com')).toBeNull();
  });

  it('are never picked by round robin, even when they would be next', () => {
    expect(pickRoundRobin([demo, real], 'offplan')?.id).toBe(2);
    expect(pickRoundRobin([demo], 'offplan')).toBeNull();
  });
});
