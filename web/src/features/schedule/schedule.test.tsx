import type { SchedulingRules, SchedulingTemplate } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScheduleView, saveRules } from './index';
import { clockLabel, editRule, heldLabel, ruleProblem, toggleBlock, weekGrid } from './model';

// Fixture data: invented providers and ids. The server's own defaults are tested on the server; this is what the page
// is handed.
const rule = (type: SchedulingRules['types'][number]['type'], over: Partial<SchedulingRules['types'][number]> = {}): SchedulingRules['types'][number] => ({
  type,
  label: type,
  minutes: 60,
  provider: { kind: 'dentist' },
  blocks: ['restorative'],
  production: false,
  self_bookable: false,
  min_notice_minutes: 120,
  note: null,
  ...over,
});
const RULES: SchedulingRules = {
  max_offers: 3,
  step_minutes: 15,
  spread_minutes: 60,
  types: [
    rule('prophy', { label: 'Cleaning', provider: { kind: 'hygienist' }, blocks: ['hygiene'], self_bookable: true }),
    rule('emergency', { label: 'Emergency visit', minutes: 30, blocks: ['emergency_reserve'], min_notice_minutes: 30, note: 'Call the doctor' }),
    rule('crown_prep', { label: 'Crown preparation', minutes: 90, blocks: ['major_production'], production: true }),
  ],
};

const block = (id: string, provider_id: string, date: string, start: string, end: string, kind: SchedulingTemplate['blocks'][number]['kind'], hold_until: string | null = null): SchedulingTemplate['blocks'][number] => ({
  id,
  provider_id,
  operatory_id: provider_id === 'prov_d1' ? 'op_1' : 'op_hyg',
  date,
  start,
  end,
  kind,
  hold_until,
});
const TEMPLATE: SchedulingTemplate = {
  from: '2026-11-09',
  to: '2026-11-15',
  providers: [
    { id: 'prov_d1', name: 'Dr. Vale', kind: 'dentist', title: 'DDS', color: '#000000' },
    { id: 'prov_h1', name: 'Sam Orrin', kind: 'hygienist', title: 'RDH', color: '#ffffff' },
  ],
  blocks: [
    // out of order on purpose
    block('b3', 'prov_d1', '2026-11-10', '11:00', '12:00', 'emergency_reserve', '13:00'),
    block('b1', 'prov_d1', '2026-11-09', '08:00', '10:00', 'major_production'),
    block('b2', 'prov_d1', '2026-11-09', '12:00', '13:00', 'lunch'),
    block('b4', 'prov_h1', '2026-11-09', '07:30', '12:00', 'hygiene'),
    block('b5', 'prov_d1', '2026-11-09', '10:00', '11:00', 'restorative'),
  ],
};

const view = (rules = RULES, template: SchedulingTemplate | null = TEMPLATE, extra: { templateError?: string | null } = {}) =>
  renderToStaticMarkup(
    <ScheduleView rules={rules} template={template} templateError={extra.templateError ?? null} dirty={false} saving={false} error={null} onChange={() => {}} onSave={() => {}} />,
  );

afterEach(() => vi.unstubAllGlobals());

