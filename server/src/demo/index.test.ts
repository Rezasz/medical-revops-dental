import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BuiltInCategory, InventoryListing, LeadEvent } from '../contracts.js';
import { SEED_PLAYBOOKS } from '../ai/index.js';
import { agentPhones, getLead, listMessages } from '../db/index.js';
import { searchAnswer } from '../routes/inventory.js';
import { seedLead, tmpDb, type TmpDb } from '../../test/helpers.js';
import { buildDemoLeads, buildWorkedLeads, countDemoAgents, countDemoLeads, DEMO_AGENTS, insertDemoLeads, removeDemoLeads, WORKED_LEADS } from './index.js';

// The captured search answer (6 real listings, 2 per segment), trimmed the way the inventory route trims it.
const LISTINGS: InventoryListing[] = searchAnswer.parse(
  JSON.parse(readFileSync(new URL('../../test/fixtures/inventory/search_all.json', import.meta.url), 'utf8')),
).items;
const NOW = new Date('2026-10-25T16:00:00.000Z');

describe('buildDemoLeads', () => {
  const leads = buildDemoLeads(LISTINGS, NOW);

  it('makes 20 leads: 4 new, 8 chatting, 4 qualified, 3 waiting for an agent, 1 lost', () => {
    expect(leads).toHaveLength(20);
    const by = (s: string) => leads.filter((l) => l.status === s).length;
    expect([by('new'), by('chatting'), by('qualified'), by('needs_agent'), by('lost')]).toEqual([4, 8, 4, 3, 1]);
  });

  it('asks about the real listings, every one of them, with the type their segment maps to', () => {
    const byRef = new Map(LISTINGS.map((l) => [l.reference_number, l]));
    for (const lead of leads) {
      const listing = byRef.get(lead.listing_ref);
      expect(listing, lead.listing_ref ?? 'no ref').toBeDefined();
      expect(lead.category).toBe({ offplan: 'offplan', sale: 'secondary', rent: 'rental' }[listing!.segment!]);
      // The enquiry names the listing's place, as a portal enquiry does.
      const place = listing!.sub_community ?? listing!.community!;
      expect(lead.messages[0]!.text).toContain(place);
      // A project named after its area is not repeated ("Creek Bay in Creek Bay").
      for (const m of lead.messages) expect(m.text).not.toMatch(new RegExp(`${place}(,| in) ${place}`));
    }
    expect(new Set(leads.map((l) => l.listing_id))).toEqual(new Set(LISTINGS.map((l) => l.id)));
  });

  it("quotes the listing's own price, rent and payment plan", () => {
    const offplan = leads.find((l) => l.listing_ref === 'PL-S-NT-20260476' && l.messages.length > 1)!;
    expect(offplan.messages[1]!.text).toContain('AED 2,030,000');
    expect(offplan.messages[1]!.text).toContain('10% down');
    const rent = LISTINGS.find((l) => l.segment === 'rent')!;
    const rentLead = leads.find((l) => l.listing_ref === rent.reference_number && l.messages.length > 1)!;
    expect(rentLead.messages[1]!.text).toContain(`AED ${rent.annual_rent!.toLocaleString('en-US')}`);
  });

  it('collects only fields of the lead type, all of the required ones once qualified', () => {
    for (const lead of leads) {
      const fields = SEED_PLAYBOOKS[lead.category as BuiltInCategory].fields;
      for (const key of Object.keys(lead.collected)) expect(fields.map((f) => f.key), key).toContain(key);
      if (lead.status === 'qualified' || lead.status === 'needs_agent') {
        for (const f of fields.filter((f) => f.required)) expect(lead.collected[f.key], `${lead.category} ${f.key}`).toBeTruthy();
        expect(lead.summary).toBeTruthy();
      }
      if (lead.status === 'new') expect(lead.collected).toEqual({});
    }
  });

  it('reads like a conversation: lead first, then turns, oldest first, all in the past 10 days', () => {
    const tenDays = NOW.getTime() - 10 * 86_400_000;
    for (const lead of leads) {
      expect(lead.messages[0]).toMatchObject({ direction: 'in', author: 'lead', created_at: lead.created_at });
      const times = lead.messages.map((m) => Date.parse(m.created_at));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(Math.max(...times)).toBeLessThan(NOW.getTime());
      expect(Date.parse(lead.created_at)).toBeGreaterThan(tenDays);
      const turns = lead.messages.map((m) => m.author);
      turns.forEach((a, i) => expect(a, `${lead.name} message ${i}`).toBe(i % 2 === 0 ? 'lead' : 'ai'));
      if (lead.status === 'new') expect(lead.messages).toHaveLength(1);
      else expect(turns.at(-1)).toBe('ai');
    }
  });

  it('never prints a missing value, and every lead has its own name, phone and id', () => {
    for (const lead of leads) {
      for (const m of lead.messages) expect(m.text).not.toMatch(/null|undefined|NaN|\$\{|  /);
      expect(lead.summary ?? '').not.toMatch(/null|undefined|NaN/);
    }
    expect(new Set(leads.map((l) => l.name)).size).toBe(20);
    expect(new Set(leads.map((l) => l.phone)).size).toBe(20);
    expect(new Set(leads.map((l) => l.external_id)).size).toBe(20);
    expect(leads.every((l) => l.source === 'bayut')).toBe(true);
  });

  it('older chats happen in Dubai daytime, 9:00 to 22:00', () => {
    for (const lead of leads.filter((l) => l.status !== 'new')) {
      for (const m of lead.messages) {
        const h = (new Date(m.created_at).getUTCHours() + 4) % 24;
        expect(h, `${lead.name} ${m.created_at}`).toBeGreaterThanOrEqual(9);
        expect(h, `${lead.name} ${m.created_at}`).toBeLessThan(22);
      }
    }
  });

  it('works from a single listing, and from none at all gives nothing', () => {
    expect(buildDemoLeads(LISTINGS.slice(0, 1), NOW)).toHaveLength(20);
    expect(buildDemoLeads([], NOW)).toEqual([]);
  });
});

describe('buildWorkedLeads (LD-28)', () => {
  const worked = buildWorkedLeads(LISTINGS, NOW);
  const all = [...buildDemoLeads(LISTINGS, NOW), ...worked];

  it('makes 50 leads over the last 8 weeks, most handed to an agent who handles the type', () => {
    expect(worked).toHaveLength(WORKED_LEADS);
    const span = NOW.getTime() - Math.min(...worked.map((l) => Date.parse(l.created_at)));
    expect(span).toBeGreaterThan(50 * 86_400_000);
    expect(span).toBeLessThan(58 * 86_400_000);
    const assigned = worked.filter((l) => l.agent !== null);
    expect(assigned.length).toBeGreaterThan(40);
    for (const l of assigned) expect(DEMO_AGENTS[l.agent!]!.categories, l.name).toContain(l.category);
    // Every agent gets leads, and each ends in more than one way.
    expect(new Set(assigned.map((l) => l.agent))).toEqual(new Set([0, 1, 2, 3, 4]));
    for (const s of ['won', 'lost', 'viewing', 'contacted', 'handed_over'] as const) {
      expect(worked.filter((l) => l.status === s).length, s).toBeGreaterThan(0);
    }
  });

  it('every history starts as new, runs in time order in the past, and ends on the lead\'s status', () => {
    for (const l of all) {
      expect(l.events[0], l.name).toMatchObject({ type: 'created', to_status: 'new', created_at: l.created_at });
      const times = l.events.map((e) => Date.parse(e.created_at));
      expect(times, l.name).toEqual([...times].sort((a, b) => a - b));
      expect(Math.max(...times, ...l.messages.map((m) => Date.parse(m.created_at))), l.name).toBeLessThan(NOW.getTime());
      const steps = l.events.filter((e) => e.type !== 'assigned');
      expect(steps.at(-1)!.to_status, l.name).toBe(l.status);
      // Each step leaves the status the previous one reached.
      steps.slice(1).forEach((e, i) => expect(e.from_status, `${l.name} step ${i + 1}`).toBe(steps[i]!.to_status));
      expect(l.events.some((e) => e.type === 'assigned'), l.name).toBe(l.agent !== null);
    }
  });

  it("agents work in Dubai daytime, and the agent's first message is the contact", () => {
    for (const l of worked) {
      for (const e of l.events.filter((e) => e.actor === 'agent')) {
        const h = (new Date(e.created_at).getUTCHours() + 4) % 24;
        expect(h, `${l.name} ${e.created_at}`).toBeGreaterThanOrEqual(9);
        expect(h, `${l.name} ${e.created_at}`).toBeLessThan(21);
      }
      const contacted = l.events.find((e) => e.to_status === 'contacted');
      const first = l.messages.find((m) => m.by_agent);
      expect(first?.created_at, l.name).toBe(contacted?.created_at);
    }
  });

  it('names, phones and ids are unique across the whole batch, and no demo agent number is a real one', () => {
    expect(new Set(all.map((l) => l.name)).size).toBe(all.length);
    expect(new Set(all.map((l) => l.phone)).size).toBe(all.length);
    expect(new Set(all.map((l) => l.external_id)).size).toBe(all.length);
    expect(DEMO_AGENTS.every((a) => /^\+999\d{9}$/.test(a.whatsapp))).toBe(true);
  });
});

describe('demo lead store', () => {
  let tmp: TmpDb;
  beforeEach(() => {
    tmp = tmpDb();
  });
  afterEach(() => tmp.cleanup());

  it('writes demo leads with their chats; the list order follows the last message', () => {
    const specs = buildDemoLeads(LISTINGS, NOW);
    expect(insertDemoLeads(tmp.db, specs)).toBe(20);
    expect(countDemoLeads(tmp.db)).toBe(20);
    const ids = tmp.db.prepare('SELECT id FROM leads WHERE demo = 1 ORDER BY id').pluck().all() as number[];
    ids.forEach((id, i) => {
      const lead = getLead(tmp.db, id)!;
      const spec = specs[i]!;
      expect(lead).toMatchObject({ demo: true, status: spec.status, category: spec.category, collected: spec.collected, agent_id: null });
      const msgs = listMessages(tmp.db, id);
      expect(msgs.map((m) => m.text)).toEqual(spec.messages.map((m) => m.text));
      expect(lead.updated_at).toBe(spec.messages.at(-1)!.created_at);
      // Never waiting for an opening, whatever restarts.
      expect(lead.opening_sent_at).not.toBeNull();
    });
  });

  it('refuses a second batch while one is there', () => {
    insertDemoLeads(tmp.db, buildDemoLeads(LISTINGS, NOW));
    expect(insertDemoLeads(tmp.db, buildDemoLeads(LISTINGS, new Date(NOW.getTime() + 60_000)))).toBe(0);
    expect(countDemoLeads(tmp.db)).toBe(20);
  });

  it('writes demo agents inactive, without a PIN, and each history with the right agent (LD-28)', () => {
    const specs = [...buildDemoLeads(LISTINGS, NOW), ...buildWorkedLeads(LISTINGS, NOW)];
    expect(insertDemoLeads(tmp.db, specs, DEMO_AGENTS)).toBe(specs.length);
    expect(countDemoAgents(tmp.db)).toBe(5);
    expect(tmp.db.prepare('SELECT DISTINCT active, pin_hash, demo FROM agents').all()).toEqual([{ active: 0, pin_hash: null, demo: 1 }]);
    const agentIds = tmp.db.prepare('SELECT id FROM agents ORDER BY id').pluck().all() as number[];
    const ids = tmp.db.prepare('SELECT id FROM leads WHERE demo = 1 ORDER BY id').pluck().all() as number[];
    ids.forEach((id, i) => {
      const spec = specs[i]!;
      const lead = getLead(tmp.db, id)!;
      const agentId = spec.agent === null ? null : agentIds[spec.agent]!;
      expect(lead, spec.name).toMatchObject({ status: spec.status, agent_id: agentId });
      if (agentId !== null) expect(lead.ai_paused_until, spec.name).toBe('9999-12-31T00:00:00.000Z');
      const events = tmp.db.prepare('SELECT type, to_status, agent_id, created_at FROM lead_events WHERE lead_id = ? ORDER BY id').all(id) as LeadEvent[];
      expect(events.map((e) => [e.type, e.to_status, e.created_at]), spec.name).toEqual(spec.events.map((e) => [e.type, e.to_status, e.created_at]));
      expect(events.filter((e) => e.type === 'assigned').every((e) => e.agent_id === agentId), spec.name).toBe(true);
      const agentMsgs = listMessages(tmp.db, id).filter((m) => m.author === 'agent');
      expect(agentMsgs.every((m) => m.agent_id === agentId), spec.name).toBe(true);
    });
  });

  it("the business number's ignore list holds real agents only: demo numbers are made up", () => {
    tmp.db.prepare(`INSERT INTO agents (first_name, last_name, whatsapp) VALUES ('Real', 'Agent', '+971501234567')`).run();
    insertDemoLeads(tmp.db, buildWorkedLeads(LISTINGS, NOW), DEMO_AGENTS);
    expect([...agentPhones(tmp.db)]).toEqual(['+971501234567']);
  });

  it('removes demo agents with the demo leads, and keeps real agents', () => {
    const real = tmp.db.prepare(`INSERT INTO agents (first_name, last_name, whatsapp) VALUES ('Real', 'Agent', '+971501234567')`).run().lastInsertRowid;
    insertDemoLeads(tmp.db, buildWorkedLeads(LISTINGS, NOW), DEMO_AGENTS);
    expect(removeDemoLeads(tmp.db)).toBe(WORKED_LEADS);
    expect(countDemoAgents(tmp.db)).toBe(0);
    expect(tmp.db.prepare('SELECT id FROM agents').pluck().all()).toEqual([Number(real)]);
  });

  it('removes demo leads with their chats and events, and nothing else', () => {
    const real = seedLead(tmp.db, { status: 'chatting' });
    tmp.db.prepare(`INSERT INTO messages (lead_id, direction, author, text) VALUES (?, 'in', 'lead', 'real')`).run(real.id);
    insertDemoLeads(tmp.db, buildDemoLeads(LISTINGS, NOW));
    expect(removeDemoLeads(tmp.db)).toBe(20);
    expect(countDemoLeads(tmp.db)).toBe(0);
    expect(tmp.db.prepare('SELECT id FROM leads').pluck().all()).toEqual([real.id]);
    expect(listMessages(tmp.db, real.id).map((m) => m.text)).toEqual(['real']);
    const events = tmp.db.prepare('SELECT * FROM lead_events').all() as LeadEvent[];
    expect(events.map((e) => e.lead_id)).toEqual([real.id]);
    expect(removeDemoLeads(tmp.db)).toBe(0);
  });
});
