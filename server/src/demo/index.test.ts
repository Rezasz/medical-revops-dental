import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BuiltInCategory, InventoryListing, LeadEvent } from '../contracts.js';
import { SEED_PLAYBOOKS } from '../ai/index.js';
import { getLead, listMessages } from '../db/index.js';
import { searchAnswer } from '../routes/inventory.js';
import { seedLead, tmpDb, type TmpDb } from '../../test/helpers.js';
import { buildDemoLeads, countDemoLeads, insertDemoLeads, removeDemoLeads } from './index.js';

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