describe('the Schedule page', () => {
  it('shows the week template read-only and saves an edited appointment type', async () => {
    const html = view();

    // The template: a grid per provider, blocks by their names, a hold, and where it is kept. Read only.
    const grid = /<section[^>]*aria-label="Week template"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
    expect(grid).not.toBe('');
    for (const text of ['Dr. Vale', 'Sam Orrin', 'Major production', 'Restorative', 'Emergency reserve', 'Hygiene', 'Lunch', 'Held until 1:00 pm']) {
      expect(grid, text).toContain(text);
    }
    expect(grid).not.toMatch(/<(input|select|textarea|button)/);
    expect(html).toContain('kept in Dentrix');
    // Each block has its kind, for the shading (a colour alone would not tell them apart).
    expect(grid).toContain('data-kind="major_production"');
    expect(grid).toContain('data-kind="emergency_reserve"');

    // The types table: one row per rule, edited in place.
    for (const label of ['Cleaning', 'Emergency visit', 'Crown preparation']) expect(html, label).toContain(label);
    expect(html).toContain('aria-label="Cleaning minutes"');
    expect(html).toMatch(/aria-label="Cleaning minutes"[^>]*value="60"/);
    expect(html).toMatch(/aria-label="Emergency visit minutes"[^>]*value="30"/);
    expect(html).toContain('Call the doctor');
    expect(html).toContain('Save');
    expect(html).not.toContain('Prima');

    // Edit one type and save: the PUT carries the edited minutes and every other rule as it was.
    const edited = editRule(RULES, 'prophy', { minutes: 45 });
    expect(edited.types.find((r) => r.type === 'prophy')?.minutes).toBe(45);
    expect(RULES.types.find((r) => r.type === 'prophy')?.minutes).toBe(60); // the original is not touched
    const sent: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ url, method: String(init.method), body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ rules: edited }), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    const saved = await saveRules(edited);
    expect(saved).toEqual(edited);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: '/api/scheduling/rules', method: 'PUT' });
    const body = sent[0]!.body as { rules: SchedulingRules };
    expect(body.rules.types.find((r) => r.type === 'prophy')?.minutes).toBe(45);
    expect(body.rules.types.filter((r) => r.type !== 'prophy')).toEqual(RULES.types.filter((r) => r.type !== 'prophy'));
  });

  it('offers no Emergency reserve chip on a type, and says how emergencies and other types use the reserve', () => {
    const html = view();
    // The types card comes before the week grid, which does name the block.
    const types = html.slice(0, html.indexOf('aria-label="Week template"'));
    expect(types).toContain('Hygiene');
    expect(types).toContain('Restorative');
    expect(types).not.toContain('Emergency reserve');
    expect(types).toContain('Emergencies are offered today, then on the next open day; on each day the held reserve comes first, then other doctor time. Other types use the reserve only after it is released.');
  });

  it('describes how offers are chosen: preferences, then production time kept for production work, then the earliest', () => {
    const html = view({ ...RULES, max_offers: 2, spread_minutes: 45 });
    expect(html).toContain('at most 2');
    for (const text of ['preferences the patient stated', 'production', 'the earliest', 'one provider on one day', 'at least 45 minutes apart']) expect(html, text).toContain(text);
  });

  it('says so when the template cannot be read, and still lets the rules be edited', () => {
    const html = view(RULES, null, { templateError: 'no pms' });
    expect(html).toContain('no pms');
    expect(html).toContain('aria-label="Cleaning minutes"');
    expect(html).not.toContain('Week template');
  });
});

describe('the schedule model', () => {
  it('writes clock times and holds the way the practice reads them', () => {
    expect(clockLabel('13:00')).toBe('1:00 pm');
    expect(clockLabel('07:30')).toBe('7:30 am');
    expect(clockLabel('12:15')).toBe('12:15 pm');
    expect(clockLabel('00:05')).toBe('12:05 am');
    expect(heldLabel('13:00')).toBe('Held until 1:00 pm');
  });

  it('lays the week out by provider and day, blocks in time order', () => {
    const grid = weekGrid(TEMPLATE);
    expect(grid.days.map((d) => d.date)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
    expect(grid.days[0]?.label).toBe('Mon');
    expect(grid.rows.map((r) => r.provider.id)).toEqual(['prov_d1', 'prov_h1']);
    const monday = grid.rows[0]!.cells[0]!;
    expect(monday.map((b) => b.id)).toEqual(['b1', 'b5', 'b2']);
    expect(grid.rows[0]!.cells[1]!.map((b) => b.id)).toEqual(['b3']);
    expect(grid.rows[1]!.cells[1]).toEqual([]);
  });

  it('edits one rule and leaves the rest', () => {
    const next = editRule(RULES, 'emergency', { self_bookable: true, note: null });
    expect(next.types.find((r) => r.type === 'emergency')).toMatchObject({ self_bookable: true, note: null, minutes: 30 });
    expect(next.types.filter((r) => r.type !== 'emergency')).toEqual(RULES.types.filter((r) => r.type !== 'emergency'));
    expect(next).not.toBe(RULES);
  });
});

describe('the rule checks', () => {
  const base = RULES.types.find((r) => r.type === 'prophy')!;

  it('refuses a notice above the server limit of 30 days, and accepts the limit', () => {
    expect(ruleProblem({ ...base, min_notice_minutes: 43_200 })).toBeNull();
    expect(ruleProblem({ ...base, min_notice_minutes: 43_201 })).not.toBeNull();
    expect(String(ruleProblem({ ...base, min_notice_minutes: 43_201 }))).toMatch(/43,200/);
    expect(ruleProblem({ ...base, min_notice_minutes: 50_000 })).not.toBeNull();
    expect(ruleProblem({ ...base, min_notice_minutes: -1 })).not.toBeNull();
    expect(ruleProblem({ ...base, min_notice_minutes: 0 })).toBeNull();
  });
});

describe('the block chips', () => {
  it('toggle one block and keep the rest, in the order a saved rule reads, including a block with no chip', () => {
    // An emergency rule holds the reserve, which has no chip: picking another block does not drop it.
    expect(toggleBlock(['emergency_reserve'], 'hygiene')).toEqual(['emergency_reserve', 'hygiene']);
    expect(toggleBlock(['emergency_reserve', 'hygiene'], 'hygiene')).toEqual(['emergency_reserve']);
    expect(toggleBlock(['restorative'], 'major_production')).toEqual(['major_production', 'restorative']);
  });
});
