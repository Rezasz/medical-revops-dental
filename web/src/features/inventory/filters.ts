import {
  INVENTORY_SEGMENTS,
  INVENTORY_SORTS,
  RENT_FREQUENCIES,
  SALE_TYPES,
  type InventoryQuery,
  type InventorySegment,
  type InventorySort,
} from '@contracts';

type Key = keyof Omit<InventoryQuery, 'offset'>;
type Rule = readonly string[] | 'number' | 'date' | 'text';

// URL keys are the API's own, in a fixed order so the same filters always give the same link.
const RULES: Record<Key, Rule> = {
  segment: INVENTORY_SEGMENTS,
  text: 'text',
  community: 'text',
  building: 'text',
  property_type: 'text',
  bedrooms_min: 'number',
  bedrooms_max: 'number',
  price_min: 'number',
  price_max: 'number',
  area_min: 'number',
  area_max: 'number',
  furnishing: 'text',
  rent_frequency: RENT_FREQUENCIES,
  annual_rent_min: 'number',
  annual_rent_max: 'number',
  sale_type: SALE_TYPES,
  developer: 'text',
  project: 'text',
  handover_to: 'date',
  completion_min: 'number',
  down_payment_max: 'number',
  post_handover: ['true', 'false'],
  sort: INVENTORY_SORTS,
};
const KEYS = Object.keys(RULES) as Key[];

const RENT_ONLY: Key[] = ['rent_frequency', 'annual_rent_min', 'annual_rent_max'];
const OFFPLAN_ONLY: Key[] = ['sale_type', 'developer', 'project', 'handover_to', 'completion_min', 'down_payment_max', 'post_handover'];
/** Under "More filters"; the rest sit in the first rows. */
const EXTRA: Key[] = ['building', 'furnishing', 'area_min', 'area_max', 'rent_frequency', ...OFFPLAN_ONLY];

function valid(rule: Rule, v: string): boolean {
  if (rule === 'text') return v.length <= 100;
  // Same shape the server accepts, so a stale or hand-edited link never turns into a 400.
  if (rule === 'number') return /^\d{1,12}(\.\d{1,4})?$/.test(v);
  if (rule === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(v);
  return rule.includes(v);
}

/** Filters from the URL; unknown keys and bad values are dropped. */
export function queryFromSearch(search: URLSearchParams): InventoryQuery {
  const q: Record<string, string> = {};
  for (const key of KEYS) {
    const v = search.get(key)?.trim();
    if (v && valid(RULES[key], v)) q[key] = v;
  }
  return q as InventoryQuery;
}

/** "?…" for the URL, "" when nothing is set. */
export function searchFromQuery(q: InventoryQuery): string {
  const entries = KEYS.flatMap((k) => {
    const v = q[k]?.trim();
    return v ? [[k, v]] : [];
  });
  const s = new URLSearchParams(entries).toString();
  return s ? `?${s}` : '';
}

const SORTS: Record<InventorySegment | '', readonly InventorySort[]> = {
  // Sale prices and rents are not comparable, so All has no price sort.
  '': ['newest', 'area_desc'],
  sale: ['newest', 'price_asc', 'price_desc', 'area_desc'],
  rent: ['newest', 'annual_rent_asc', 'annual_rent_desc', 'area_desc'],
  offplan: ['newest', 'price_asc', 'price_desc', 'area_desc', 'handover_asc', 'handover_desc', 'completion_desc'],
};

export function sortsFor(segment: InventorySegment | '' | undefined): readonly InventorySort[] {
  return SORTS[segment ?? ''];
}

/** Changes segment, dropping the filters the new one does not show (rents filter on the yearly rent). */
export function withSegment(q: InventoryQuery, segment: InventorySegment | ''): InventoryQuery {
  const drop = new Set<Key>([
    ...(segment === 'rent' ? (['price_min', 'price_max'] as Key[]) : RENT_ONLY),
    ...(segment === 'offplan' ? [] : OFFPLAN_ONLY),
  ]);
  const next: InventoryQuery = {};
  for (const key of KEYS) if (q[key] && !drop.has(key)) (next as Record<string, string>)[key] = q[key]!;
  if (segment) next.segment = segment;
  else delete next.segment;
  if (next.sort && !sortsFor(segment).includes(next.sort)) delete next.sort;
  return next;
}

export const BEDS = ['', 'studio', '1', '2', '3', '4', '5+'] as const;
export type Beds = (typeof BEDS)[number];

export function bedsOf(q: InventoryQuery): Beds {
  const { bedrooms_min: min, bedrooms_max: max } = q;
  if (min === '5' && !max) return '5+';
  if (min === undefined || min !== max) return '';
  if (min === '0') return 'studio';
  return (BEDS as readonly string[]).includes(min) ? (min as Beds) : '';
}

export function withBeds(q: InventoryQuery, beds: Beds): InventoryQuery {
  const { bedrooms_min: _min, bedrooms_max: _max, ...rest } = q;
  if (beds === '') return rest;
  if (beds === '5+') return { ...rest, bedrooms_min: '5' };
  const n = beds === 'studio' ? '0' : beds;
  return { ...rest, bedrooms_min: n, bedrooms_max: n };
}

/** How many "More filters" are set, for the button's count. */
export function extraCount(q: InventoryQuery): number {
  return EXTRA.filter((k) => q[k]).length;
}
