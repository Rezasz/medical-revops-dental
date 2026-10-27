import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, AgentReportRow, LeadListItem, ReportOverview } from '../contracts.js';
import { WORKED_LEADS } from '../demo/index.js';
import { authCookie, buildTestApp, captureLogger, fakeTools, seedAgent, seedLead, type TestApp } from '../../test/helpers.js';

// The real inventory server's search answer (test/fixtures/inventory/README.md).
const SEARCH_ALL = JSON.parse(readFileSync(new URL('../../test/fixtures/inventory/search_all.json', import.meta.url), 'utf8')) as {
  items: Record<string, unknown>[];
};

const FULL = { count: 20 + WORKED_LEADS, agents: 5 };

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

function inventory(run: (args: unknown) => string = () => JSON.stringify(SEARCH_ALL)) {
  return fakeTools({ inventory__search_listings: { run } });
}

async function setup(tools = inventory(), log?: ReturnType<typeof captureLogger>['log']) {
  t = await buildTestApp({ tools, ...(log ? { log } : {}) });
  const admin = authCookie(t.app, t.db, { role: 'admin' });
  const agent = authCookie(t.app, t.db, { role: 'agent', agent_id: seedAgent(t.db).id });
  return { t, admin, agent, tools };
}

const call = (method: 'GET' | 'POST' | 'DELETE', cookie?: string) =>
  t!.app.inject({ method, url: '/api/demo-leads', headers: cookie ? { cookie } : {} });

