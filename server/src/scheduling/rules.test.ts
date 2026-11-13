import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { SchedulingRules } from '../contracts.js';
import { AppointmentType } from '../integrations/contracts/pms.js';
import { DEFAULT_SCHEDULING_RULES, getSchedulingRules, saveSchedulingRules, schedulingRulesSchema } from './rules.js';

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

const stored = () => t.db.prepare("SELECT value FROM settings WHERE key = 'scheduling_rules'").pluck().get() as string | undefined;
const valid = (): SchedulingRules => structuredClone(DEFAULT_SCHEDULING_RULES);
const withRule = (patch: Record<string, unknown>, type = 'prophy'): SchedulingRules => {
  const rules = valid();
  rules.types = rules.types.map((r) => (r.type === type ? ({ ...r, ...patch } as typeof r) : r));
  return rules;
};

describe('scheduling rules', () => {
  it('every appointment type has exactly one rule', () => {
    const types = DEFAULT_SCHEDULING_RULES.types.map((r) => r.type);
    expect([...types].sort()).toEqual([...AppointmentType.options].sort());
    expect(new Set(types).size).toBe(types.length);
    expect(DEFAULT_SCHEDULING_RULES).toMatchObject({ max_offers: 3, step_minutes: 15, spread_minutes: 60 });
    // The values of the Dentrix dataset (FD-8), spot-checked.
    const rule = (type: string) => DEFAULT_SCHEDULING_RULES.types.find((r) => r.type === type)!;
    expect(rule('prophy')).toMatchObject({ label: 'Cleaning', minutes: 60, provider: { kind: 'hygienist' }, blocks: ['hygiene'], production: false, self_bookable: true });
    expect(rule('emergency')).toMatchObject({ label: 'Emergency visit', minutes: 30, provider: { kind: 'dentist' }, blocks: ['emergency_reserve'], min_notice_minutes: 30 });
    expect(rule('crown_prep')).toMatchObject({ label: 'Crown preparation', minutes: 90, blocks: ['major_production'], production: true, self_bookable: false });
    expect(rule('crown_seat')).toMatchObject({ minutes: 30, blocks: ['restorative', 'major_production'], production: false });
    expect(rule('filling')).toMatchObject({ minutes: 60, blocks: ['restorative'] });
    expect(DEFAULT_SCHEDULING_RULES.types.filter((r) => r.self_bookable).map((r) => r.type).sort()).toEqual(['consult', 'new_patient_exam', 'prophy']);
    for (const r of DEFAULT_SCHEDULING_RULES.types) {
      expect(r.minutes % 15, r.type).toBe(0);
      expect(r.blocks.length, r.type).toBeGreaterThan(0);
      expect(r.blocks as string[], r.type).not.toContain('lunch');
      expect(r.min_notice_minutes, r.type).toBe(r.type === 'emergency' ? 30 : 120);
    }
    // Unset: the defaults. Saved: what was saved.
    expect(getSchedulingRules(t.db)).toEqual(DEFAULT_SCHEDULING_RULES);
    const changed = withRule({ minutes: 75, note: 'Allow extra time' });
    saveSchedulingRules(t.db, changed);
    expect(getSchedulingRules(t.db)).toEqual(changed);
  });

  it('invalid rules are refused and nothing is saved', () => {
    const missing = valid();
    missing.types = missing.types.filter((r) => r.type !== 'consult');
    const duplicate = valid();
    duplicate.types = [...duplicate.types, duplicate.types[0]!];
    const bad: [string, SchedulingRules][] = [
      ['minutes 0', withRule({ minutes: 0 })],
      ['minutes 250', withRule({ minutes: 250 })],
      ['minutes 20', withRule({ minutes: 20 })],
      ['no blocks', withRule({ blocks: [] })],
      ['lunch in blocks', withRule({ blocks: ['hygiene', 'lunch'] })],
      ['a duplicate block', withRule({ blocks: ['hygiene', 'hygiene'] })],
      ['a missing type', missing],
      ['a duplicate type', duplicate],
      ['negative notice', withRule({ min_notice_minutes: -1 })],
      ['an empty label', withRule({ label: '  ' })],
      ['a provider that is neither a role nor an id', withRule({ provider: { kind: 'surgeon' } })],
      ['an unknown field', withRule({ colour: 'blue' })],
      ['no offers', { ...valid(), max_offers: 0 }],
      ['a step that is not 15', { ...valid(), step_minutes: 30 as 15 }],
      ['a negative spread', { ...valid(), spread_minutes: -5 }],
    ];
    for (const [name, rules] of bad) {
      expect(() => saveSchedulingRules(t.db, rules), name).toThrow();
      expect(stored(), name).toBeUndefined();
    }
    // A bad save over a good one leaves the good one.
    const good = withRule({ minutes: 45 });
    saveSchedulingRules(t.db, good);
    expect(() => saveSchedulingRules(t.db, withRule({ minutes: 250 }))).toThrow();
    expect(getSchedulingRules(t.db)).toEqual(good);
  });

  it('an invalid stored value falls back to the defaults, and callers get a copy', () => {
    const warnings: unknown[][] = [];
    const log = { warn: (...args: unknown[]) => void warnings.push(args) };
    const store = (value: string) => t.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run('scheduling_rules', value);
    for (const value of ['{not json', '{"types":[]}', JSON.stringify({ ...valid(), max_offers: 99 })]) {
      store(value);
      expect(getSchedulingRules(t.db, log), value).toEqual(DEFAULT_SCHEDULING_RULES);
    }
    // The warning names the error class only: never the stored text.
    expect(warnings.length).toBe(3);
    expect(JSON.stringify(warnings)).not.toContain('not json');
    expect(JSON.stringify(warnings)).toContain('"err"');

    // A copy: changing what a caller got changes neither the default nor a later read.
    const first = getSchedulingRules(t.db, log);
    first.types[0]!.minutes = 15;
    first.types.pop();
    first.max_offers = 1;
    expect(getSchedulingRules(t.db, log)).toEqual(DEFAULT_SCHEDULING_RULES);
    expect(DEFAULT_SCHEDULING_RULES.types).toHaveLength(AppointmentType.options.length);
    expect(DEFAULT_SCHEDULING_RULES.types[0]!.minutes).toBe(60);
    // A saved value is a copy as well: changing the object that was saved changes nothing stored.
    const mine = valid();
    saveSchedulingRules(t.db, mine);
    mine.types[0]!.minutes = 15;
    expect(getSchedulingRules(t.db)).toEqual(DEFAULT_SCHEDULING_RULES);
  });
  it('self_bookable is refused on a type that needs a treatment plan', () => {
    // FD-69 (D7): only cleaning, new-patient exam, emergency and consult may be booked online.
    const planFirst = ['perio_maint', 'crown_prep', 'crown_seat', 'implant_crown', 'bridge', 'denture', 'filling', 'root_canal', 'extraction'];
    for (const type of planFirst) {
      expect(() => saveSchedulingRules(t.db, withRule({ self_bookable: true }, type)), type).toThrow();
      expect(schedulingRulesSchema.safeParse(withRule({ self_bookable: true }, type)).success, type).toBe(false);
      expect(stored(), type).toBeUndefined();
    }
    // The four bookable types may be switched either way, emergency included.
    for (const type of ['prophy', 'new_patient_exam', 'emergency', 'consult']) {
      for (const on of [true, false]) {
        const rules = withRule({ self_bookable: on }, type);
        saveSchedulingRules(t.db, rules);
        expect(getSchedulingRules(t.db).types.find((r) => r.type === type)?.self_bookable, `${type} ${on}`).toBe(on);
      }
    }

    // A value stored before the rule (or by hand) keeps the rest of the rules, and reads false on those types only.
    const warnings: unknown[][] = [];
    const log = { warn: (...args: unknown[]) => void warnings.push(args) };
    const old = withRule({ minutes: 45 });
    old.types = old.types.map((r) => (r.type === 'filling' || r.type === 'root_canal' ? { ...r, self_bookable: true } : r));
    t.db.prepare("UPDATE settings SET value = ? WHERE key = 'scheduling_rules'").run(JSON.stringify(old));
    const read = getSchedulingRules(t.db, log);
    expect(read.types.find((r) => r.type === 'filling')?.self_bookable).toBe(false);
    expect(read.types.find((r) => r.type === 'root_canal')?.self_bookable).toBe(false);
    expect(read.types.find((r) => r.type === 'prophy')).toMatchObject({ minutes: 45, self_bookable: true });
    expect(read.types.filter((r) => r.self_bookable).map((r) => r.type).sort()).toEqual(['consult', 'new_patient_exam', 'prophy']);
    expect(warnings).toEqual([]);
  });
});
