import { describe, expect, it } from 'vitest';
import { KPIS } from './registry.js';

const GROUPS = ['front_desk', 'patients', 'operations', 'money', 'growth'];
const WINDOWS = ['range', 'last_30', 'month', 'now', 'next_5_days', 'latest_report'];

// The plan table's order: the 25 KPIs of the five groups.
const ALL = [
  'containment',
  'transfer_rate',
  'assistant_reply',
  'person_reply',
  'new_patient_conversion',
  'emergency_conversion',
  'recall_population',
  'recall_conversion',
  'unscheduled_treatment',
  'treatment_conversion',
  'eligibility_automation',
  'prior_auth_turnaround',
  'fill_rate',
  'no_show_rate',
  'cancellation_rate',
  'chair_hours',
  'open_chair_time',
  'ar_over',
  'cost_per_booked',
  'rating',
  'review_reply_time',
  'review_requests',
  'website_conversion',
  'content_per_week',
  'visibility',
];

// Spec §6.11's roadmap KPIs (spec L472-476), in its words and order, each with the keys that show it.
const SPEC_ITEMS: readonly (readonly [item: string, keys: readonly string[]])[] = [
  ['containment', ['containment']],
  ['transfer rate', ['transfer_rate']],
  ['response time', ['assistant_reply', 'person_reply']],
  ['new-patient conversion', ['new_patient_conversion']],
  ['emergency conversion', ['emergency_conversion']],
  ['recall population', ['recall_population']],
  ['recall conversion', ['recall_conversion']],
  ['unscheduled treatment', ['unscheduled_treatment']],
  ['treatment conversion', ['treatment_conversion']],
  // its chart reads the same funnel as the conversion
  ['the treatment acceptance funnel with reasons', ['treatment_conversion']],
  ['AR over 30/60/90', ['ar_over']],
  ['eligibility automation rate', ['eligibility_automation']],
  ['prior-auth turnaround', ['prior_auth_turnaround']],
  ['cancellation fill rate', ['fill_rate']],
  ['no-show rate', ['no_show_rate']],
  ['cancellation rate', ['cancellation_rate']],
  ['doctor production hours vs hygiene hours', ['chair_hours']],
  ['open chair time', ['open_chair_time']],
  ['cost per booked patient, rating and reply time', ['cost_per_booked', 'rating', 'review_reply_time']],
];

describe('the KPI registry', () => {
  it('keys are unique, and each has a group, words, a window and a source', () => {
    const keys = KPIS.map((k) => k.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(ALL);
    for (const k of KPIS) {
      expect(k.key, k.key).toMatch(/^[a-z]+(_[a-z0-9]+)*$/);
      expect(GROUPS, k.key).toContain(k.group);
      expect(WINDOWS, k.key).toContain(k.window);
      expect([null, 'higher', 'lower'], k.key).toContain(k.better);
      // words: a label, a sentence on how it is counted, and where it comes from
      expect(k.label.length, `${k.key} label`).toBeGreaterThan(3);
      expect(k.how, `${k.key} how`).toMatch(/^[A-Z].{30,}\.$/);
      expect(k.source.length, `${k.key} source`).toBeGreaterThan(3);
      expect(k.noun === null || /^[a-z]+$/.test(k.noun), `${k.key} noun`).toBe(true);
      expect(typeof k.compute, k.key).toBe('function');
    }
    // a figure read from a mock says so, and one read from our own tables says whose they are
    const source = (key: string): string | undefined => KPIS.find((k) => k.key === key)?.source;
    for (const key of ['recall_population', 'open_chair_time', 'no_show_rate', 'cancellation_rate', 'chair_hours']) expect(source(key), key).toBe('Mock Dentrix');
    expect(source('cost_per_booked')).toBe('Mock ads');
    expect([source('rating'), source('review_reply_time')]).toEqual(['Mock reviews', 'Mock reviews']);
    expect(source('visibility')).toBe('Mock visibility');
    expect([source('eligibility_automation'), source('prior_auth_turnaround'), source('fill_rate'), source('website_conversion'), source('content_per_week')]).toEqual([
      'Insurance checks',
      'Prior authorizations',
      'Waitlist',
      'Website',
      'Content',
    ]);
    // the groups are in the order a practice manager reads them
    const order = KPIS.map((k) => GROUPS.indexOf(k.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("every KPI in §6.11's list maps to a key", () => {
    // the spec's list has 19 items; each is named in a card or a chart through a key the registry holds
    expect(SPEC_ITEMS).toHaveLength(19);
    const keys = KPIS.map((k) => k.key);
    for (const [item, shown] of SPEC_ITEMS) {
      expect(shown.length, item).toBeGreaterThan(0);
      for (const key of shown) expect(keys, `${item}: ${key}`).toContain(key);
    }
    // and the only keys outside the list are the growth KPIs the plan adds beside it
    const listed = new Set(SPEC_ITEMS.flatMap(([, shown]) => shown));
    expect(keys.filter((k) => !listed.has(k))).toEqual(['review_requests', 'website_conversion', 'content_per_week', 'visibility']);
  });
});
