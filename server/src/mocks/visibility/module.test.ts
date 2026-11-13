import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { VISIBILITY_TOOLS } from '../../integrations/contracts/visibility.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { scoresFrom, readingsOn, SEED_QUESTIONS } from './data.js';
import { visibilityModule } from './module.js';

const TODAY = '2026-11-10';
const NOW = Date.parse(`${TODAY}T10:00:00-07:00`);
const SEED = 20261110;

type Tools = typeof VISIBILITY_TOOLS;
type In<N extends keyof Tools> = z.input<Tools[N]['input']>;
type Out<N extends keyof Tools> = z.infer<Tools[N]['output']>;

const running: RunningMocks[] = [];
const clients: Client[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
});

async function boot() {
  setClockForTests(() => NOW);
  const m = await startMocks({ modules: [visibilityModule], seed: SEED });
  running.push(m);
  const connect = async (token: string): Promise<Client> => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/visibility`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    clients.push(client);
    return client;
  };
  const client = await connect(m.token('visibility'));
  const raw = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const call = async <N extends keyof Tools>(name: N, args: In<N>): Promise<Out<N>> => {
    const res = await client.callTool({ name, arguments: args as Record<string, unknown> });
    if (res.isError) throw new Error(JSON.stringify(res.structuredContent));
    return VISIBILITY_TOOLS[name].output.parse(res.structuredContent) as Out<N>;
  };
  return { m, call, raw, connect };
}

describe('the mock visibility provider', () => {
  it('the tools need the token', async () => {
    const { m, connect } = await boot();
    const url = `${m.url}/mcp/visibility`;
    const init = { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) };
    expect((await fetch(url, init)).status).toBe(401);
    expect((await fetch(url, { ...init, headers: { ...init.headers, authorization: 'Bearer wrong' } })).status).toBe(401);
    // The right token lists the four tools.
    const ok = await connect(m.token('visibility'));
    expect((await ok.listTools()).tools.map((t) => t.name).sort()).toEqual(['add_tracked_query', 'get_scores', 'list_tracked_queries', 'remove_tracked_query']);
  });

  it('answers with the seeded questions and scores that agree with them', async () => {
    const { call } = await boot();
    const { queries } = await call('list_tracked_queries', {});
    expect(queries).toHaveLength(12);
    expect(queries.map((q) => q.id)).toEqual(SEED_QUESTIONS.map((q) => q.id));
    expect(queries.every((q) => q.checked_on === TODAY)).toBe(true);
    // The table is the provider's reading of each question today.
    for (const q of queries) {
      const r = readingsOn(SEED, q.id, [TODAY])[0];
      expect([q.google_rank, q.ai_overview, q.chatgpt, q.perplexity]).toEqual([r?.google_rank, r?.ai_overview, r?.chatgpt, r?.perplexity]);
    }

    const { as_of, scores } = await call('get_scores', { days: 84 });
    expect(as_of).toBe(TODAY);
    expect(scores.map((s) => s.key)).toEqual(['google_position', 'ai_share', 'answers_owned', 'aio_citations']);
    const ranked = queries.filter((q) => q.google_rank !== null);
    const position = Math.round((ranked.reduce((n, q) => n + (q.google_rank as number), 0) / ranked.length) * 10) / 10;
    const owned = queries.filter((q) => (q.google_rank !== null && q.google_rank <= 3) || q.ai_overview).length;
    const aio = queries.filter((q) => q.ai_overview).length;
    const cited = queries.reduce((n, q) => n + Number(q.ai_overview) + Number(q.chatgpt) + Number(q.perplexity), 0);
    const value = Object.fromEntries(scores.map((s) => [s.key, s.value]));
    expect(value).toEqual({ google_position: position, ai_share: Math.round((cited / 36) * 1000) / 10, answers_owned: owned, aio_citations: aio });
    // Twelve weekly points, the last on today, and today's point is the value.
    for (const s of scores) {
      expect(s.trend.map((p) => p.date)).toEqual(Array.from({ length: 12 }, (_, i) => addDays(TODAY, -77 + 7 * i)));
      expect(s.trend.at(-1)?.value).toBe(s.value);
    }
    // An earlier point is the same four scores over the questions' readings that day.
    const week = addDays(TODAY, -28);
    const then = scoresFrom(SEED_QUESTIONS.map((q) => readingsOn(SEED, q.id, [week])[0]!));
    expect(scores.map((s) => s.trend.find((p) => p.date === week)?.value)).toEqual([then.google_position, then.ai_share, then.answers_owned, then.aio_citations]);

    // days: 7 to 180, and nothing else.
    expect((await call('get_scores', { days: 7 })).scores[0]?.trend).toHaveLength(1);
    expect((await call('get_scores', { days: 180 })).scores[0]?.trend).toHaveLength(25);
  });

  it('refuses days outside 7 to 180', async () => {
    const { raw } = await boot();
    for (const days of [6, 181, 1.5]) expect((await raw('get_scores', { days })).isError, String(days)).toBe(true);
  });

  it('add and remove survive until reset', async () => {
    const { m, call } = await boot();
    const added = await call('add_tracked_query', { query: '  Dentist   for Seniors near Biltmore  ' });
    // Folded and trimmed, and the next id after the twelve seeded.
    expect(added.query).toMatchObject({ id: 'q_0013', query: 'dentist for seniors near biltmore', checked_on: TODAY });
    expect((await call('list_tracked_queries', {})).queries).toHaveLength(13);
    // The same words in another case are the same question.
    await expect(call('add_tracked_query', { query: 'DENTIST for seniors near biltmore' })).rejects.toThrow(/conflict/);

    expect(await call('remove_tracked_query', { id: 'q_0013' })).toEqual({});
    await expect(call('remove_tracked_query', { id: 'q_0013' })).rejects.toThrow(/not_found/);
    expect((await call('list_tracked_queries', {})).queries).toHaveLength(12);
    // A removed id is not reused.
    expect((await call('add_tracked_query', { query: 'orthodontist in ahwatukee' })).query.id).toBe('q_0014');

    // A seeded question can be removed too; reset puts back the twelve and forgets the added one.
    await call('remove_tracked_query', { id: 'q_0001' });
    expect((await call('list_tracked_queries', {})).queries).toHaveLength(12);
    const res = await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${m.adminToken}` } });
    expect(res.status).toBeLessThan(300);
    const after = (await call('list_tracked_queries', {})).queries;
    expect(after.map((q) => q.id)).toEqual(SEED_QUESTIONS.map((q) => q.id));
    expect((await call('add_tracked_query', { query: 'orthodontist in ahwatukee' })).query.id).toBe('q_0013');
  });

  it('the 51st question is refused', async () => {
    const { call } = await boot();
    for (let i = 13; i <= 50; i++) await call('add_tracked_query', { query: `invented patient question number ${i}` });
    expect((await call('list_tracked_queries', {})).queries).toHaveLength(50);
    await expect(call('add_tracked_query', { query: 'one question too many' })).rejects.toThrow(/conflict/);
    expect((await call('list_tracked_queries', {})).queries).toHaveLength(50);
    // Room again after a removal.
    await call('remove_tracked_query', { id: 'q_0050' });
    await expect(call('add_tracked_query', { query: 'one question too many' })).resolves.toBeDefined();
  });

  it('a new day is a new reading', async () => {
    const { call } = await boot();
    const day0 = await call('list_tracked_queries', {});
    // A demo-time jump of 40 days: the same questions, read on the new date.
    setClockForTests(() => NOW + 40 * 86_400_000);
    const day40 = await call('list_tracked_queries', {});
    expect(day40.queries.every((q) => q.checked_on === addDays(TODAY, 40))).toBe(true);
    expect(day40.queries.map(({ checked_on: _c, ...q }) => q)).not.toEqual(day0.queries.map(({ checked_on: _c, ...q }) => q));
  });
});
