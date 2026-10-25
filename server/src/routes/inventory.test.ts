import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { InventoryOptions, InventoryPage } from '../contracts.js';
import { authCookie, buildTestApp, captureLogger, fakeTools, seedAgent, type TestApp } from '../../test/helpers.js';

// Fixtures are the real inventory server's answers (test/fixtures/inventory/README.md).
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/inventory/${name}`, import.meta.url), 'utf8'));
const SEARCH_ALL = fixture('search_all.json') as { total: number; items: Record<string, unknown>[] };
const COMMUNITIES = (fixture('summary_community.json') as { result: Record<string, unknown>[] }).result;
const PROPERTY_TYPES = (fixture('summary_property_type.json') as { result: Record<string, unknown>[] }).result;

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

function inventoryTools(answer: (args: Record<string, unknown>) => unknown = () => SEARCH_ALL) {
  return fakeTools({
    inventory__search_listings: { run: (args) => JSON.stringify(answer(args as Record<string, unknown>)) },
    inventory__market_summary: {
      run: (args) => {
        const by = (args as { group_by: string }).group_by;
        // What callJson hands back: the list, already out of {result}.
        return JSON.stringify(by === 'community' ? COMMUNITIES : by === 'property_type' ? PROPERTY_TYPES : [{ key: null, listings: 6 }]);
      },
    },
  });
}

async function signedIn(tools = inventoryTools(), role: 'admin' | 'agent' = 'admin') {
  t = await buildTestApp({ tools });
  const cookie =
    role === 'admin'
      ? authCookie(t.app, t.db, { role: 'admin' })
      : authCookie(t.app, t.db, { role: 'agent', agent_id: seedAgent(t.db).id });
  return { t, cookie, tools };
}

const get = (url: string, cookie?: string) => t!.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

describe('GET /api/inventory', () => {
  it('signed out is 401 and runs no tool', async () => {
    const { tools } = await signedIn();
    expect((await get('/api/inventory')).statusCode).toBe(401);
    expect((await get('/api/inventory/options')).statusCode).toBe(401);
    expect(tools.calls).toEqual([]);
  });

  it('lists the first 50 active listings, trimmed to the fields the page shows', async () => {
    const { cookie, tools } = await signedIn();
    const res = await get('/api/inventory', cookie);
    expect(res.statusCode).toBe(200);
    expect(tools.calls).toEqual([{ name: 'inventory__search_listings', args: { status: 'active', limit: 50, offset: 0 } }]);
    const page = res.json<InventoryPage>();
    expect(page.total).toBe(6);
    expect(page.offset).toBe(0);
    expect(page.items).toHaveLength(6);
    const first = page.items[0]!;
    expect(first).toMatchObject({
      id: SEARCH_ALL.items[0]!.id,
      title: 'High Floor | Creek Tower View | Motivated Seller',
      segment: 'offplan',
      price: 2030000,
      bedrooms: 1,
      community: 'Dubai Creek Harbour',
      developer_name: 'Emaar',
      handover_date: '2030-04-30',
      url: 'https://www.bayut.com/property/details-16658772.html',
    });
    for (const internal of ['cover_media_id', 'agency_id', 'source_listing_id', 'status']) expect(first).not.toHaveProperty(internal);
  });

  it('is open to agents too', async () => {
    const { cookie } = await signedIn(inventoryTools(), 'agent');
    expect((await get('/api/inventory', cookie)).statusCode).toBe(200);
  });

  it('passes every filter through with its real type, and nothing it does not know', async () => {
    const { cookie, tools } = await signedIn();
    const q = new URLSearchParams({
      segment: 'offplan',
      text: 'creek',
      community: 'Dubai Creek Harbour',
      building: 'Creek Gate',
      property_type: 'Apartment',
      bedrooms_min: '1',
      bedrooms_max: '3',
      price_min: '500000',
      price_max: '2500000.5',
      area_min: '600',
      area_max: '1800',
      furnishing: 'unfurnished',
      sale_type: 'resale',
      developer: 'Emaar',
      project: 'Creek Bay',
      handover_to: '2030-12-31',
      completion_min: '20',
      down_payment_max: '15',
      post_handover: 'false',
      sort: 'price_asc',
      offset: '50',
      // not filters the page offers: dropped, never forwarded
      agency_id: '20001',
      status: 'inactive',
      limit: '5000',
    });
    expect((await get(`/api/inventory?${q}`, cookie)).statusCode).toBe(200);
    expect(tools.calls[0]!.args).toEqual({
      segment: 'offplan',
      text: 'creek',
      community: 'Dubai Creek Harbour',
      building: 'Creek Gate',
      property_type: 'Apartment',
      bedrooms_min: 1,
      bedrooms_max: 3,
      price_min: 500000,
      price_max: 2500000.5,
      area_min: 600,
      area_max: 1800,
      furnishing: 'unfurnished',
      sale_type: 'resale',
      developer: 'Emaar',
      project: 'Creek Bay',
      handover_to: '2030-12-31',
      completion_min: 20,
      down_payment_max: 15,
      post_handover: false,
      sort: 'price_asc',
      status: 'active',
      limit: 50,
      offset: 50,
    });
  });

  it('passes the rental filters', async () => {
    const { cookie, tools } = await signedIn();
    const q = new URLSearchParams({ segment: 'rent', rent_frequency: 'monthly', annual_rent_min: '60000', annual_rent_max: '150000', sort: 'annual_rent_asc' });
    expect((await get(`/api/inventory?${q}`, cookie)).statusCode).toBe(200);
    expect(tools.calls[0]!.args).toMatchObject({ segment: 'rent', rent_frequency: 'monthly', annual_rent_min: 60000, annual_rent_max: 150000, sort: 'annual_rent_asc' });
  });

  for (const [query, field] of [
    ['segment=villa', 'segment'],
    ['sort=cheapest', 'sort'],
    ['bedrooms_min=-1', 'bedrooms_min'],
    ['bedrooms_max=two', 'bedrooms_max'],
    ['price_min=1e400', 'price_min'],
    ['price_max=-5', 'price_max'],
    ['area_max=1e3', 'area_max'],
    ['completion_min=120', 'completion_min'],
    ['handover_to=2030-02-31', 'handover_to'],
    ['rent_frequency=hourly', 'rent_frequency'],
    ['sale_type=auction', 'sale_type'],
    ['post_handover=yes', 'post_handover'],
    ['offset=7.5', 'offset'],
    [`text=${'x'.repeat(101)}`, 'text'],
  ] as const) {
    it(`answers 400 for ${field} = ${query.split('=')[1]!.slice(0, 12)}, without calling the server`, async () => {
      const { cookie, tools } = await signedIn();
      const res = await get(`/api/inventory?${query}`, cookie);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_query' });
      expect(res.json<{ message: string }>().message).toContain(field);
      expect(tools.calls).toEqual([]);
    });
  }

  it('empties a listing link that is not http(s)', async () => {
    const bad = { ...SEARCH_ALL, items: [{ ...SEARCH_ALL.items[0]!, url: 'javascript:alert(1)' }] };
    const { cookie } = await signedIn(inventoryTools(() => bad));
    expect((await get('/api/inventory', cookie)).json<InventoryPage>().items[0]!.url).toBeNull();
  });

  it('answers 503 when no inventory server is connected', async () => {
    const { cookie } = await signedIn(fakeTools({ other__search: { run: () => '{}' } }));
    const res = await get('/api/inventory', cookie);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'inventory_unavailable' });
  });

  it('answers 502 with a plain message when the tool fails or answers in another shape', async () => {
    const log = captureLogger();
    t = await buildTestApp({
      log: log.log,
      tools: fakeTools({
        inventory__search_listings: {
          run: (args) => {
            if ((args as { text?: string }).text === 'boom') throw new Error('Error executing tool search_listings: db at 10.0.0.5 down');
            return JSON.stringify({ rows: [] });
          },
        },
      }),
    });
    const cookie = authCookie(t.app, t.db, { role: 'admin' });
    for (const url of ['/api/inventory?text=boom', '/api/inventory']) {
      const res = await get(url, cookie);
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({ error: 'inventory_error' });
      expect(res.body).not.toContain('10.0.0.5');
    }
    // The detail stays in the server log for the admin.
    expect(log.text()).toContain('10.0.0.5');
  });
});

describe('GET /api/inventory/options', () => {
  it('lists the pick-list values with their counts, skipping empty ones, and caches them', async () => {
    const { cookie, tools } = await signedIn();
    const res = await get('/api/inventory/options', cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json<InventoryOptions>();
    expect(body.communities).toEqual(COMMUNITIES.map((r) => ({ value: r.key, listings: r.listings })));
    expect(body.property_types).toEqual([{ value: 'Apartment', listings: 6 }]);
    expect(body.developers).toEqual([]);
    expect(body.furnishings).toEqual([]);
    expect(tools.calls.map((c) => c.args)).toEqual([
      { group_by: 'community' },
      { group_by: 'property_type' },
      { group_by: 'developer' },
      { group_by: 'furnishing' },
    ]);
    expect((await get('/api/inventory/options', cookie)).json()).toEqual(body);
    expect(tools.calls).toHaveLength(4);
  });

  it('answers empty lists when the server has no summary tool, so the page falls back to typing', async () => {
    const { cookie } = await signedIn(fakeTools({ inventory__search_listings: { run: () => JSON.stringify(SEARCH_ALL) } }));
    expect((await get('/api/inventory/options', cookie)).json()).toEqual({ communities: [], property_types: [], developers: [], furnishings: [] });
  });
});
