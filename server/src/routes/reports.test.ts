import { afterEach, describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE, type AgentCardData, type AgentReportRow, type ApiError, type ReportOverview } from '../contracts.js';
import { localParts } from '../lib/time.js';
import { ensureSeedPlaybooks } from '../ai/index.js';
import { changeLeadStatus } from '../db/index.js';
import { authCookie, buildTestApp, seedAgent, seedLead, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

const Q = '?from=2020-01-01&to=2099-12-31';
const SMALL = '?from=2026-10-01&to=2026-10-31';

async function setup() {
  t = await buildTestApp();
  ensureSeedPlaybooks(t.db);
  const alice = seedAgent(t.db, { first_name: 'Alice' });
  const bob = seedAgent(t.db, { first_name: 'Bob' });
  // a lead per agent, assigned now (inside any range that includes today)
  const a = seedLead(t.db, { category: 'rental' });
  const b = seedLead(t.db, { category: 'rental' });
  changeLeadStatus(t.db, a.id, 'handed_over', 'system', alice.id);
  changeLeadStatus(t.db, b.id, 'handed_over', 'system', bob.id);
  return {
    t,
    alice,
    bob,
    admin: authCookie(t.app, t.db, { role: 'admin' }),
    aliceCookie: authCookie(t.app, t.db, { role: 'agent', agent_id: alice.id }),
  };
}

// The practice date now: events written by the setup carry the current time.
const today = () => localParts(new Date(), PRACTICE_TIME_ZONE).date;
const RANGE = () => `?from=${today()}&to=${today()}`;

describe('access', () => {
  it('signed out gets 401 everywhere', async () => {
    const { t } = await setup();
    for (const url of ['overview', 'agents', 'agents/1', 'me']) {
      expect((await t.app.inject({ method: 'GET', url: `/api/reports/${url}${RANGE()}` })).statusCode, url).toBe(401);
    }
  });

  it('the admin-only routes answer 403 to an agent', async () => {
    const { t, aliceCookie, alice } = await setup();
    for (const url of ['overview', 'agents', `agents/${alice.id}`]) {
      const res = await t.app.inject({ method: 'GET', url: `/api/reports/${url}${RANGE()}`, headers: { cookie: aliceCookie } });
      expect(res.statusCode, url).toBe(403);
    }
  });

  it('/me is for agents: 403 to the admin', async () => {
    const { t, admin } = await setup();
    const res = await t.app.inject({ method: 'GET', url: `/api/reports/me${RANGE()}`, headers: { cookie: admin } });
    expect(res.statusCode).toBe(403);
  });
});

describe('GET /api/reports/*', () => {
  it('overview and agents answer for the admin', async () => {
    const { t, admin } = await setup();
    const o = await t.app.inject({ method: 'GET', url: `/api/reports/overview${RANGE()}`, headers: { cookie: admin } });
    expect(o.statusCode).toBe(200);
    expect(o.json<ReportOverview>().leads.value).toBe(2);
    const a = await t.app.inject({ method: 'GET', url: `/api/reports/agents${RANGE()}`, headers: { cookie: admin } });
    expect(a.statusCode).toBe(200);
    expect(a.json<AgentReportRow[]>().map((r) => r.assigned)).toEqual([1, 1]);
  });

  it('applies category and source filters from the query', async () => {
    const { t, admin } = await setup();
    const res = await t.app.inject({ method: 'GET', url: `/api/reports/overview${RANGE()}&category=offplan`, headers: { cookie: admin } });
    expect(res.json<ReportOverview>().leads.value).toBe(0);
    const bayut = await t.app.inject({ method: 'GET', url: `/api/reports/overview${RANGE()}&source=bayut`, headers: { cookie: admin } });
    expect(bayut.json<ReportOverview>().leads.value).toBe(0);
  });

  it('agents/:id returns that agent card to the admin, 404 for an unknown or malformed id', async () => {
    const { t, admin, bob } = await setup();
    const res = await t.app.inject({ method: 'GET', url: `/api/reports/agents/${bob.id}${RANGE()}`, headers: { cookie: admin } });
    expect(res.statusCode).toBe(200);
    expect(res.json<AgentCardData>()).toMatchObject({ agent_id: bob.id, name: 'Bob Test', assigned: 1 });
    for (const id of ['9999', 'abc']) {
      const miss = await t.app.inject({ method: 'GET', url: `/api/reports/agents/${id}${RANGE()}`, headers: { cookie: admin } });
      expect(miss.statusCode, id).toBe(404);
    }
  });

  it('/me returns only the signed-in agent card, whatever id the query names', async () => {
    const { t, aliceCookie, alice, bob } = await setup();
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/reports/me${RANGE()}&id=${bob.id}&agent_id=${bob.id}`,
      headers: { cookie: aliceCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<AgentCardData>().agent_id).toBe(alice.id);
    expect(res.json<AgentCardData>().name).toContain('Alice');
  });
});

describe('query validation', () => {
  const bad: [string, string][] = [
    ['missing from and to', ''],
    ['missing to', `?from=${today()}`],
    ['not a date', '?from=yesterday&to=today'],
    ['impossible date', '?from=2026-02-30&to=2026-03-02'],
    ['from after to', '?from=2026-10-10&to=2026-10-09'],
    ['367 days', '?from=2026-01-01&to=2027-01-02'],
    ['unknown category', `${SMALL}&category=commercial`],
    ['unknown source', `${SMALL}&source=dubizzle`],
  ];
  for (const [name, qs] of bad) {
    it(`400 invalid_query: ${name}`, async () => {
      const { t, admin } = await setup();
      for (const url of ['overview', 'agents', 'agents/1']) {
        const res = await t.app.inject({ method: 'GET', url: `/api/reports/${url}${qs}`, headers: { cookie: admin } });
        expect(res.statusCode, url).toBe(400);
        expect(res.json<ApiError>().error).toBe('invalid_query');
      }
    });
  }

  it('accepts exactly 366 days', async () => {
    const { t, admin } = await setup();
    const res = await t.app.inject({ method: 'GET', url: '/api/reports/overview?from=2026-01-01&to=2027-01-01', headers: { cookie: admin } });
    expect(res.statusCode).toBe(200);
    expect(res.json<ReportOverview>().per_day).toHaveLength(366);
  });

  it('rejects a 100-year range', async () => {
    const { t, admin } = await setup();
    const res = await t.app.inject({ method: 'GET', url: `/api/reports/overview${Q}`, headers: { cookie: admin } });
    expect(res.statusCode).toBe(400);
  });
});
