import { afterEach, describe, expect, it } from 'vitest';
import { BUILT_IN_CATEGORIES, MAX_LEAD_TYPES } from '../contracts.js';
import { getPlaybook, listPlaybooks } from '../db/index.js';
import { placeholders } from '../lib/template.js';
import { seedPlaybook, tmpDb, type TmpDb } from '../../test/helpers.js';
import { SEED_PLAYBOOKS, createPlaybook, ensureSeedPlaybooks, keyFromLabel, savePlaybook } from './playbooks.js';

let t: TmpDb | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
});

describe('ensureSeedPlaybooks', () => {
  it('inserts the three categories on an empty db', () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    expect(listPlaybooks(t.db).map((p) => p.category)).toEqual([...BUILT_IN_CATEGORIES]);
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
    for (const c of BUILT_IN_CATEGORIES) {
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
    expect(saved!.system_prompt).toBe('edited');
    expect(getPlaybook(t.db, 'offplan')!.system_prompt).toBe('edited');
    expect(saved!.fields).toEqual(SEED_PLAYBOOKS.offplan.fields);
  });

  it('renames a type, and a built-in type stays active even when asked to retire', () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    const saved = savePlaybook(t.db, 'rental', { ...SEED_PLAYBOOKS.rental, label: 'Long-term rental', active: false });
    expect(saved).toMatchObject({ category: 'rental', label: 'Long-term rental', active: true, built_in: true });
  });

  it('retires a type the admin added, and does nothing for a type that does not exist', () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    const made = createPlaybook(t.db, { label: 'Commercial', when_to_use: 'Offices and shops.' });
    if (!made.ok) throw new Error(made.error);
    expect(savePlaybook(t.db, 'commercial', { ...made.playbook, active: false })!.active).toBe(false);
    expect(savePlaybook(t.db, 'nothing_here', SEED_PLAYBOOKS.offplan)).toBeNull();
    expect(getPlaybook(t.db, 'nothing_here')).toBeNull();
  });
});

describe('keyFromLabel', () => {
  it('makes a key from the name, and a new one when it is taken', () => {
    const none = new Set<string>();
    expect(keyFromLabel('Holiday homes', none)).toBe('holiday_homes');
    expect(keyFromLabel('  Commercial / Retail!! ', none)).toBe('commercial_retail');
    expect(keyFromLabel('Café', none)).toBe('cafe');
    expect(keyFromLabel('2nd homes', none)).toBe('type_2nd_homes');
    expect(keyFromLabel('بيوت', none)).toBe('type');
    expect(keyFromLabel('x'.repeat(50), none)).toHaveLength(26);
    expect(keyFromLabel('Commercial', new Set(['commercial', 'commercial_2']))).toBe('commercial_3');
    for (const k of ['holiday_homes', 'type_2nd_homes', 'type', 'commercial_3']) expect(k).toMatch(/^[a-z][a-z0-9_]{1,29}$/);
  });
});

describe('createPlaybook', () => {
  it('adds an active, not built-in type at the end with a starter playbook', () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    const made = createPlaybook(t.db, { label: 'Holiday homes', when_to_use: 'Short stays for visitors.' });
    expect(made.ok && made.playbook).toMatchObject({
      category: 'holiday_homes',
      label: 'Holiday homes',
      when_to_use: 'Short stays for visitors.',
      active: true,
      built_in: false,
      sort_order: 4,
    });
    expect(made.ok && made.playbook.fields.filter((f) => f.required).map((f) => f.key)).toEqual(['requirement', 'area', 'budget_aed', 'name']);
    expect(made.ok && made.playbook.system_prompt).toMatch(/^You help Dubai property leads of the type "Holiday homes": Short stays for visitors\.\n/);
    expect(listPlaybooks(t.db).map((p) => p.category)).toEqual(['offplan', 'secondary', 'rental', 'holiday_homes']);
  });

  it('refuses a name already used, whatever its case', () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    expect(createPlaybook(t.db, { label: 'rental', when_to_use: 'x' })).toEqual({ ok: false, error: 'name_taken' });
  });

  it(`stops at ${MAX_LEAD_TYPES} types`, () => {
    t = tmpDb();
    ensureSeedPlaybooks(t.db);
    for (let i = 4; i <= MAX_LEAD_TYPES; i++) expect(createPlaybook(t.db, { label: `Type ${i}`, when_to_use: 'x' }).ok).toBe(true);
    expect(createPlaybook(t.db, { label: 'One more', when_to_use: 'x' })).toEqual({ ok: false, error: 'too_many_types' });
    expect(listPlaybooks(t.db)).toHaveLength(MAX_LEAD_TYPES);
  });
});