describe('/api/demo-leads', () => {
  it('is for the admin only: 401 signed out, 403 for an agent, and no tool runs', async () => {
    const { agent, tools } = await setup();
    for (const m of ['GET', 'POST', 'DELETE'] as const) {
      expect((await call(m)).statusCode, m).toBe(401);
      expect((await call(m, agent)).statusCode, m).toBe(403);
    }
    expect(tools.calls).toEqual([]);
    expect(t!.db.prepare('SELECT COUNT(*) FROM leads').pluck().get()).toBe(0);
  });

  it('adds 20 recent leads, 50 worked leads and 5 demo agents, sending, syncing and notifying nothing', async () => {
    const { admin, tools } = await setup();
    expect((await call('GET', admin)).json()).toEqual({ count: 0, agents: 0 });
    const res = await call('POST', admin);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(FULL);
    expect(tools.calls).toEqual([{ name: 'inventory__search_listings', args: { status: 'active', limit: 50, sort: 'newest' } }]);
    expect(t!.deps.waSender.sent).toEqual([]);
    expect(t!.deps.bitrix.calls).toEqual([]);
    expect(t!.deps.notifier.sent).toEqual([]);
    expect((await call('GET', admin)).json()).toEqual(FULL);
    const list = (await t!.app.inject({ url: '/api/leads', headers: { cookie: admin } })).json<LeadListItem[]>();
    expect(list).toHaveLength(FULL.count);
    expect(list.every((l) => l.demo)).toBe(true);
    // Every assigned lead belongs to a demo agent.
    const demoAgents = new Set(t!.db.prepare('SELECT id FROM agents WHERE demo = 1').pluck().all() as number[]);
    expect(list.filter((l) => l.agent_id !== null).every((l) => demoAgents.has(l.agent_id!))).toBe(true);
    expect(list.filter((l) => l.agent_id !== null).length).toBeGreaterThan(30);
  });

  it('refuses a second batch with 409, even when two requests race', async () => {
    const { admin } = await setup();
    const [a, b] = await Promise.all([call('POST', admin), call('POST', admin)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.statusCode === 409)!.json()).toMatchObject({ error: 'demo_exists' });
    expect((await call('GET', admin)).json()).toEqual(FULL);
    expect((await call('POST', admin)).statusCode).toBe(409);
  });

  it('removes every demo lead and demo agent and keeps real ones', async () => {
    const { admin } = await setup();
    const real = seedLead(t!.db, { status: 'chatting' });
    const realAgents = t!.db.prepare('SELECT id FROM agents').pluck().all();
    await call('POST', admin);
    const res = await call('DELETE', admin);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ count: 0, agents: 0, removed: FULL.count });
    expect(t!.db.prepare('SELECT id FROM leads').pluck().all()).toEqual([real.id]);
    expect(t!.db.prepare('SELECT id FROM agents').pluck().all()).toEqual(realAgents);
    // And a fresh batch can follow.
    expect((await call('POST', admin)).json()).toEqual(FULL);
  });

  it('demo agents are listed as demo and inactive, and cannot be edited, sent a PIN or unlinked', async () => {
    const { admin } = await setup();
    await call('POST', admin);
    const agents = (await t!.app.inject({ url: '/api/agents', headers: { cookie: admin } })).json<Agent[]>();
    const demo = agents.filter((a) => a.demo);
    expect(demo).toHaveLength(5);
    expect(demo.every((a) => !a.active && a.pin_void && a.whatsapp.startsWith('+999'))).toBe(true);
    const id = demo[0]!.id;
    const tries = [
      { method: 'PATCH' as const, url: `/api/agents/${id}`, payload: { active: true } },
      { method: 'POST' as const, url: `/api/agents/${id}/pin` },
      { method: 'POST' as const, url: `/api/agents/${id}/whatsapp/unlink` },
    ];
    for (const r of tries) {
      const res = await t!.app.inject({ ...r, headers: { cookie: admin } });
      expect(res.statusCode, r.url).toBe(409);
      expect(res.json(), r.url).toMatchObject({ error: 'demo_agent' });
    }
    expect(t!.db.prepare('SELECT active, pin_hash FROM agents WHERE id = ?').get(id)).toEqual({ active: 0, pin_hash: null });
    expect(t!.deps.waSender.sent).toEqual([]);
  });

  it('reports count the demo data: leads, the funnel to won, and every demo agent with a record', async () => {
    const { admin } = await setup();
    await call('POST', admin);
    const day = (ms: number) => new Date(ms + 4 * 3_600_000).toISOString().slice(0, 10);
    const qs = `?from=${day(Date.now() - 59 * 86_400_000)}&to=${day(Date.now())}`;
    const get = async <T,>(url: string) => (await t!.app.inject({ url: url + qs, headers: { cookie: admin } })).json<T>();
    const o = await get<ReportOverview>('/api/reports/overview');
    expect(o.leads.value).toBe(FULL.count);
    const stage = (s: string) => o.funnel.find((f) => f.stage === s)!.count;
    expect(stage('qualified')).toBeGreaterThan(30);
    expect(stage('handed_over')).toBeGreaterThan(30);
    expect(stage('won')).toBeGreaterThan(5);
    expect(stage('lost')).toBeGreaterThan(5);
    expect(o.median_first_reply_s.value).toBeGreaterThan(0);
    const rows = await get<AgentReportRow[]>('/api/reports/agents');
    const demoRows = rows.filter((r) => r.assigned > 0);
    expect(demoRows).toHaveLength(5);
    for (const r of demoRows) {
      expect(r.contacted, r.name).toBeGreaterThan(0);
      expect(r.median_handover_to_contacted_s, r.name).toBeGreaterThan(0);
    }
    // Not every agent has the same record.
    expect(new Set(demoRows.map((r) => r.won)).size).toBeGreaterThan(1);
  });

  it('503 without the inventory tool; 502 on a tool error, the detail in the log only; 502 when nothing is listed', async () => {
    let r = await setup(fakeTools({}));
    expect((await call('POST', r.admin)).statusCode).toBe(503);
    await t!.cleanup();

    const cap = captureLogger();
    r = await setup(
      inventory(() => {
        throw new Error('connect ECONNREFUSED 10.0.0.5:8080');
      }),
      cap.log,
    );
    const failed = await call('POST', r.admin);
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain('10.0.0.5');
    expect(cap.text()).toContain('10.0.0.5');
    await t!.cleanup();

    r = await setup(inventory(() => JSON.stringify({ total: 0, items: [] })));
    const empty = await call('POST', r.admin);
    expect(empty.statusCode).toBe(502);
    expect(empty.json()).toMatchObject({ error: 'inventory_empty' });
    expect(t!.db.prepare('SELECT COUNT(*) FROM leads').pluck().get()).toBe(0);
  });
});
