import { afterEach, describe, expect, it } from 'vitest';
import { CATEGORIES } from '../contracts.js';
import { getPlaybook, listPlaybooks } from '../db/index.js';
import { placeholders } from '../lib/template.js';
import { seedPlaybook, tmpDb, type TmpDb } from '../../test/helpers.js';
import { SEED_PLAYBOOKS, ensureSeedPlaybooks, savePlaybook } from './playbooks.js';

let t: TmpDb | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
});

describe('ensureSeedPlaybooks', () => {
  it('inserts the three categories on an empty db', () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    expect(listPlaybooks(t.db).map((p) => p.category)).toEqual([...CATEGORIES].sort());
  });

  it('never overwrites an admin edit and only fills missing categories', () => {
    t = tmpDb();
    seedPlaybook(t.db, 'rental', { system_prompt: 'ADMIN EDIT' });
    ensureSeedPlaybooks(t.db);
    ensureSeedPlaybooks(t.db);
    expect(getPlaybook(t.db, 'rental')!.system_prompt).toBe('ADMIN EDIT');
    expect(getPlaybook(t.db, 'offplan')!.system_prompt).toBe(SEED_PLAYBOOKS.offplan.system_prompt);
    expect(listPlaybooks(t.db)).toHaveLength(3);
  });
});

describe('seed content', () => {
  const required = (c: keyof typeof SEED_PLAYBOOKS) => SEED_PLAYBOOKS[c].fields.filter((f) => f.required).map((f) => f.key);
  const optional = (c: keyof typeof SEED_PLAYBOOKS) => SEED_PLAYBOOKS[c].fields.filter((f) => !f.required).map((f) => f.key);

  it('has the spec fields per category', () => {
    expect(required('offplan')).toEqual(['area_or_project', 'budget_aed', 'bedrooms', 'purpose', 'name']);
    expect(optional('offplan')).toEqual(['payment_plan', 'timeline']);
    expect(required('secondary')).toEqual(['area_or_community', 'property_type', 'bedrooms', 'budget_aed', 'cash_or_mortgage', 'name']);
    expect(optional('secondary')).toEqual(['mortgage_pre_approved', 'move_in_timeline']);
    expect(required('rental')).toEqual(['area', 'bedrooms', 'yearly_budget_aed', 'move_in_date', 'name']);
    expect(optional('rental')).toEqual(['property_type', 'cheques', 'occupants']);
  });

  it('uses the documented placeholders in every template', () => {
    for (const c of CATEGORIES) {
      const p = SEED_PLAYBOOKS[c];
      expect(placeholders(p.opening_message).sort()).toEqual(['lead_name', 'listing_ref']);
      expect(placeholders(p.handover_message_to_lead)).toContain('agent_first_name');
      expect(placeholders(p.agent_message_template).sort()).toEqual([
        'app_link',
        'category',
        'lead_name',
        'lead_phone',
        'listing_ref',
        'source',
        'summary',
        'wa_link',
      ]);
      for (const f of p.fields) expect(f.key).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });
});

describe('savePlaybook', () => {
  it('inserts or replaces a playbook and returns it', () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    const saved = savePlaybook(t.db, 'offplan', { ...SEED_PLAYBOOKS.offplan, system_prompt: 'edited' });
    expect(saved.system_prompt).toBe('edited');
    expect(getPlaybook(t.db, 'offplan')!.system_prompt).toBe('edited');
    expect(saved.fields).toEqual(SEED_PLAYBOOKS.offplan.fields);
  });
});
